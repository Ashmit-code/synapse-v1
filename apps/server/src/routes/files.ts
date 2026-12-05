import crypto from 'node:crypto';
import path from 'node:path';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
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
  listPagesSnapshot,
  type DocumentSummary,
  type PdfAnnotationItem,
  type PdfAnnotationsExport,
  type SupportedFileFormat,
  type WorkspaceFileSummary,
} from '@synapse/shared';
import { env } from '../config/env.js';
import { documents, pdfAnnotations, users, workspaceFiles } from '../db/schema.js';
import { requireAuth, requireCsrf, requireWorkspaceRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { importFileBufferToYDoc } from '../services/documentInteroperability.js';
import { createFileStorageFromEnv, type FileStorageAdapter } from '../services/fileStorage.js';
import { validateUploadedFile } from '../services/fileValidation.js';
import { createDocumentVersionSnapshot } from '../services/versions.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createAnnotationSchema = z.object({
  pageNumber: z.number().int().min(1).max(10000),
  type: z.enum(['highlight', 'sticky_note']),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a 6-digit hex code.')
    .default('#890149'),
  rect: z.object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().min(0.005).max(1),
    height: z.number().min(0.005).max(1),
  }),
  quoteText: z.string().max(4000).nullable().optional(),
  comment: z.string().max(4000).default(''),
});

const updateAnnotationSchema = z.object({
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a 6-digit hex code.')
    .optional(),
  comment: z.string().max(4000).optional(),
});

const importExistingFileSchema = z.object({
  fileId: z.string().regex(UUID_RE, 'Invalid file identifier.'),
  title: z.string().trim().min(1).max(160).optional(),
});

function getParam(raw: string | string[] | undefined): string {
  return Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? '');
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? 'Invalid request payload.';
    throw new AppError(400, 'VALIDATION_ERROR', message);
  }
  return parsed.data;
}

function encodeContentDisposition(filename: string, disposition: 'attachment' | 'inline'): string {
  const asciiFallback = filename
    .replace(/[\r\n]/g, '_')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename);
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export interface FilesRouterOptions {
  storage?: FileStorageAdapter;
  maxUploadBytes?: number;
  uploadRateLimiter?: RequestHandler;
}

const noopMiddleware: RequestHandler = (_req, _res, next) => next();

