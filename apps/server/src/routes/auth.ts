import { and, eq, ne } from 'drizzle-orm';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { AuthSessionResponse, UserProfile } from '@synapse/shared';
import { sessions, users } from '../db/schema.js';
import { requireAuth, requireCsrf, requireDatabase } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  clearSessionCookie,
  createSession,
  deleteSessionByToken,
  hashPassword,
  parseCookies,
  SESSION_COOKIE_NAME,
  setSessionCookie,
  verifyPassword,
} from '../services/auth.js';

const registerSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.').max(254),
  displayName: z
    .string()
    .trim()
    .min(2, 'Display name must be at least 2 characters.')
    .max(80, 'Display name must be at most 80 characters.'),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters.')
    .max(128, 'Password must be at most 128 characters.'),
});

const loginSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.'),
  password: z.string().min(1, 'Password is required.'),
});

const updateProfileSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(2, 'Display name must be at least 2 characters.')
    .max(80, 'Display name must be at most 80 characters.'),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required.'),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters.')
    .max(128, 'New password must be at most 128 characters.'),
});

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? 'Invalid request payload.';
    throw new AppError(400, 'VALIDATION_ERROR', message);
  }
  return parsed.data;
}

export interface AuthRouterOptions {
  authRateLimiter?: RequestHandler;
}

const noopMiddleware: RequestHandler = (_req, _res, next) => next();

export function createAuthRouter(options: AuthRouterOptions = {}): Router {
  const router = Router();
  const limitAuth = options.authRateLimiter ?? noopMiddleware;

  router.post('/auth/register', limitAuth, requireDatabase, async (req, res, next) => {
    try {
      const db = req.db!;
      const input = parseBody(registerSchema, req.body);
      const normalizedEmail = input.email.toLowerCase();

      const existing = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, normalizedEmail))
        .limit(1);

      if (existing.length > 0) {
        throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists.');
      }

      const passwordHash = await hashPassword(input.password);
      const [created] = await db
        .insert(users)
        .values({
          email: normalizedEmail,
          displayName: input.displayName,
          passwordHash,
        })
        .returning({
          id: users.id,
          email: users.email,
          displayName: users.displayName,
          createdAt: users.createdAt,
        });

      if (!created) {
        throw new AppError(500, 'INTERNAL_SERVER_ERROR', 'Failed to create user account.');
      }

      const session = await createSession(db, created.id);
      setSessionCookie(res, session.rawToken, session.expiresAt);

      const payload: AuthSessionResponse = {
        user: {
          id: created.id,
          email: created.email,
          displayName: created.displayName,
          createdAt: created.createdAt.toISOString(),
        },
        csrfToken: session.csrfToken,
      };
      res.status(201).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/login', limitAuth, requireDatabase, async (req, res, next) => {
    try {
      const db = req.db!;
      const input = parseBody(loginSchema, req.body);
      const normalizedEmail = input.email.toLowerCase();

      const rows = await db
        .select({
          id: users.id,
          email: users.email,
          displayName: users.displayName,
          passwordHash: users.passwordHash,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(eq(users.email, normalizedEmail))
        .limit(1);

      const userRow = rows[0];
      if (!userRow || !(await verifyPassword(input.password, userRow.passwordHash))) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
      }

      const session = await createSession(db, userRow.id);
      setSessionCookie(res, session.rawToken, session.expiresAt);

      const payload: AuthSessionResponse = {
        user: {
          id: userRow.id,
          email: userRow.email,
          displayName: userRow.displayName,
          createdAt: userRow.createdAt.toISOString(),
        },
        csrfToken: session.csrfToken,
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/logout', requireAuth, requireCsrf, async (req, res, next) => {
    try {
      const db = req.db!;
      const cookies = parseCookies(req.headers.cookie);
      await deleteSessionByToken(db, cookies[SESSION_COOKIE_NAME]);
      clearSessionCookie(res);
      res.status(200).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.get('/auth/me', requireAuth, (req, res) => {
    const auth = req.auth!;
    const payload: AuthSessionResponse = {
      user: auth.user,
      csrfToken: auth.csrfToken,
    };
    res.status(200).json(payload);
  });

  router.patch('/auth/profile', requireAuth, requireCsrf, async (req, res, next) => {
    try {
      const db = req.db!;
      const auth = req.auth!;
      const input = parseBody(updateProfileSchema, req.body);

      const [updated] = await db
        .update(users)
        .set({
          displayName: input.displayName,
          updatedAt: new Date(),
        })
        .where(eq(users.id, auth.user.id))
        .returning({
          id: users.id,
          email: users.email,
          displayName: users.displayName,
          createdAt: users.createdAt,
        });

      if (!updated) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User account not found.');
      }

      const user: UserProfile = {
        id: updated.id,
        email: updated.email,
        displayName: updated.displayName,
        createdAt: updated.createdAt.toISOString(),
      };
      res.status(200).json({ user });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/password', limitAuth, requireAuth, requireCsrf, async (req, res, next) => {
    try {
      const db = req.db!;
      const auth = req.auth!;
      const input = parseBody(changePasswordSchema, req.body);

      const rows = await db
        .select({ passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, auth.user.id))
        .limit(1);

      const current = rows[0];
      if (!current || !(await verifyPassword(input.currentPassword, current.passwordHash))) {
        throw new AppError(401, 'INVALID_PASSWORD', 'Current password is incorrect.');
      }

      const newHash = await hashPassword(input.newPassword);
      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({ passwordHash: newHash, updatedAt: new Date() })
          .where(eq(users.id, auth.user.id));

        await tx
          .delete(sessions)
          .where(and(eq(sessions.userId, auth.user.id), ne(sessions.id, auth.sessionId)));
      });

      res.status(200).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
