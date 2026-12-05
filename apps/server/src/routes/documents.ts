import crypto from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import multer from 'multer';
import * as Y from 'yjs';
import { z } from 'zod';
import {
  ensureInitialPage,
  setDocumentTitleInCrdt,
  type DocumentDetailResponse,
  type DocumentSummary,
} from '@synapse/shared';
import { documents, users } from '../db/schema.js';
import { requireAuth, requireCsrf, requireWorkspaceRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { createFileStorageFromEnv, type FileStorageAdapter } from '../services/fileStorage.js';
import {
  detectImageAssetExt,
  getImageMimeTypeForExt,
  MAX_DOCUMENT_ASSET_BYTES,
  validateImageAsset,
} from '../services/fileValidation.js';
import {
  createDocumentVersionSnapshot,
  loadAuthoritativeDocumentYDoc,
  type LiveDocAccessor,
} from '../services/versions.js';
import {
  exportYDocToDocxBuffer,
  exportYDocToMarkdown,
  exportYDocToPlainText,
} from '../services/documentInteroperability.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ASSET_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpe?g|webp|gif)$/i;
const noopMiddleware: RequestHandler = (_req, _res, next) => next();

const createDocumentSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'Document title cannot be empty.')
    .max(160, 'Document title must be at most 160 characters.')
    .default('Untitled Document'),
  initialPageTitle: z.string().trim().max(120).optional(),
});

const updateDocumentSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'Document title cannot be empty.')
    .max(160, 'Document title must be at most 160 characters.')
    .optional(),
  pageCount: z.number().int().min(1).max(500).optional(),
});

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? 'Invalid request payload.';
    throw new AppError(400, 'VALIDATION_ERROR', message);
  }
  return parsed.data;
}

function getParam(raw: string | string[] | undefined): string {
  return Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? '');
}

export interface DocumentsRouterOptions {
  getLiveDocAccessor?: () => LiveDocAccessor | null | undefined;
  storage?: FileStorageAdapter;
  uploadRateLimiter?: RequestHandler;
  maxAssetBytes?: number;
}

