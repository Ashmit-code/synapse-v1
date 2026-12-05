import cors from 'cors';
import express, { type Express } from 'express';
import { env } from './config/env.js';
import type { DatabaseHealth } from './db/index.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createRateLimiter } from './middleware/rateLimit.js';
import { requestLogger } from './middleware/requestLogger.js';
import { createSecurityHeadersMiddleware } from './middleware/securityHeaders.js';
import { createAuthRouter } from './routes/auth.js';
import { createDocumentsRouter } from './routes/documents.js';
import { createFilesRouter } from './routes/files.js';
import { createHealthRouter } from './routes/health.js';
import { createVersionsRouter } from './routes/versions.js';
import { createWhiteboardsRouter } from './routes/whiteboards.js';
import { createWorkspacesRouter } from './routes/workspaces.js';
import { createFileStorageFromEnv, type FileStorageAdapter } from './services/fileStorage.js';
import type { LiveDocAccessor } from './services/versions.js';

export interface RateLimitConfig {
  windowMs?: number;
  authMax?: number;
  inviteMax?: number;
  uploadMax?: number;
}

export interface CreateAppOptions {
  checkDb?: () => Promise<DatabaseHealth>;
  collaborationReady?: boolean;
  getLiveDocAccessor?: () => LiveDocAccessor | null | undefined;
  storage?: FileStorageAdapter;
  isProduction?: boolean;
  rateLimit?: RateLimitConfig;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const app = express();
  const isProduction = options.isProduction ?? env.nodeEnv === 'production';

  app.disable('x-powered-by');
  if (isProduction) {
    app.set('trust proxy', 1);
  }
  app.use(createSecurityHeadersMiddleware({ isProduction }));
  app.use(
    cors({
      origin: env.clientOrigin.split(',').map((origin) => origin.trim()),
      credentials: true,
    }),
  );
  app.use(express.json({ limit: '1mb' }));
  app.use(requestLogger);

  const windowMs = options.rateLimit?.windowMs ?? 15 * 60 * 1000;
  const authRateLimiter = createRateLimiter({
    windowMs,
    maxRequests: options.rateLimit?.authMax ?? (isProduction ? 30 : 120),
    keyPrefix: 'auth',
  });
  const inviteRateLimiter = createRateLimiter({
    windowMs,
    maxRequests: options.rateLimit?.inviteMax ?? (isProduction ? 30 : 120),
    keyPrefix: 'invite',
  });
  const uploadRateLimiter = createRateLimiter({
    windowMs,
    maxRequests: options.rateLimit?.uploadMax ?? (isProduction ? 40 : 120),
    keyPrefix: 'upload',
  });

  const storage = options.storage ?? createFileStorageFromEnv();

  app.use('/api', createHealthRouter(options));
  app.use('/api', createAuthRouter({ authRateLimiter }));
  app.use('/api', createWorkspacesRouter({ inviteRateLimiter }));
  app.use(
    '/api',
    createDocumentsRouter({
      getLiveDocAccessor: options.getLiveDocAccessor,
      storage,
      uploadRateLimiter,
    }),
  );
  app.use('/api', createFilesRouter({ storage, uploadRateLimiter }));
  app.use('/api', createWhiteboardsRouter());
  app.use('/api', createVersionsRouter({ getLiveDocAccessor: options.getLiveDocAccessor }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
