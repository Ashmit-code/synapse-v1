import { createHocuspocusCollaboration } from './collaboration/hocuspocus.js';
import { env } from './config/env.js';
import { checkDatabaseHealth, closeDatabase, getDb } from './db/index.js';
import { logger } from './lib/logger.js';
import { createUnifiedServer } from './server.js';

async function main(): Promise<void> {
  if (env.ephemeralSessionSecret) {
    logger.warn(
      'SESSION_SECRET is not set; using an ephemeral in-memory secret for this development session.',
    );
  }

  const dbHealth = await checkDatabaseHealth();
  if (dbHealth.status === 'connected') {
    logger.info('PostgreSQL connection verified', { latencyMs: dbHealth.latencyMs });
  } else {
    logger.warn('PostgreSQL is not currently connected', {
      status: dbHealth.status,
      message: dbHealth.message,
    });
  }

  const db = getDb();
  const collaboration = db ? createHocuspocusCollaboration(db) : null;

  const { httpServer, setCollaborationUpgradeHandler, setLiveDocAccessor } = createUnifiedServer({
    collaborationReady: Boolean(collaboration),
  });

  if (collaboration) {
    setCollaborationUpgradeHandler(collaboration.upgradeHandler);
    setLiveDocAccessor(collaboration);
  }

  httpServer.listen(env.port, env.host, () => {
    logger.info('SYNAPSE unified server listening', {
      url: `http://${env.host}:${env.port}`,
      nodeEnv: env.nodeEnv,
      collaborationPath: '/collaboration',
    });
  });

  const shutdown = async (signal: string): Promise<void> => {
    logger.info('Shutting down SYNAPSE server', { signal });
    const forceTimer = setTimeout(() => {
      logger.warn('Forcing server shutdown after timeout');
      process.exit(1);
    }, 5_000);
    forceTimer.unref();

    httpServer.close(async () => {
      clearTimeout(forceTimer);
      await collaboration?.destroy();
      await closeDatabase();
      logger.info('SYNAPSE server stopped cleanly');
      process.exit(0);
    });
    httpServer.closeAllConnections?.();
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void main();