export function createDocumentsRouter(options: DocumentsRouterOptions = {}): Router {
  const router = Router();
  const storage = options.storage ?? createFileStorageFromEnv();
  const limitUploads = options.uploadRateLimiter ?? noopMiddleware;
  const maxAssetBytes = options.maxAssetBytes ?? MAX_DOCUMENT_ASSET_BYTES;

  const assetUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxAssetBytes,
      files: 1,
    },
  });

  function handleSingleAssetUpload(req: Request, res: Response, next: NextFunction): void {
    assetUpload.single('file')(req, res, (err: unknown) => {
      if (!err) {
        next();
        return;
      }
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          next(
            new AppError(
              413,
              'FILE_TOO_LARGE',
              `Image asset exceeds maximum allowed size of ${Math.round(maxAssetBytes / (1024 * 1024))} MB.`,
            ),
          );
          return;
        }
        next(new AppError(400, 'UPLOAD_ERROR', err.message));
        return;
      }
      next(err);
    });
  }

  // List documents in a workspace (Owner, Editor, Viewer)
  router.get(
    '/workspaces/:workspaceId/documents',
    requireAuth,
    requireWorkspaceRole(['owner', 'editor', 'viewer']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);

        const rows = await db
          .select({
            id: documents.id,
            workspaceId: documents.workspaceId,
            title: documents.title,
            pageCount: documents.pageCount,
            createdBy: documents.createdBy,
            updatedBy: documents.updatedBy,
            updatedByName: users.displayName,
            createdAt: documents.createdAt,
            updatedAt: documents.updatedAt,
          })
          .from(documents)
          .leftJoin(users, eq(documents.updatedBy, users.id))
          .where(eq(documents.workspaceId, workspaceId))
          .orderBy(desc(documents.updatedAt));

        const result: DocumentSummary[] = rows.map((row) => ({
          id: row.id,
          workspaceId: row.workspaceId,
          title: row.title,
          pageCount: row.pageCount,
          createdBy: row.createdBy,
          updatedBy: row.updatedBy,
          updatedByName: row.updatedByName ?? undefined,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        }));

        res.status(200).json({ documents: result });
      } catch (err) {
        next(err);
      }
    },
  );

  // Create a new multi-page document (Owner, Editor)
  router.post(
    '/workspaces/:workspaceId/documents',
    requireAuth,
    requireCsrf,
    requireWorkspaceRole(['owner', 'editor']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const userId = req.auth!.user.id;
        const input = parseBody(createDocumentSchema, req.body ?? {});

        // Seed initial Y.Doc state with DEC-001 multi-page model
        const ydoc = new Y.Doc();
        setDocumentTitleInCrdt(ydoc, input.title);
        ensureInitialPage(ydoc, input.initialPageTitle ?? 'Page 1');
        const initialSnapshot = Buffer.from(Y.encodeStateAsUpdate(ydoc));

        const [created] = await db
          .insert(documents)
          .values({
            workspaceId,
            title: input.title,
            pageCount: 1,
            yjsSnapshot: initialSnapshot,
            createdBy: userId,
            updatedBy: userId,
          })
          .returning();

        if (!created) {
          ydoc.destroy();
          throw new AppError(500, 'DOCUMENT_CREATE_FAILED', 'Failed to create document.');
        }

        try {
          await createDocumentVersionSnapshot(db, {
            documentId: created.id,
            ydoc,
            createdBy: userId,
            createdByName: req.auth!.user.displayName,
            checkpointType: 'auto',
            label: 'Initial version',
            fallbackTitle: created.title,
          });
        } finally {
          ydoc.destroy();
        }

        const summary: DocumentSummary = {
          id: created.id,
          workspaceId: created.workspaceId,
          title: created.title,
          pageCount: created.pageCount,
          createdBy: created.createdBy,
          updatedBy: created.updatedBy,
          updatedByName: req.auth!.user.displayName,
          createdAt: created.createdAt.toISOString(),
          updatedAt: created.updatedAt.toISOString(),
        };

        res.status(201).json({ document: summary });
      } catch (err) {
        next(err);
      }
    },
  );

  // Get single document metadata (Owner, Editor, Viewer)
  router.get(
    '/workspaces/:workspaceId/documents/:documentId',
    requireAuth,
    requireWorkspaceRole(['owner', 'editor', 'viewer']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const documentId = getParam(req.params.documentId);

        if (!UUID_RE.test(documentId)) {
          throw new AppError(400, 'INVALID_DOCUMENT_ID', 'Invalid document identifier.');
        }

        const rows = await db
          .select({
            id: documents.id,
            workspaceId: documents.workspaceId,
            title: documents.title,
            pageCount: documents.pageCount,
            createdBy: documents.createdBy,
            updatedBy: documents.updatedBy,
            updatedByName: users.displayName,
            createdAt: documents.createdAt,
            updatedAt: documents.updatedAt,
          })
          .from(documents)
          .leftJoin(users, eq(documents.updatedBy, users.id))
          .where(and(eq(documents.id, documentId), eq(documents.workspaceId, workspaceId)))
          .limit(1);

        const row = rows[0];
        if (!row) {
          throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found in this workspace.');
        }

        const payload: DocumentDetailResponse = {
          document: {
            id: row.id,
            workspaceId: row.workspaceId,
            title: row.title,
            pageCount: row.pageCount,
            createdBy: row.createdBy,
            updatedBy: row.updatedBy,
            updatedByName: row.updatedByName ?? undefined,
            createdAt: row.createdAt.toISOString(),
            updatedAt: row.updatedAt.toISOString(),
          },
          role: req.workspaceRole!,
        };

        res.status(200).json(payload);
      } catch (err) {
        next(err);
      }
    },
  );

  // Update document metadata (Owner, Editor)
  router.patch(
    '/workspaces/:workspaceId/documents/:documentId',
    requireAuth,
    requireCsrf,
    requireWorkspaceRole(['owner', 'editor']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const documentId = getParam(req.params.documentId);

        if (!UUID_RE.test(documentId)) {
          throw new AppError(400, 'INVALID_DOCUMENT_ID', 'Invalid document identifier.');
        }

        const input = parseBody(updateDocumentSchema, req.body);

        const existingRows = await db
          .select({
            id: documents.id,
            yjsSnapshot: documents.yjsSnapshot,
          })
          .from(documents)
          .where(and(eq(documents.id, documentId), eq(documents.workspaceId, workspaceId)))
          .limit(1);

        const existing = existingRows[0];
        if (!existing) {
          throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found in this workspace.');
        }

        const updates: Partial<typeof documents.$inferInsert> = {
          updatedBy: req.auth!.user.id,
          updatedAt: new Date(),
        };
        if (input.title !== undefined) {
          updates.title = input.title;
          const ydoc = new Y.Doc();
          if (existing.yjsSnapshot && existing.yjsSnapshot.byteLength > 0) {
            Y.applyUpdate(ydoc, new Uint8Array(existing.yjsSnapshot));
          }
          setDocumentTitleInCrdt(ydoc, input.title);
          updates.yjsSnapshot = Buffer.from(Y.encodeStateAsUpdate(ydoc));
          ydoc.destroy();
        }
        if (input.pageCount !== undefined) updates.pageCount = input.pageCount;

        const [updated] = await db
          .update(documents)
          .set(updates)
          .where(and(eq(documents.id, documentId), eq(documents.workspaceId, workspaceId)))
          .returning();

        if (!updated) {
          throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found in this workspace.');
        }

        const summary: DocumentSummary = {
          id: updated.id,
          workspaceId: updated.workspaceId,
          title: updated.title,
          pageCount: updated.pageCount,
          createdBy: updated.createdBy,
          updatedBy: updated.updatedBy,
          updatedByName: req.auth!.user.displayName,
          createdAt: updated.createdAt.toISOString(),
          updatedAt: updated.updatedAt.toISOString(),
        };

        res.status(200).json({ document: summary });
      } catch (err) {
        next(err);
      }
    },
  );

  // Permanently delete a document (Owner only per DEC-008)
  router.delete(
    '/workspaces/:workspaceId/documents/:documentId',
    requireAuth,
    requireCsrf,
    requireWorkspaceRole(['owner']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const documentId = getParam(req.params.documentId);

        if (!UUID_RE.test(documentId)) {
          throw new AppError(400, 'INVALID_DOCUMENT_ID', 'Invalid document identifier.');
        }

        const [deleted] = await db
          .delete(documents)
          .where(and(eq(documents.id, documentId), eq(documents.workspaceId, workspaceId)))
          .returning({ id: documents.id });

        if (!deleted) {
          throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found in this workspace.');
        }

        await storage
          .deletePrefix(`doc-assets/${workspaceId}/${documentId}`)
          .catch(() => undefined);

        res.status(200).json({ deleted: true, id: deleted.id });
      } catch (err) {
        next(err);
      }
    },
  );

  // Upload an image asset for a document (Owner, Editor)
  router.post(
    '/workspaces/:workspaceId/documents/:documentId/assets',
    requireAuth,
    requireCsrf,
    limitUploads,
    requireWorkspaceRole(['owner', 'editor']),
    handleSingleAssetUpload,
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const documentId = getParam(req.params.documentId);

        if (!UUID_RE.test(documentId)) {
          throw new AppError(400, 'INVALID_DOCUMENT_ID', 'Invalid document identifier.');
        }

        const [docRow] = await db
          .select({ id: documents.id })
          .from(documents)
          .where(and(eq(documents.id, documentId), eq(documents.workspaceId, workspaceId)))
          .limit(1);

        if (!docRow) {
          throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found in this workspace.');
        }

        if (!req.file) {
          throw new AppError(
            400,
            'FILE_REQUIRED',
            'Please attach an image file in the "file" field.',
          );
        }

        const validated = validateImageAsset({
          originalname: req.file.originalname,
          mimetype: req.file.mimetype,
          buffer: req.file.buffer,
          maxBytes: maxAssetBytes,
        });

        const assetId = `${crypto.randomUUID()}.${validated.ext}`;
        const storageKey = `doc-assets/${workspaceId}/${documentId}/${assetId}`;
        await storage.putObject(storageKey, validated.buffer, validated.mimeType);

        const url = `/api/workspaces/${workspaceId}/documents/${documentId}/assets/${assetId}`;
        res.status(201).json({
          asset: {
            assetId,
            url,
            mimeType: validated.mimeType,
            sizeBytes: validated.sizeBytes,
          },
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // Read an image asset for a document (Owner, Editor, Viewer)
  router.get(
    '/workspaces/:workspaceId/documents/:documentId/assets/:assetId',
    requireAuth,
    requireWorkspaceRole(['owner', 'editor', 'viewer']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const documentId = getParam(req.params.documentId);
        const assetId = getParam(req.params.assetId);

        if (!UUID_RE.test(documentId)) {
          throw new AppError(400, 'INVALID_DOCUMENT_ID', 'Invalid document identifier.');
        }
        if (!ASSET_ID_RE.test(assetId)) {
          throw new AppError(400, 'INVALID_ASSET_ID', 'Invalid asset identifier.');
        }

        const [docRow] = await db
          .select({ id: documents.id })
          .from(documents)
          .where(and(eq(documents.id, documentId), eq(documents.workspaceId, workspaceId)))
          .limit(1);

        if (!docRow) {
          throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found in this workspace.');
        }

        const ext = detectImageAssetExt(assetId);
        if (!ext) {
          throw new AppError(400, 'INVALID_ASSET_ID', 'Invalid asset identifier.');
        }

        const payload = await storage.getObject(
          `doc-assets/${workspaceId}/${documentId}/${assetId}`,
        );
        const mimeType = getImageMimeTypeForExt(ext);

        res.setHeader('Content-Type', mimeType);
        res.setHeader('Content-Length', String(payload.length));
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.status(200).send(payload);
      } catch (err) {
        next(err);
      }
    },
  );

  // Export document to DOCX, Markdown (.md), or Plain Text (.txt) (Owner, Editor, Viewer)
  router.get(
    '/workspaces/:workspaceId/documents/:documentId/export',
    requireAuth,
    requireWorkspaceRole(['owner', 'editor', 'viewer']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const documentId = getParam(req.params.documentId);
        const format = String(req.query.format ?? 'md').toLowerCase();

        if (!UUID_RE.test(documentId)) {
          throw new AppError(400, 'INVALID_DOCUMENT_ID', 'Invalid document identifier.');
        }

        if (format !== 'docx' && format !== 'md' && format !== 'txt') {
          throw new AppError(
            400,
            'UNSUPPORTED_EXPORT_FORMAT',
            'Export format must be one of: docx, md, txt.',
          );
        }

        const { ydoc, isLive, dbRow } = await loadAuthoritativeDocumentYDoc(
          db,
          workspaceId,
          documentId,
          options.getLiveDocAccessor?.(),
        );

        try {
          const safeTitle =
            dbRow.title
              .replace(/[^\w\s-]+/g, '')
              .trim()
              .replace(/\s+/g, '-')
              .slice(0, 80) || 'document';

          if (format === 'docx') {
            const buffer = await exportYDocToDocxBuffer(ydoc, dbRow.title, {
              workspaceId,
              documentId,
              storage,
            });
            res.setHeader(
              'Content-Type',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            );
            res.setHeader('Content-Length', String(buffer.length));
            res.setHeader('Content-Disposition', `attachment; filename="${safeTitle}.docx"`);
            res.status(200).send(buffer);
          } else if (format === 'md') {
            const md = exportYDocToMarkdown(ydoc, dbRow.title);
            res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="${safeTitle}.md"`);
            res.status(200).send(md);
          } else {
            const txt = exportYDocToPlainText(ydoc, dbRow.title);
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="${safeTitle}.txt"`);
            res.status(200).send(txt);
          }
        } finally {
          if (!isLive) {
            ydoc.destroy();
          }
        }
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
