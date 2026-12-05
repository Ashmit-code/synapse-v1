import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireCsrf, requireWorkspaceRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  createDocumentVersionSnapshot,
  createWhiteboardVersionSnapshot,
  getDocumentVersionDetail,
  getWhiteboardVersionDetail,
  listDocumentVersions,
  listWhiteboardVersions,
  loadAuthoritativeDocumentYDoc,
  loadAuthoritativeWhiteboardYDoc,
  restoreDocumentVersion,
  restoreWhiteboardVersion,
  type LiveDocAccessor,
} from '../services/versions.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createVersionSchema = z.object({
  label: z.string().trim().max(160, 'Version label must be at most 160 characters.').optional(),
  checkpointType: z.enum(['manual', 'auto']).default('manual'),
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

export interface VersionsRouterOptions {
  getLiveDocAccessor?: () => LiveDocAccessor | null | undefined;
}

export function createVersionsRouter(options: VersionsRouterOptions = {}): Router {
  const router = Router();
  const resolveLiveAccessor = () => options.getLiveDocAccessor?.() ?? null;

  // ---------------------------------------------------------------------------
  // Document Version History (DEC-006, DEC-008)
  // ---------------------------------------------------------------------------

  // List document versions (Owner, Editor, Viewer)
  router.get(
    '/workspaces/:workspaceId/documents/:documentId/versions',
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

        const versions = await listDocumentVersions(db, workspaceId, documentId);
        res.status(200).json({ versions });
      } catch (err) {
        next(err);
      }
    },
  );

  // Create immutable document version checkpoint (Owner, Editor)
  router.post(
    '/workspaces/:workspaceId/documents/:documentId/versions',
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

        const input = parseBody(createVersionSchema, req.body ?? {});
        const { ydoc, isLive, dbRow } = await loadAuthoritativeDocumentYDoc(
          db,
          workspaceId,
          documentId,
          resolveLiveAccessor(),
        );

        try {
          const version = await createDocumentVersionSnapshot(db, {
            documentId,
            ydoc,
            createdBy: req.auth!.user.id,
            createdByName: req.auth!.user.displayName,
            checkpointType: input.checkpointType,
            label: input.label || null,
            fallbackTitle: dbRow.title,
          });
          res.status(201).json({ version });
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

  // Inspect single document version snapshot (Owner, Editor, Viewer)
  router.get(
    '/workspaces/:workspaceId/documents/:documentId/versions/:versionId',
    requireAuth,
    requireWorkspaceRole(['owner', 'editor', 'viewer']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const documentId = getParam(req.params.documentId);
        const versionId = getParam(req.params.versionId);
        if (!UUID_RE.test(documentId) || !UUID_RE.test(versionId)) {
          throw new AppError(400, 'INVALID_ID', 'Invalid document or version identifier.');
        }

        const detail = await getDocumentVersionDetail(db, workspaceId, documentId, versionId);
        res.status(200).json(detail);
      } catch (err) {
        next(err);
      }
    },
  );

  // Restore document to an immutable version (Owner, Editor)
  router.post(
    '/workspaces/:workspaceId/documents/:documentId/versions/:versionId/restore',
    requireAuth,
    requireCsrf,
    requireWorkspaceRole(['owner', 'editor']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const documentId = getParam(req.params.documentId);
        const versionId = getParam(req.params.versionId);
        if (!UUID_RE.test(documentId) || !UUID_RE.test(versionId)) {
          throw new AppError(400, 'INVALID_ID', 'Invalid document or version identifier.');
        }

        const result = await restoreDocumentVersion(db, {
          workspaceId,
          documentId,
          versionId,
          userId: req.auth!.user.id,
          userDisplayName: req.auth!.user.displayName,
          liveAccessor: resolveLiveAccessor(),
        });

        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // Whiteboard Version History (DEC-006, DEC-008)
  // ---------------------------------------------------------------------------

  // List whiteboard versions (Owner, Editor, Viewer)
  router.get(
    '/workspaces/:workspaceId/whiteboards/:whiteboardId/versions',
    requireAuth,
    requireWorkspaceRole(['owner', 'editor', 'viewer']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const whiteboardId = getParam(req.params.whiteboardId);
        if (!UUID_RE.test(whiteboardId)) {
          throw new AppError(400, 'INVALID_WHITEBOARD_ID', 'Invalid whiteboard identifier.');
        }

        const versions = await listWhiteboardVersions(db, workspaceId, whiteboardId);
        res.status(200).json({ versions });
      } catch (err) {
        next(err);
      }
    },
  );

  // Create immutable whiteboard version checkpoint (Owner, Editor)
  router.post(
    '/workspaces/:workspaceId/whiteboards/:whiteboardId/versions',
    requireAuth,
    requireCsrf,
    requireWorkspaceRole(['owner', 'editor']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const whiteboardId = getParam(req.params.whiteboardId);
        if (!UUID_RE.test(whiteboardId)) {
          throw new AppError(400, 'INVALID_WHITEBOARD_ID', 'Invalid whiteboard identifier.');
        }

        const input = parseBody(createVersionSchema, req.body ?? {});
        const { ydoc, isLive, dbRow } = await loadAuthoritativeWhiteboardYDoc(
          db,
          workspaceId,
          whiteboardId,
          resolveLiveAccessor(),
        );

        try {
          const version = await createWhiteboardVersionSnapshot(db, {
            whiteboardId,
            ydoc,
            createdBy: req.auth!.user.id,
            createdByName: req.auth!.user.displayName,
            checkpointType: input.checkpointType,
            label: input.label || null,
            fallbackTitle: dbRow.title,
          });
          res.status(201).json({ version });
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

  // Inspect single whiteboard version snapshot (Owner, Editor, Viewer)
  router.get(
    '/workspaces/:workspaceId/whiteboards/:whiteboardId/versions/:versionId',
    requireAuth,
    requireWorkspaceRole(['owner', 'editor', 'viewer']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const whiteboardId = getParam(req.params.whiteboardId);
        const versionId = getParam(req.params.versionId);
        if (!UUID_RE.test(whiteboardId) || !UUID_RE.test(versionId)) {
          throw new AppError(400, 'INVALID_ID', 'Invalid whiteboard or version identifier.');
        }

        const detail = await getWhiteboardVersionDetail(db, workspaceId, whiteboardId, versionId);
        res.status(200).json(detail);
      } catch (err) {
        next(err);
      }
    },
  );

  // Restore whiteboard to an immutable version (Owner, Editor)
  router.post(
    '/workspaces/:workspaceId/whiteboards/:whiteboardId/versions/:versionId/restore',
    requireAuth,
    requireCsrf,
    requireWorkspaceRole(['owner', 'editor']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const whiteboardId = getParam(req.params.whiteboardId);
        const versionId = getParam(req.params.versionId);
        if (!UUID_RE.test(whiteboardId) || !UUID_RE.test(versionId)) {
          throw new AppError(400, 'INVALID_ID', 'Invalid whiteboard or version identifier.');
        }

        const result = await restoreWhiteboardVersion(db, {
          workspaceId,
          whiteboardId,
          versionId,
          userId: req.auth!.user.id,
          userDisplayName: req.auth!.user.displayName,
          liveAccessor: resolveLiveAccessor(),
        });

        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
