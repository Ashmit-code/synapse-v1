import { and, desc, eq } from 'drizzle-orm';
import { Router } from 'express';
import * as Y from 'yjs';
import { z } from 'zod';
import {
  setWhiteboardTitleInCrdt,
  type WhiteboardDetailResponse,
  type WhiteboardSummary,
} from '@synapse/shared';
import { users, whiteboards } from '../db/schema.js';
import { requireAuth, requireCsrf, requireWorkspaceRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { createWhiteboardVersionSnapshot } from '../services/versions.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createWhiteboardSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'Whiteboard title cannot be empty.')
    .max(160, 'Whiteboard title must be at most 160 characters.')
    .default('Untitled Whiteboard'),
});

const updateWhiteboardSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'Whiteboard title cannot be empty.')
    .max(160, 'Whiteboard title must be at most 160 characters.')
    .optional(),
  objectCount: z.number().int().min(0).max(50000).optional(),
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

export function createWhiteboardsRouter(): Router {
  const router = Router();

  // List whiteboards in a workspace (Owner, Editor, Viewer)
  router.get(
    '/workspaces/:workspaceId/whiteboards',
    requireAuth,
    requireWorkspaceRole(['owner', 'editor', 'viewer']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);

        const rows = await db
          .select({
            id: whiteboards.id,
            workspaceId: whiteboards.workspaceId,
            title: whiteboards.title,
            objectCount: whiteboards.objectCount,
            createdBy: whiteboards.createdBy,
            updatedBy: whiteboards.updatedBy,
            updatedByName: users.displayName,
            createdAt: whiteboards.createdAt,
            updatedAt: whiteboards.updatedAt,
          })
          .from(whiteboards)
          .leftJoin(users, eq(whiteboards.updatedBy, users.id))
          .where(eq(whiteboards.workspaceId, workspaceId))
          .orderBy(desc(whiteboards.updatedAt));

        const result: WhiteboardSummary[] = rows.map((row) => ({
          id: row.id,
          workspaceId: row.workspaceId,
          title: row.title,
          objectCount: row.objectCount,
          createdBy: row.createdBy,
          updatedBy: row.updatedBy,
          updatedByName: row.updatedByName ?? undefined,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        }));

        res.status(200).json({ whiteboards: result });
      } catch (err) {
        next(err);
      }
    },
  );

  // Create a new collaborative whiteboard (Owner, Editor)
  router.post(
    '/workspaces/:workspaceId/whiteboards',
    requireAuth,
    requireCsrf,
    requireWorkspaceRole(['owner', 'editor']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const userId = req.auth!.user.id;
        const input = parseBody(createWhiteboardSchema, req.body ?? {});

        // Seed initial Y.Doc state with DEC-005 whiteboard CRDT schema
        const ydoc = new Y.Doc();
        setWhiteboardTitleInCrdt(ydoc, input.title);
        const initialSnapshot = Buffer.from(Y.encodeStateAsUpdate(ydoc));

        const [created] = await db
          .insert(whiteboards)
          .values({
            workspaceId,
            title: input.title,
            objectCount: 0,
            yjsSnapshot: initialSnapshot,
            createdBy: userId,
            updatedBy: userId,
          })
          .returning();

        if (!created) {
          ydoc.destroy();
          throw new AppError(500, 'WHITEBOARD_CREATE_FAILED', 'Failed to create whiteboard.');
        }

        try {
          await createWhiteboardVersionSnapshot(db, {
            whiteboardId: created.id,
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

        const summary: WhiteboardSummary = {
          id: created.id,
          workspaceId: created.workspaceId,
          title: created.title,
          objectCount: created.objectCount,
          createdBy: created.createdBy,
          updatedBy: created.updatedBy,
          updatedByName: req.auth!.user.displayName,
          createdAt: created.createdAt.toISOString(),
          updatedAt: created.updatedAt.toISOString(),
        };

        res.status(201).json({ whiteboard: summary });
      } catch (err) {
        next(err);
      }
    },
  );

  // Get single whiteboard metadata (Owner, Editor, Viewer)
  router.get(
    '/workspaces/:workspaceId/whiteboards/:whiteboardId',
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

        const rows = await db
          .select({
            id: whiteboards.id,
            workspaceId: whiteboards.workspaceId,
            title: whiteboards.title,
            objectCount: whiteboards.objectCount,
            createdBy: whiteboards.createdBy,
            updatedBy: whiteboards.updatedBy,
            updatedByName: users.displayName,
            createdAt: whiteboards.createdAt,
            updatedAt: whiteboards.updatedAt,
          })
          .from(whiteboards)
          .leftJoin(users, eq(whiteboards.updatedBy, users.id))
          .where(and(eq(whiteboards.id, whiteboardId), eq(whiteboards.workspaceId, workspaceId)))
          .limit(1);

        const row = rows[0];
        if (!row) {
          throw new AppError(
            404,
            'WHITEBOARD_NOT_FOUND',
            'Whiteboard not found in this workspace.',
          );
        }

        const payload: WhiteboardDetailResponse = {
          whiteboard: {
            id: row.id,
            workspaceId: row.workspaceId,
            title: row.title,
            objectCount: row.objectCount,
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

  // Update whiteboard metadata (Owner, Editor)
  router.patch(
    '/workspaces/:workspaceId/whiteboards/:whiteboardId',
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

        const input = parseBody(updateWhiteboardSchema, req.body);

        const existingRows = await db
          .select({
            id: whiteboards.id,
            yjsSnapshot: whiteboards.yjsSnapshot,
          })
          .from(whiteboards)
          .where(and(eq(whiteboards.id, whiteboardId), eq(whiteboards.workspaceId, workspaceId)))
          .limit(1);

        const existing = existingRows[0];
        if (!existing) {
          throw new AppError(
            404,
            'WHITEBOARD_NOT_FOUND',
            'Whiteboard not found in this workspace.',
          );
        }

        const updates: Partial<typeof whiteboards.$inferInsert> = {
          updatedBy: req.auth!.user.id,
          updatedAt: new Date(),
        };
        if (input.title !== undefined) {
          updates.title = input.title;
          const ydoc = new Y.Doc();
          if (existing.yjsSnapshot && existing.yjsSnapshot.byteLength > 0) {
            Y.applyUpdate(ydoc, new Uint8Array(existing.yjsSnapshot));
          }
          setWhiteboardTitleInCrdt(ydoc, input.title);
          updates.yjsSnapshot = Buffer.from(Y.encodeStateAsUpdate(ydoc));
          ydoc.destroy();
        }
        if (input.objectCount !== undefined) {
          updates.objectCount = input.objectCount;
        }

        const [updated] = await db
          .update(whiteboards)
          .set(updates)
          .where(and(eq(whiteboards.id, whiteboardId), eq(whiteboards.workspaceId, workspaceId)))
          .returning();

        if (!updated) {
          throw new AppError(
            404,
            'WHITEBOARD_NOT_FOUND',
            'Whiteboard not found in this workspace.',
          );
        }

        const summary: WhiteboardSummary = {
          id: updated.id,
          workspaceId: updated.workspaceId,
          title: updated.title,
          objectCount: updated.objectCount,
          createdBy: updated.createdBy,
          updatedBy: updated.updatedBy,
          updatedByName: req.auth!.user.displayName,
          createdAt: updated.createdAt.toISOString(),
          updatedAt: updated.updatedAt.toISOString(),
        };

        res.status(200).json({ whiteboard: summary });
      } catch (err) {
        next(err);
      }
    },
  );

  // Permanently delete a whiteboard (Owner only per DEC-008)
  router.delete(
    '/workspaces/:workspaceId/whiteboards/:whiteboardId',
    requireAuth,
    requireCsrf,
    requireWorkspaceRole(['owner']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const whiteboardId = getParam(req.params.whiteboardId);

        if (!UUID_RE.test(whiteboardId)) {
          throw new AppError(400, 'INVALID_WHITEBOARD_ID', 'Invalid whiteboard identifier.');
        }

        const [deleted] = await db
          .delete(whiteboards)
          .where(and(eq(whiteboards.id, whiteboardId), eq(whiteboards.workspaceId, workspaceId)))
          .returning({ id: whiteboards.id });

        if (!deleted) {
          throw new AppError(
            404,
            'WHITEBOARD_NOT_FOUND',
            'Whiteboard not found in this workspace.',
          );
        }

        res.status(200).json({ deleted: true, id: deleted.id });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
