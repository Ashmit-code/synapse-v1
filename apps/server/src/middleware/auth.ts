import { and, eq } from 'drizzle-orm';
import type { NextFunction, Request, Response } from 'express';
import type { WorkspaceRole } from '@synapse/shared';
import { getDb, type Database } from '../db/index.js';
import { workspaceMembers } from '../db/schema.js';
import {
  getSessionFromToken,
  parseCookies,
  SESSION_COOKIE_NAME,
  timingSafeEqualStrings,
  type AuthenticatedSession,
} from '../services/auth.js';
import { AppError } from './errorHandler.js';

declare module 'express-serve-static-core' {
  interface Request {
    db?: Database;
    auth?: AuthenticatedSession;
    workspaceRole?: WorkspaceRole;
  }
}

export function requireDatabase(req: Request, _res: Response, next: NextFunction): void {
  const db = getDb();
  if (!db) {
    next(
      new AppError(
        503,
        'DATABASE_UNAVAILABLE',
        'PostgreSQL database is not configured or unavailable.',
      ),
    );
    return;
  }
  req.db = db;
  next();
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const db = req.db ?? getDb();
    if (!db) {
      throw new AppError(
        503,
        'DATABASE_UNAVAILABLE',
        'PostgreSQL database is not configured or unavailable.',
      );
    }
    req.db = db;

    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[SESSION_COOKIE_NAME];
    const session = await getSessionFromToken(db, rawToken);
    if (!session) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
    }

    req.auth = session;
    next();
  } catch (err) {
    next(err);
  }
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function requireCsrf(req: Request, _res: Response, next: NextFunction): void {
  if (!MUTATING_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  const headerToken = req.get('x-csrf-token');
  const sessionCsrf = req.auth?.csrfToken;
  if (!headerToken || !sessionCsrf || !timingSafeEqualStrings(headerToken, sessionCsrf)) {
    next(new AppError(403, 'CSRF_INVALID', 'Invalid or missing CSRF token.'));
    return;
  }
  next();
}

export function requireWorkspaceRole(allowedRoles: readonly WorkspaceRole[]) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const db = req.db;
      const auth = req.auth;
      const rawWorkspaceId = req.params.workspaceId;
      const workspaceId = Array.isArray(rawWorkspaceId) ? rawWorkspaceId[0] : rawWorkspaceId;

      if (!db || !auth) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
      }
      if (!workspaceId || !/^[0-9a-f-]{36}$/i.test(workspaceId)) {
        throw new AppError(400, 'INVALID_WORKSPACE_ID', 'Invalid workspace identifier.');
      }

      const rows = await db
        .select({ role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.userId, auth.user.id),
          ),
        )
        .limit(1);

      const member = rows[0];
      if (!member) {
        throw new AppError(403, 'FORBIDDEN', 'You do not have access to this workspace.');
      }
      if (!allowedRoles.includes(member.role)) {
        throw new AppError(
          403,
          'FORBIDDEN',
          `This action requires one of the following roles: ${allowedRoles.join(', ')}.`,
        );
      }

      req.workspaceRole = member.role;
      next();
    } catch (err) {
      next(err);
    }
  };
}
