import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import * as schema from './schema.js';

export type Database = NodePgDatabase<typeof schema>;

let pool: Pool | null = null;
let dbInstance: Database | null = null;

export function getPool(): Pool | null {
  if (!env.databaseUrl) {
    return null;
  }
  if (!pool) {
    pool = new Pool({
      connectionString: env.databaseUrl,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 3_000,
    });
    pool.on('error', (err) => {
      logger.error('Unexpected PostgreSQL pool error', { error: err.message });
    });
  }
  return pool;
}

export function getDb(): Database | null {
  const activePool = getPool();
  if (!activePool) {
    return null;
  }
  if (!dbInstance) {
    dbInstance = drizzle(activePool, { schema });
  }
  return dbInstance;
}

export interface DatabaseHealth {
  status: 'connected' | 'disconnected' | 'unconfigured';
  latencyMs?: number;
  message?: string;
}

export async function checkDatabaseHealth(
  targetPool: Pool | null = getPool(),
): Promise<DatabaseHealth> {
  if (!targetPool) {
    return {
      status: 'unconfigured',
      message: 'DATABASE_URL is not set. Copy .env.example to .env and configure PostgreSQL.',
    };
  }

  const start = performance.now();
  try {
    await targetPool.query('SELECT 1');
    const latencyMs = Math.round((performance.now() - start) * 100) / 100;
    return { status: 'connected', latencyMs };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown PostgreSQL connection error';
    return { status: 'disconnected', message };
  }
}

export async function closeDatabase(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
    dbInstance = null;
  }
}
