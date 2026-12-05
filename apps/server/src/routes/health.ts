import { Router } from 'express';
import type { HealthResponse } from '@synapse/shared';
import { checkDatabaseHealth, type DatabaseHealth } from '../db/index.js';

export interface HealthRouterOptions {
  checkDb?: () => Promise<DatabaseHealth>;
  collaborationReady?: boolean;
}

export function createHealthRouter(options: HealthRouterOptions = {}): Router {
  const router = Router();
  const checkDb = options.checkDb ?? (() => checkDatabaseHealth());

  router.get('/health', async (_req, res) => {
    const dbHealth = await checkDb();
    const isOk = dbHealth.status === 'connected';

    const payload: HealthResponse = {
      status: isOk ? 'ok' : 'degraded',
      service: 'synapse-server',
      version: '0.1.0',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      database: dbHealth,
      collaboration: {
        path: '/collaboration',
        ready: options.collaborationReady ?? false,
      },
    };

    res.status(200).json(payload);
  });

  router.get('/info', (_req, res) => {
    res.status(200).json({
      name: 'SYNAPSE V1 API',
      version: '0.1.0',
      architecture: 'unified-http-ws',
      collaborationPath: '/collaboration',
    });
  });

  return router;
}
