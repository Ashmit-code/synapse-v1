import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config as loadEnv } from 'dotenv';
import { z } from 'zod';

function loadRootEnv(): void {
  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../../.env'),
    path.resolve(import.meta.dirname, '../../../../.env'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      loadEnv({ path: candidate });
      break;
    }
  }
}

loadRootEnv();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().min(1).default('127.0.0.1'),
  CLIENT_ORIGIN: z.string().default('http://localhost:5173,http://127.0.0.1:5173'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  DATABASE_URL: z.string().min(1).optional(),
  SESSION_SECRET: z.string().min(32).optional(),
  FILE_STORAGE_BACKEND: z.enum(['local', 's3']).default('local'),
  FILE_STORAGE_DIR: z.string().min(1).default(path.resolve(process.cwd(), 'data/uploads')),
  MAX_FILE_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .max(100 * 1024 * 1024)
    .default(25 * 1024 * 1024),
  S3_ENDPOINT: z.string().optional(),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
});

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  host: string;
  clientOrigin: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  databaseUrl: string | undefined;
  sessionSecret: string;
  ephemeralSessionSecret: boolean;
  fileStorageBackend: 'local' | 's3';
  fileStorageDir: string;
  maxFileUploadBytes: number;
  s3: {
    endpoint?: string;
    bucket?: string;
    region?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
  };
}

export function loadConfig(rawEnv: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const data = parsed.data;
  if (data.NODE_ENV === 'production' && !data.SESSION_SECRET) {
    throw new Error('SESSION_SECRET (minimum 32 characters) is required in production.');
  }
  if (data.NODE_ENV === 'production' && !data.DATABASE_URL) {
    throw new Error('DATABASE_URL is required in production.');
  }

  const ephemeralSessionSecret = !data.SESSION_SECRET;
  const sessionSecret = data.SESSION_SECRET ?? crypto.randomBytes(32).toString('hex');

  return {
    nodeEnv: data.NODE_ENV,
    port: data.PORT,
    host: data.HOST,
    clientOrigin: data.CLIENT_ORIGIN,
    logLevel: data.LOG_LEVEL,
    databaseUrl: data.DATABASE_URL,
    sessionSecret,
    ephemeralSessionSecret,
    fileStorageBackend: data.FILE_STORAGE_BACKEND,
    fileStorageDir: path.resolve(data.FILE_STORAGE_DIR),
    maxFileUploadBytes: data.MAX_FILE_UPLOAD_BYTES,
    s3: {
      endpoint: data.S3_ENDPOINT,
      bucket: data.S3_BUCKET,
      region: data.S3_REGION,
      accessKeyId: data.S3_ACCESS_KEY_ID,
      secretAccessKey: data.S3_SECRET_ACCESS_KEY,
    },
  };
}

export const env: AppConfig = loadConfig();