export function createFilesRouter(options: FilesRouterOptions = {}): Router {
  const router = Router();
  const storage = options.storage ?? createFileStorageFromEnv();
  const maxBytes = options.maxUploadBytes ?? env.maxFileUploadBytes;
  const limitUploads = options.uploadRateLimiter ?? noopMiddleware;

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxBytes,
      files: 1,
    },
  });

  function handleSingleUpload(req: Request, res: Response, next: NextFunction): void {
    upload.single('file')(req, res, (err: unknown) => {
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
              `File exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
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

  // List workspace files (Owner, Editor, Viewer)
  router.get(
    '/workspaces/:workspaceId/files',
    requireAuth,
    requireWorkspaceRole(['owner', 'editor', 'viewer']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);

        const rows = await db
          .select({
            id: workspaceFiles.id,
            workspaceId: workspaceFiles.workspaceId,
            filename: workspaceFiles.filename,
            format: workspaceFiles.format,
            mimeType: workspaceFiles.mimeType,
            sizeBytes: workspaceFiles.sizeBytes,
            sha256: workspaceFiles.sha256,
            uploadedBy: workspaceFiles.uploadedBy,
            uploadedByName: users.displayName,
            createdAt: workspaceFiles.createdAt,
            updatedAt: workspaceFiles.updatedAt,
            annotationCount: sql<number>`cast(count(${pdfAnnotations.id}) as int)`,
          })
          .from(workspaceFiles)
          .leftJoin(users, eq(workspaceFiles.uploadedBy, users.id))
          .leftJoin(pdfAnnotations, eq(pdfAnnotations.fileId, workspaceFiles.id))
          .where(eq(workspaceFiles.workspaceId, workspaceId))
          .groupBy(workspaceFiles.id, users.displayName)
          .orderBy(desc(workspaceFiles.createdAt));

        const files: WorkspaceFileSummary[] = rows.map((row) => ({
          id: row.id,
          workspaceId: row.workspaceId,
          filename: row.filename,
          format: row.format as SupportedFileFormat,
          mimeType: row.mimeType,
          sizeBytes: row.sizeBytes,
          sha256: row.sha256,
          uploadedBy: row.uploadedBy,
          uploadedByName: row.uploadedByName ?? undefined,
          annotationCount: Number(row.annotationCount ?? 0),
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        }));

        res.status(200).json({ files });
      } catch (err) {
        next(err);
      }
    },
  );

  // Upload a file (Owner, Editor)
  router.post(
    '/workspaces/:workspaceId/files',
    requireAuth,
    requireCsrf,
    limitUploads,
    requireWorkspaceRole(['owner', 'editor']),
    handleSingleUpload,
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const userId = req.auth!.user.id;

        if (!req.file) {
          throw new AppError(400, 'FILE_REQUIRED', 'Please attach a file in the "file" field.');
        }

        const validated = validateUploadedFile({
          originalname: req.file.originalname,
          mimetype: req.file.mimetype,
          buffer: req.file.buffer,
          maxBytes,
        });

        const fileId = crypto.randomUUID();
        const storageKey = `${workspaceId}/${fileId}-${validated.filename}`;

        await storage.putObject(storageKey, validated.buffer, validated.mimeType);

        try {
          const [created] = await db
            .insert(workspaceFiles)
            .values({
              id: fileId,
              workspaceId,
              filename: validated.filename,
              format: validated.format,
              mimeType: validated.mimeType,
              sizeBytes: validated.sizeBytes,
              storageBackend: storage.backend,
              storageKey,
              sha256: validated.sha256,
              uploadedBy: userId,
            })
            .returning();

          if (!created) {
            await storage.deleteObject(storageKey);
            throw new AppError(500, 'FILE_CREATE_FAILED', 'Failed to persist file metadata.');
          }

          const fileSummary: WorkspaceFileSummary = {
            id: created.id,
            workspaceId: created.workspaceId,
            filename: created.filename,
            format: created.format as SupportedFileFormat,
            mimeType: created.mimeType,
            sizeBytes: created.sizeBytes,
            sha256: created.sha256,
            uploadedBy: created.uploadedBy,
            uploadedByName: req.auth!.user.displayName,
            annotationCount: 0,
            createdAt: created.createdAt.toISOString(),
            updatedAt: created.updatedAt.toISOString(),
          };

          res.status(201).json({ file: fileSummary });
        } catch (dbErr) {
          await storage.deleteObject(storageKey).catch(() => undefined);
          throw dbErr;
        }
      } catch (err) {
        next(err);
      }
    },
  );

  // Import DOCX / MD / TXT into a new collaborative Document (Owner, Editor)
  // Supports either multipart upload ("file") OR JSON { fileId, title? } from an already-uploaded file.
  // Original files are never overwritten (plan.md Phase 9 acceptance criteria).
  router.post(
    '/workspaces/:workspaceId/files/import-document',
    requireAuth,
    requireCsrf,
    limitUploads,
    requireWorkspaceRole(['owner', 'editor']),
    (req, res, next) => {
      if (req.is('multipart/form-data')) {
        handleSingleUpload(req, res, next);
      } else {
        next();
      }
    },
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const userId = req.auth!.user.id;

        let format: 'docx' | 'md' | 'txt';
        let buffer: Buffer;
        let docTitle: string;

        if (req.file) {
          const validated = validateUploadedFile({
            originalname: req.file.originalname,
            mimetype: req.file.mimetype,
            buffer: req.file.buffer,
            maxBytes,
          });
          if (
            validated.format !== 'docx' &&
            validated.format !== 'md' &&
            validated.format !== 'txt'
          ) {
            throw new AppError(
              400,
              'UNSUPPORTED_IMPORT_FORMAT',
              'Only DOCX, Markdown (.md), and Plain Text (.txt) files can be imported into documents.',
            );
          }
          format = validated.format;
          buffer = validated.buffer;
          const requestedTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
          docTitle =
            requestedTitle ||
            path.basename(validated.filename, path.extname(validated.filename)) ||
            'Imported Document';
        } else {
          const input = parseBody(importExistingFileSchema, req.body ?? {});
          const [existing] = await db
            .select()
            .from(workspaceFiles)
            .where(
              and(eq(workspaceFiles.id, input.fileId), eq(workspaceFiles.workspaceId, workspaceId)),
            )
            .limit(1);

          if (!existing) {
            throw new AppError(404, 'FILE_NOT_FOUND', 'File not found in this workspace.');
          }
          if (existing.format !== 'docx' && existing.format !== 'md' && existing.format !== 'txt') {
            throw new AppError(
              400,
              'UNSUPPORTED_IMPORT_FORMAT',
              'Only DOCX, Markdown (.md), and Plain Text (.txt) files can be imported into documents.',
            );
          }

          format = existing.format;
          buffer = await storage.getObject(existing.storageKey);
          docTitle =
            input.title ??
            (path.basename(existing.filename, path.extname(existing.filename)) ||
              'Imported Document');
        }

        const documentId = crypto.randomUUID();
        const { ydoc, warnings } = await importFileBufferToYDoc({
          format,
          buffer,
          title: docTitle.slice(0, 160),
          assetContext: {
            workspaceId,
            documentId,
            storage,
          },
        });

        try {
          const activePageCount = Math.max(
            1,
            listPagesSnapshot(ydoc).filter((p) => p.status === 'active').length,
          );
          const snapshot = Buffer.from(Y.encodeStateAsUpdate(ydoc));
          const [created] = await db
            .insert(documents)
            .values({
              id: documentId,
              workspaceId,
              title: docTitle.slice(0, 160),
              pageCount: activePageCount,
              yjsSnapshot: snapshot,
              createdBy: userId,
              updatedBy: userId,
            })
            .returning();

          if (!created) {
            throw new AppError(500, 'DOCUMENT_IMPORT_FAILED', 'Failed to save imported document.');
          }

          await createDocumentVersionSnapshot(db, {
            documentId: created.id,
            ydoc,
            createdBy: userId,
            createdByName: req.auth!.user.displayName,
            checkpointType: 'auto',
            label: `Imported from ${format.toUpperCase()}`,
            fallbackTitle: created.title,
          });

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

          res.status(201).json({ document: summary, warnings });
        } catch (dbErr) {
          await storage
            .deletePrefix(`doc-assets/${workspaceId}/${documentId}`)
            .catch(() => undefined);
          throw dbErr;
        } finally {
          ydoc.destroy();
        }
      } catch (err) {
        next(err);
      }
    },
  );

  // Get single file metadata (Owner, Editor, Viewer)
  router.get(
    '/workspaces/:workspaceId/files/:fileId',
    requireAuth,
    requireWorkspaceRole(['owner', 'editor', 'viewer']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const fileId = getParam(req.params.fileId);

        if (!UUID_RE.test(fileId)) {
          throw new AppError(400, 'INVALID_FILE_ID', 'Invalid file identifier.');
        }

        const rows = await db
          .select({
            id: workspaceFiles.id,
            workspaceId: workspaceFiles.workspaceId,
            filename: workspaceFiles.filename,
            format: workspaceFiles.format,
            mimeType: workspaceFiles.mimeType,
            sizeBytes: workspaceFiles.sizeBytes,
            sha256: workspaceFiles.sha256,
            uploadedBy: workspaceFiles.uploadedBy,
            uploadedByName: users.displayName,
            createdAt: workspaceFiles.createdAt,
            updatedAt: workspaceFiles.updatedAt,
            annotationCount: sql<number>`cast(count(${pdfAnnotations.id}) as int)`,
          })
          .from(workspaceFiles)
          .leftJoin(users, eq(workspaceFiles.uploadedBy, users.id))
          .leftJoin(pdfAnnotations, eq(pdfAnnotations.fileId, workspaceFiles.id))
          .where(and(eq(workspaceFiles.id, fileId), eq(workspaceFiles.workspaceId, workspaceId)))
          .groupBy(workspaceFiles.id, users.displayName)
          .limit(1);

        const row = rows[0];
        if (!row) {
          throw new AppError(404, 'FILE_NOT_FOUND', 'File not found in this workspace.');
        }

        res.status(200).json({
          file: {
            id: row.id,
            workspaceId: row.workspaceId,
            filename: row.filename,
            format: row.format as SupportedFileFormat,
            mimeType: row.mimeType,
            sizeBytes: row.sizeBytes,
            sha256: row.sha256,
            uploadedBy: row.uploadedBy,
            uploadedByName: row.uploadedByName ?? undefined,
            annotationCount: Number(row.annotationCount ?? 0),
            createdAt: row.createdAt.toISOString(),
            updatedAt: row.updatedAt.toISOString(),
          } satisfies WorkspaceFileSummary,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // Download or stream file payload (Owner, Editor, Viewer)
  router.get(
    '/workspaces/:workspaceId/files/:fileId/download',
    requireAuth,
    requireWorkspaceRole(['owner', 'editor', 'viewer']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const fileId = getParam(req.params.fileId);

        if (!UUID_RE.test(fileId)) {
          throw new AppError(400, 'INVALID_FILE_ID', 'Invalid file identifier.');
        }

        const [fileRow] = await db
          .select()
          .from(workspaceFiles)
          .where(and(eq(workspaceFiles.id, fileId), eq(workspaceFiles.workspaceId, workspaceId)))
          .limit(1);

        if (!fileRow) {
          throw new AppError(404, 'FILE_NOT_FOUND', 'File not found in this workspace.');
        }

        const payload = await storage.getObject(fileRow.storageKey);
        const inline = req.query.inline === '1' && fileRow.format === 'pdf';

        res.setHeader('Content-Type', fileRow.mimeType);
        res.setHeader('Content-Length', String(payload.length));
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader(
          'Content-Disposition',
          encodeContentDisposition(fileRow.filename, inline ? 'inline' : 'attachment'),
        );
        res.status(200).send(payload);
      } catch (err) {
        next(err);
      }
    },
  );

  // Delete file (Owner, Editor)
  router.delete(
    '/workspaces/:workspaceId/files/:fileId',
    requireAuth,
    requireCsrf,
    requireWorkspaceRole(['owner', 'editor']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const fileId = getParam(req.params.fileId);

        if (!UUID_RE.test(fileId)) {
          throw new AppError(400, 'INVALID_FILE_ID', 'Invalid file identifier.');
        }

        const [deleted] = await db
          .delete(workspaceFiles)
          .where(and(eq(workspaceFiles.id, fileId), eq(workspaceFiles.workspaceId, workspaceId)))
          .returning();

        if (!deleted) {
          throw new AppError(404, 'FILE_NOT_FOUND', 'File not found in this workspace.');
        }

        await storage.deleteObject(deleted.storageKey);
        res.status(200).json({ deleted: true, id: deleted.id });
      } catch (err) {
        next(err);
      }
    },
  );

  // List PDF overlay annotations (Owner, Editor, Viewer)
  router.get(
    '/workspaces/:workspaceId/files/:fileId/annotations',
    requireAuth,
    requireWorkspaceRole(['owner', 'editor', 'viewer']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const fileId = getParam(req.params.fileId);

        if (!UUID_RE.test(fileId)) {
          throw new AppError(400, 'INVALID_FILE_ID', 'Invalid file identifier.');
        }

        const [fileRow] = await db
          .select({ id: workspaceFiles.id, format: workspaceFiles.format })
          .from(workspaceFiles)
          .where(and(eq(workspaceFiles.id, fileId), eq(workspaceFiles.workspaceId, workspaceId)))
          .limit(1);

        if (!fileRow) {
          throw new AppError(404, 'FILE_NOT_FOUND', 'File not found in this workspace.');
        }

        const rows = await db
          .select({
            id: pdfAnnotations.id,
            fileId: pdfAnnotations.fileId,
            workspaceId: pdfAnnotations.workspaceId,
            pageNumber: pdfAnnotations.pageNumber,
            type: pdfAnnotations.type,
            color: pdfAnnotations.color,
            rectJson: pdfAnnotations.rectJson,
            quoteText: pdfAnnotations.quoteText,
            comment: pdfAnnotations.comment,
            createdBy: pdfAnnotations.createdBy,
            createdByName: users.displayName,
            createdAt: pdfAnnotations.createdAt,
            updatedAt: pdfAnnotations.updatedAt,
          })
          .from(pdfAnnotations)
          .leftJoin(users, eq(pdfAnnotations.createdBy, users.id))
          .where(
            and(eq(pdfAnnotations.fileId, fileId), eq(pdfAnnotations.workspaceId, workspaceId)),
          )
          .orderBy(asc(pdfAnnotations.pageNumber), asc(pdfAnnotations.createdAt));

        const annotations: PdfAnnotationItem[] = rows.map((row) => ({
          id: row.id,
          fileId: row.fileId,
          workspaceId: row.workspaceId,
          pageNumber: row.pageNumber,
          type: row.type as 'highlight' | 'sticky_note',
          color: row.color,
          rect: row.rectJson,
          quoteText: row.quoteText ?? null,
          comment: row.comment,
          createdBy: row.createdBy,
          createdByName: row.createdByName ?? undefined,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        }));

        res.status(200).json({ annotations });
      } catch (err) {
        next(err);
      }
    },
  );

  // Create non-destructive PDF overlay annotation (Owner, Editor)
  router.post(
    '/workspaces/:workspaceId/files/:fileId/annotations',
    requireAuth,
    requireCsrf,
    requireWorkspaceRole(['owner', 'editor']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const fileId = getParam(req.params.fileId);
        const userId = req.auth!.user.id;

        if (!UUID_RE.test(fileId)) {
          throw new AppError(400, 'INVALID_FILE_ID', 'Invalid file identifier.');
        }

        const [fileRow] = await db
          .select({ id: workspaceFiles.id, format: workspaceFiles.format })
          .from(workspaceFiles)
          .where(and(eq(workspaceFiles.id, fileId), eq(workspaceFiles.workspaceId, workspaceId)))
          .limit(1);

        if (!fileRow) {
          throw new AppError(404, 'FILE_NOT_FOUND', 'File not found in this workspace.');
        }
        if (fileRow.format !== 'pdf') {
          throw new AppError(
            400,
            'ANNOTATION_PDF_ONLY',
            'Overlay annotations are only supported on PDF files.',
          );
        }

        const input = parseBody(createAnnotationSchema, req.body ?? {});

        const [created] = await db
          .insert(pdfAnnotations)
          .values({
            fileId,
            workspaceId,
            pageNumber: input.pageNumber,
            type: input.type,
            color: input.color,
            rectJson: input.rect,
            quoteText: input.quoteText ?? null,
            comment: input.comment,
            createdBy: userId,
          })
          .returning();

        if (!created) {
          throw new AppError(500, 'ANNOTATION_CREATE_FAILED', 'Failed to create PDF annotation.');
        }

        const annotation: PdfAnnotationItem = {
          id: created.id,
          fileId: created.fileId,
          workspaceId: created.workspaceId,
          pageNumber: created.pageNumber,
          type: created.type as 'highlight' | 'sticky_note',
          color: created.color,
          rect: created.rectJson,
          quoteText: created.quoteText ?? null,
          comment: created.comment,
          createdBy: created.createdBy,
          createdByName: req.auth!.user.displayName,
          createdAt: created.createdAt.toISOString(),
          updatedAt: created.updatedAt.toISOString(),
        };

        res.status(201).json({ annotation });
      } catch (err) {
        next(err);
      }
    },
  );

  // Update PDF overlay annotation (Owner, Editor)
  router.patch(
    '/workspaces/:workspaceId/files/:fileId/annotations/:annotationId',
    requireAuth,
    requireCsrf,
    requireWorkspaceRole(['owner', 'editor']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const fileId = getParam(req.params.fileId);
        const annotationId = getParam(req.params.annotationId);

        if (!UUID_RE.test(fileId) || !UUID_RE.test(annotationId)) {
          throw new AppError(400, 'INVALID_ID', 'Invalid file or annotation identifier.');
        }

        const input = parseBody(updateAnnotationSchema, req.body ?? {});

        const [updated] = await db
          .update(pdfAnnotations)
          .set({
            ...(input.color !== undefined ? { color: input.color } : {}),
            ...(input.comment !== undefined ? { comment: input.comment } : {}),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(pdfAnnotations.id, annotationId),
              eq(pdfAnnotations.fileId, fileId),
              eq(pdfAnnotations.workspaceId, workspaceId),
            ),
          )
          .returning();

        if (!updated) {
          throw new AppError(404, 'ANNOTATION_NOT_FOUND', 'PDF annotation not found.');
        }

        const annotation: PdfAnnotationItem = {
          id: updated.id,
          fileId: updated.fileId,
          workspaceId: updated.workspaceId,
          pageNumber: updated.pageNumber,
          type: updated.type as 'highlight' | 'sticky_note',
          color: updated.color,
          rect: updated.rectJson,
          quoteText: updated.quoteText ?? null,
          comment: updated.comment,
          createdBy: updated.createdBy,
          createdAt: updated.createdAt.toISOString(),
          updatedAt: updated.updatedAt.toISOString(),
        };

        res.status(200).json({ annotation });
      } catch (err) {
        next(err);
      }
    },
  );

  // Delete PDF overlay annotation (Owner, Editor)
  router.delete(
    '/workspaces/:workspaceId/files/:fileId/annotations/:annotationId',
    requireAuth,
    requireCsrf,
    requireWorkspaceRole(['owner', 'editor']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const fileId = getParam(req.params.fileId);
        const annotationId = getParam(req.params.annotationId);

        if (!UUID_RE.test(fileId) || !UUID_RE.test(annotationId)) {
          throw new AppError(400, 'INVALID_ID', 'Invalid file or annotation identifier.');
        }

        const [deleted] = await db
          .delete(pdfAnnotations)
          .where(
            and(
              eq(pdfAnnotations.id, annotationId),
              eq(pdfAnnotations.fileId, fileId),
              eq(pdfAnnotations.workspaceId, workspaceId),
            ),
          )
          .returning({ id: pdfAnnotations.id });

        if (!deleted) {
          throw new AppError(404, 'ANNOTATION_NOT_FOUND', 'PDF annotation not found.');
        }

        res.status(200).json({ deleted: true, id: deleted.id });
      } catch (err) {
        next(err);
      }
    },
  );

  // Export PDF annotations as JSON (Owner, Editor, Viewer)
  router.get(
    '/workspaces/:workspaceId/files/:fileId/annotations/export',
    requireAuth,
    requireWorkspaceRole(['owner', 'editor', 'viewer']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const fileId = getParam(req.params.fileId);

        if (!UUID_RE.test(fileId)) {
          throw new AppError(400, 'INVALID_FILE_ID', 'Invalid file identifier.');
        }

        const [fileRow] = await db
          .select({ id: workspaceFiles.id, filename: workspaceFiles.filename })
          .from(workspaceFiles)
          .where(and(eq(workspaceFiles.id, fileId), eq(workspaceFiles.workspaceId, workspaceId)))
          .limit(1);

        if (!fileRow) {
          throw new AppError(404, 'FILE_NOT_FOUND', 'File not found in this workspace.');
        }

        const rows = await db
          .select({
            id: pdfAnnotations.id,
            fileId: pdfAnnotations.fileId,
            workspaceId: pdfAnnotations.workspaceId,
            pageNumber: pdfAnnotations.pageNumber,
            type: pdfAnnotations.type,
            color: pdfAnnotations.color,
            rectJson: pdfAnnotations.rectJson,
            quoteText: pdfAnnotations.quoteText,
            comment: pdfAnnotations.comment,
            createdBy: pdfAnnotations.createdBy,
            createdByName: users.displayName,
            createdAt: pdfAnnotations.createdAt,
            updatedAt: pdfAnnotations.updatedAt,
          })
          .from(pdfAnnotations)
          .leftJoin(users, eq(pdfAnnotations.createdBy, users.id))
          .where(
            and(eq(pdfAnnotations.fileId, fileId), eq(pdfAnnotations.workspaceId, workspaceId)),
          )
          .orderBy(asc(pdfAnnotations.pageNumber), asc(pdfAnnotations.createdAt));

        const payload: PdfAnnotationsExport = {
          fileId: fileRow.id,
          filename: fileRow.filename,
          workspaceId,
          exportedAt: new Date().toISOString(),
          annotationCount: rows.length,
          annotations: rows.map((row) => ({
            id: row.id,
            fileId: row.fileId,
            workspaceId: row.workspaceId,
            pageNumber: row.pageNumber,
            type: row.type as 'highlight' | 'sticky_note',
            color: row.color,
            rect: row.rectJson,
            quoteText: row.quoteText ?? null,
            comment: row.comment,
            createdBy: row.createdBy,
            createdByName: row.createdByName ?? undefined,
            createdAt: row.createdAt.toISOString(),
            updatedAt: row.updatedAt.toISOString(),
          })),
        };

        const baseName = path.basename(fileRow.filename, path.extname(fileRow.filename));
        if (req.query.download === '1') {
          res.setHeader(
            'Content-Disposition',
            encodeContentDisposition(`${baseName}-annotations.json`, 'attachment'),
          );
        }
        res.status(200).json(payload);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
