import crypto from 'node:crypto';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type {
  InvitePreviewResponse,
  WorkspaceDetailResponse,
  WorkspaceInviteInfo,
  WorkspaceMemberInfo,
  WorkspaceSummary,
} from '@synapse/shared';
import { users, workspaceInvites, workspaceMembers, workspaces } from '../db/schema.js';
import { requireAuth, requireCsrf, requireWorkspaceRole } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';

const createWorkspaceSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Workspace name must be at least 2 characters.')
    .max(80, 'Workspace name must be at most 80 characters.'),
  description: z
    .string()
    .trim()
    .max(280, 'Description must be at most 280 characters.')
    .default(''),
});

const updateWorkspaceSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Workspace name must be at least 2 characters.')
    .max(80, 'Workspace name must be at most 80 characters.')
    .optional(),
  description: z.string().trim().max(280, 'Description must be at most 280 characters.').optional(),
});

const deleteWorkspaceSchema = z.object({
  confirmName: z.string().trim().min(1, 'Please type the workspace name to confirm deletion.'),
});

const updateMemberRoleSchema = z.object({
  role: z.enum(['owner', 'editor', 'viewer']),
});

const createInviteSchema = z.object({
  role: z.enum(['editor', 'viewer']),
  expiresIn: z.enum(['24h', '7d', 'single_use']).default('7d'),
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

export interface WorkspacesRouterOptions {
  inviteRateLimiter?: RequestHandler;
}

const noopMiddleware: RequestHandler = (_req, _res, next) => next();

export function createWorkspacesRouter(options: WorkspacesRouterOptions = {}): Router {
  const router = Router();
  const limitInvites = options.inviteRateLimiter ?? noopMiddleware;

  // List workspaces for authenticated user
  router.get('/workspaces', requireAuth, async (req, res, next) => {
    try {
      const db = req.db!;
      const userId = req.auth!.user.id;

      const rows = await db
        .select({
          id: workspaces.id,
          name: workspaces.name,
          description: workspaces.description,
          createdBy: workspaces.createdBy,
          createdAt: workspaces.createdAt,
          updatedAt: workspaces.updatedAt,
          role: workspaceMembers.role,
          memberCount: sql<number>`(
            SELECT count(*)::int FROM workspace_members wm
            WHERE wm.workspace_id = ${workspaces.id}
          )`,
        })
        .from(workspaceMembers)
        .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
        .where(eq(workspaceMembers.userId, userId))
        .orderBy(desc(workspaces.updatedAt));

      const result: WorkspaceSummary[] = rows.map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        role: row.role,
        memberCount: Number(row.memberCount),
        createdBy: row.createdBy,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      }));

      res.status(200).json({ workspaces: result });
    } catch (err) {
      next(err);
    }
  });

  // Create workspace (creator becomes Owner)
  router.post('/workspaces', requireAuth, requireCsrf, async (req, res, next) => {
    try {
      const db = req.db!;
      const userId = req.auth!.user.id;
      const input = parseBody(createWorkspaceSchema, req.body);

      const created = await db.transaction(async (tx) => {
        const [workspace] = await tx
          .insert(workspaces)
          .values({
            name: input.name,
            description: input.description,
            createdBy: userId,
          })
          .returning();

        if (!workspace) {
          throw new AppError(500, 'INTERNAL_SERVER_ERROR', 'Failed to create workspace.');
        }

        await tx.insert(workspaceMembers).values({
          workspaceId: workspace.id,
          userId,
          role: 'owner',
        });

        return workspace;
      });

      const summary: WorkspaceSummary = {
        id: created.id,
        name: created.name,
        description: created.description,
        role: 'owner',
        memberCount: 1,
        createdBy: created.createdBy,
        createdAt: created.createdAt.toISOString(),
        updatedAt: created.updatedAt.toISOString(),
      };

      res.status(201).json({ workspace: summary });
    } catch (err) {
      next(err);
    }
  });

  // Get workspace details + members + (owner-only) invites
  router.get(
    '/workspaces/:workspaceId',
    requireAuth,
    requireWorkspaceRole(['owner', 'editor', 'viewer']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const role = req.workspaceRole!;

        const [ws] = await db
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .limit(1);

        if (!ws) {
          throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
        }

        const memberRows = await db
          .select({
            id: workspaceMembers.id,
            userId: workspaceMembers.userId,
            role: workspaceMembers.role,
            joinedAt: workspaceMembers.joinedAt,
            email: users.email,
            displayName: users.displayName,
          })
          .from(workspaceMembers)
          .innerJoin(users, eq(workspaceMembers.userId, users.id))
          .where(eq(workspaceMembers.workspaceId, workspaceId))
          .orderBy(asc(workspaceMembers.joinedAt));

        const members: WorkspaceMemberInfo[] = memberRows.map((m) => ({
          id: m.id,
          userId: m.userId,
          email: m.email,
          displayName: m.displayName,
          role: m.role,
          joinedAt: m.joinedAt.toISOString(),
        }));

        let invites: WorkspaceInviteInfo[] = [];
        if (role === 'owner') {
          const inviteRows = await db
            .select({
              id: workspaceInvites.id,
              workspaceId: workspaceInvites.workspaceId,
              code: workspaceInvites.code,
              role: workspaceInvites.role,
              expiresAt: workspaceInvites.expiresAt,
              maxUses: workspaceInvites.maxUses,
              useCount: workspaceInvites.useCount,
              revokedAt: workspaceInvites.revokedAt,
              createdAt: workspaceInvites.createdAt,
              createdByName: users.displayName,
            })
            .from(workspaceInvites)
            .innerJoin(users, eq(workspaceInvites.createdBy, users.id))
            .where(eq(workspaceInvites.workspaceId, workspaceId))
            .orderBy(desc(workspaceInvites.createdAt));

          invites = inviteRows.map((inv) => ({
            id: inv.id,
            workspaceId: inv.workspaceId,
            code: inv.code,
            role: inv.role === 'editor' ? 'editor' : 'viewer',
            expiresAt: inv.expiresAt.toISOString(),
            maxUses: inv.maxUses,
            useCount: inv.useCount,
            revokedAt: inv.revokedAt ? inv.revokedAt.toISOString() : null,
            createdAt: inv.createdAt.toISOString(),
            createdByName: inv.createdByName,
          }));
        }

        const payload: WorkspaceDetailResponse = {
          workspace: {
            id: ws.id,
            name: ws.name,
            description: ws.description,
            role,
            memberCount: members.length,
            createdBy: ws.createdBy,
            createdAt: ws.createdAt.toISOString(),
            updatedAt: ws.updatedAt.toISOString(),
          },
          members,
          invites,
        };

        res.status(200).json(payload);
      } catch (err) {
        next(err);
      }
    },
  );

  // Update workspace settings (Owner only)
  router.patch(
    '/workspaces/:workspaceId',
    requireAuth,
    requireCsrf,
    requireWorkspaceRole(['owner']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const input = parseBody(updateWorkspaceSchema, req.body);

        if (input.name === undefined && input.description === undefined) {
          throw new AppError(400, 'VALIDATION_ERROR', 'No workspace fields provided to update.');
        }

        const [updated] = await db
          .update(workspaces)
          .set({
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            updatedAt: new Date(),
          })
          .where(eq(workspaces.id, workspaceId))
          .returning();

        if (!updated) {
          throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
        }

        const memberRows = await db
          .select({ id: workspaceMembers.id })
          .from(workspaceMembers)
          .where(eq(workspaceMembers.workspaceId, workspaceId));

        const summary: WorkspaceSummary = {
          id: updated.id,
          name: updated.name,
          description: updated.description,
          role: 'owner',
          memberCount: memberRows.length,
          createdBy: updated.createdBy,
          createdAt: updated.createdAt.toISOString(),
          updatedAt: updated.updatedAt.toISOString(),
        };

        res.status(200).json({ workspace: summary });
      } catch (err) {
        next(err);
      }
    },
  );

  // Permanently delete workspace (Owner only, requires confirmName)
  router.delete(
    '/workspaces/:workspaceId',
    requireAuth,
    requireCsrf,
    requireWorkspaceRole(['owner']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const input = parseBody(deleteWorkspaceSchema, req.body);

        const [ws] = await db
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .limit(1);

        if (!ws) {
          throw new AppError(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found.');
        }
        if (input.confirmName !== ws.name) {
          throw new AppError(
            400,
            'CONFIRMATION_MISMATCH',
            'Workspace name confirmation does not match.',
          );
        }

        await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
        res.status(200).json({ deleted: true });
      } catch (err) {
        next(err);
      }
    },
  );

  // Update member role (Owner only)
  router.patch(
    '/workspaces/:workspaceId/members/:memberId',
    requireAuth,
    requireCsrf,
    requireWorkspaceRole(['owner']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const memberId = getParam(req.params.memberId);
        const input = parseBody(updateMemberRoleSchema, req.body);

        if (!/^[0-9a-f-]{36}$/i.test(memberId)) {
          throw new AppError(400, 'INVALID_MEMBER_ID', 'Invalid member identifier.');
        }

        const updated = await db.transaction(async (tx) => {
          const [target] = await tx
            .select()
            .from(workspaceMembers)
            .where(
              and(eq(workspaceMembers.id, memberId), eq(workspaceMembers.workspaceId, workspaceId)),
            )
            .limit(1);

          if (!target) {
            throw new AppError(404, 'MEMBER_NOT_FOUND', 'Workspace member not found.');
          }

          if (target.role === 'owner' && input.role !== 'owner') {
            const owners = await tx
              .select({ id: workspaceMembers.id })
              .from(workspaceMembers)
              .where(
                and(
                  eq(workspaceMembers.workspaceId, workspaceId),
                  eq(workspaceMembers.role, 'owner'),
                ),
              );
            if (owners.length <= 1) {
              throw new AppError(400, 'LAST_OWNER', 'A workspace must retain at least one Owner.');
            }
          }

          const [saved] = await tx
            .update(workspaceMembers)
            .set({ role: input.role })
            .where(eq(workspaceMembers.id, memberId))
            .returning();

          return saved;
        });

        res.status(200).json({ member: updated });
      } catch (err) {
        next(err);
      }
    },
  );

  // Remove member (Owner only)
  router.delete(
    '/workspaces/:workspaceId/members/:memberId',
    requireAuth,
    requireCsrf,
    requireWorkspaceRole(['owner']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const memberId = getParam(req.params.memberId);

        if (!/^[0-9a-f-]{36}$/i.test(memberId)) {
          throw new AppError(400, 'INVALID_MEMBER_ID', 'Invalid member identifier.');
        }

        await db.transaction(async (tx) => {
          const [target] = await tx
            .select()
            .from(workspaceMembers)
            .where(
              and(eq(workspaceMembers.id, memberId), eq(workspaceMembers.workspaceId, workspaceId)),
            )
            .limit(1);

          if (!target) {
            throw new AppError(404, 'MEMBER_NOT_FOUND', 'Workspace member not found.');
          }

          if (target.role === 'owner') {
            const owners = await tx
              .select({ id: workspaceMembers.id })
              .from(workspaceMembers)
              .where(
                and(
                  eq(workspaceMembers.workspaceId, workspaceId),
                  eq(workspaceMembers.role, 'owner'),
                ),
              );
            if (owners.length <= 1) {
              throw new AppError(
                400,
                'LAST_OWNER',
                'Cannot remove the last Owner from the workspace.',
              );
            }
          }

          await tx.delete(workspaceMembers).where(eq(workspaceMembers.id, memberId));
        });

        res.status(200).json({ removed: true });
      } catch (err) {
        next(err);
      }
    },
  );

  // Generate expiring invite link/code (Owner only)
  router.post(
    '/workspaces/:workspaceId/invites',
    requireAuth,
    requireCsrf,
    limitInvites,
    requireWorkspaceRole(['owner']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const userId = req.auth!.user.id;
        const input = parseBody(createInviteSchema, req.body);

        const code = `syn_${crypto.randomBytes(8).toString('base64url')}`;
        const ttlMs = input.expiresIn === '24h' ? 24 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000;
        const expiresAt = new Date(Date.now() + ttlMs);
        const maxUses = input.expiresIn === 'single_use' ? 1 : null;

        const [created] = await db
          .insert(workspaceInvites)
          .values({
            workspaceId,
            code,
            role: input.role,
            createdBy: userId,
            expiresAt,
            maxUses,
          })
          .returning();

        if (!created) {
          throw new AppError(500, 'INTERNAL_SERVER_ERROR', 'Failed to create invite.');
        }

        const invite: WorkspaceInviteInfo = {
          id: created.id,
          workspaceId: created.workspaceId,
          code: created.code,
          role: created.role === 'editor' ? 'editor' : 'viewer',
          expiresAt: created.expiresAt.toISOString(),
          maxUses: created.maxUses,
          useCount: created.useCount,
          revokedAt: null,
          createdAt: created.createdAt.toISOString(),
          createdByName: req.auth!.user.displayName,
        };

        res.status(201).json({ invite });
      } catch (err) {
        next(err);
      }
    },
  );

  // Revoke invite (Owner only)
  router.delete(
    '/workspaces/:workspaceId/invites/:inviteId',
    requireAuth,
    requireCsrf,
    requireWorkspaceRole(['owner']),
    async (req, res, next) => {
      try {
        const db = req.db!;
        const workspaceId = getParam(req.params.workspaceId);
        const inviteId = getParam(req.params.inviteId);

        if (!/^[0-9a-f-]{36}$/i.test(inviteId)) {
          throw new AppError(400, 'INVALID_INVITE_ID', 'Invalid invite identifier.');
        }

        const [revoked] = await db
          .update(workspaceInvites)
          .set({ revokedAt: new Date() })
          .where(
            and(eq(workspaceInvites.id, inviteId), eq(workspaceInvites.workspaceId, workspaceId)),
          )
          .returning({ id: workspaceInvites.id });

        if (!revoked) {
          throw new AppError(404, 'INVITE_NOT_FOUND', 'Invite not found.');
        }

        res.status(200).json({ revoked: true });
      } catch (err) {
        next(err);
      }
    },
  );

  // Preview invite by code
  router.get('/invites/:code', requireAuth, limitInvites, async (req, res, next) => {
    try {
      const db = req.db!;
      const userId = req.auth!.user.id;
      const code = getParam(req.params.code).trim();

      const rows = await db
        .select({
          inviteId: workspaceInvites.id,
          code: workspaceInvites.code,
          role: workspaceInvites.role,
          expiresAt: workspaceInvites.expiresAt,
          maxUses: workspaceInvites.maxUses,
          useCount: workspaceInvites.useCount,
          revokedAt: workspaceInvites.revokedAt,
          workspaceId: workspaces.id,
          workspaceName: workspaces.name,
          workspaceDescription: workspaces.description,
        })
        .from(workspaceInvites)
        .innerJoin(workspaces, eq(workspaceInvites.workspaceId, workspaces.id))
        .where(eq(workspaceInvites.code, code))
        .limit(1);

      const row = rows[0];
      if (!row) {
        throw new AppError(404, 'INVITE_NOT_FOUND', 'Invite code not found.');
      }
      if (row.revokedAt) {
        throw new AppError(410, 'INVITE_REVOKED', 'This invite link has been revoked.');
      }
      if (row.expiresAt.getTime() <= Date.now()) {
        throw new AppError(410, 'INVITE_EXPIRED', 'This invite link has expired.');
      }
      if (row.maxUses !== null && row.useCount >= row.maxUses) {
        throw new AppError(
          410,
          'INVITE_EXHAUSTED',
          'This single-use invite has already been used.',
        );
      }

      const existingMember = await db
        .select({ id: workspaceMembers.id })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, row.workspaceId),
            eq(workspaceMembers.userId, userId),
          ),
        )
        .limit(1);

      const payload: InvitePreviewResponse = {
        code: row.code,
        workspaceId: row.workspaceId,
        workspaceName: row.workspaceName,
        workspaceDescription: row.workspaceDescription,
        role: row.role === 'editor' ? 'editor' : 'viewer',
        expiresAt: row.expiresAt.toISOString(),
        alreadyMember: existingMember.length > 0,
      };

      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  // Accept invite by code
  router.post(
    '/invites/:code/accept',
    requireAuth,
    requireCsrf,
    limitInvites,
    async (req, res, next) => {
      try {
        const db = req.db!;
        const userId = req.auth!.user.id;
        const code = getParam(req.params.code).trim();

        const result = await db.transaction(async (tx) => {
          const rows = await tx
            .select()
            .from(workspaceInvites)
            .where(eq(workspaceInvites.code, code))
            .for('update')
            .limit(1);

          const invite = rows[0];
          if (!invite) {
            throw new AppError(404, 'INVITE_NOT_FOUND', 'Invite code not found.');
          }
          if (invite.revokedAt) {
            throw new AppError(410, 'INVITE_REVOKED', 'This invite link has been revoked.');
          }
          if (invite.expiresAt.getTime() <= Date.now()) {
            throw new AppError(410, 'INVITE_EXPIRED', 'This invite link has expired.');
          }
          if (invite.maxUses !== null && invite.useCount >= invite.maxUses) {
            throw new AppError(
              410,
              'INVITE_EXHAUSTED',
              'This single-use invite has already been used.',
            );
          }

          const existingMember = await tx
            .select({ role: workspaceMembers.role })
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, invite.workspaceId),
                eq(workspaceMembers.userId, userId),
              ),
            )
            .limit(1);

          if (existingMember[0]) {
            return {
              workspaceId: invite.workspaceId,
              role: existingMember[0].role,
              alreadyMember: true,
            };
          }

          await tx.insert(workspaceMembers).values({
            workspaceId: invite.workspaceId,
            userId,
            role: invite.role,
          });

          await tx
            .update(workspaceInvites)
            .set({ useCount: sql`${workspaceInvites.useCount} + 1` })
            .where(eq(workspaceInvites.id, invite.id));

          return {
            workspaceId: invite.workspaceId,
            role: invite.role,
            alreadyMember: false,
          };
        });

        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
