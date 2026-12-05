import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env.js';
import { AppError } from '../middleware/errorHandler.js';

/**
 * DEC-009: Storage abstraction allowing local disk storage in development
 * and S3-compatible object storage in production.
 */
export interface FileStorageAdapter {
  readonly backend: 'local' | 's3';
  putObject(key: string, data: Buffer, contentType: string): Promise<void>;
  getObject(key: string): Promise<Buffer>;
  deleteObject(key: string): Promise<void>;
  deletePrefix(prefix: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

export class LocalDiskFileStorage implements FileStorageAdapter {
  public readonly backend = 'local' as const;
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
  }

  private resolveSafePath(key: string): string {
    if (key.includes('\0')) {
      throw new AppError(400, 'INVALID_STORAGE_KEY', 'Invalid file storage key.');
    }
    const normalizedKey = key.replace(/^[/\\]+/, '');
    if (!normalizedKey || normalizedKey.includes('..') || path.isAbsolute(normalizedKey)) {
      throw new AppError(400, 'INVALID_STORAGE_KEY', 'Invalid file storage key.');
    }
    const resolved = path.resolve(this.baseDir, normalizedKey);
    const relative = path.relative(this.baseDir, resolved);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new AppError(400, 'INVALID_STORAGE_KEY', 'Storage path escapes base directory.');
    }
    return resolved;
  }

  async putObject(key: string, data: Buffer, _contentType: string): Promise<void> {
    const filePath = this.resolveSafePath(key);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, data);
  }

  async getObject(key: string): Promise<Buffer> {
    const filePath = this.resolveSafePath(key);
    try {
      return await fs.readFile(filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new AppError(404, 'FILE_PAYLOAD_NOT_FOUND', 'Stored file payload was not found.');
      }
      throw err;
    }
  }

  async deleteObject(key: string): Promise<void> {
    const filePath = this.resolveSafePath(key);
    try {
      await fs.unlink(filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }
  }

  async deletePrefix(prefix: string): Promise<void> {
    const targetPath = this.resolveSafePath(prefix);
    await fs.rm(targetPath, { recursive: true, force: true });
  }

  async exists(key: string): Promise<boolean> {
    const filePath = this.resolveSafePath(key);
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }
}

export interface S3StorageConfig {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/**
 * S3-compatible storage adapter interface (DEC-009).
 * Uses standard S3-compatible configuration; in V1 self-hosted deployments without
 * an S3 client SDK installed, attempting S3 operations fails loudly with a clear
 * configuration error rather than silently dropping files.
 */
export class S3CompatibleFileStorage implements FileStorageAdapter {
  public readonly backend = 's3' as const;
  private readonly config: S3StorageConfig;

  constructor(config: Partial<S3StorageConfig>) {
    if (
      !config.endpoint ||
      !config.bucket ||
      !config.region ||
      !config.accessKeyId ||
      !config.secretAccessKey
    ) {
      throw new Error(
        'S3_ENDPOINT, S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY are required when FILE_STORAGE_BACKEND=s3.',
      );
    }
    this.config = config as S3StorageConfig;
  }

  private getObjectUrl(key: string): string {
    const base = this.config.endpoint.replace(/\/+$/, '');
    const cleanKey = key.replace(/^\/+/, '');
    return `${base}/${this.config.bucket}/${cleanKey}`;
  }

  async putObject(key: string, _data: Buffer, _contentType: string): Promise<void> {
    void this.getObjectUrl(key);
    throw new AppError(
      501,
      'S3_NOT_CONFIGURED',
      'S3-compatible object storage adapter requires an S3 signing/SDK integration in production.',
    );
  }

  async getObject(key: string): Promise<Buffer> {
    void this.getObjectUrl(key);
    throw new AppError(
      501,
      'S3_NOT_CONFIGURED',
      'S3-compatible object storage adapter requires an S3 signing/SDK integration in production.',
    );
  }

  async deleteObject(key: string): Promise<void> {
    void this.getObjectUrl(key);
    throw new AppError(
      501,
      'S3_NOT_CONFIGURED',
      'S3-compatible object storage adapter requires an S3 signing/SDK integration in production.',
    );
  }

  async deletePrefix(prefix: string): Promise<void> {
    void this.getObjectUrl(prefix);
    throw new AppError(
      501,
      'S3_NOT_CONFIGURED',
      'S3-compatible object storage adapter requires an S3 signing/SDK integration in production.',
    );
  }

  async exists(key: string): Promise<boolean> {
    void this.getObjectUrl(key);
    return false;
  }
}

export function createFileStorageFromEnv(): FileStorageAdapter {
  if (env.fileStorageBackend === 's3') {
    return new S3CompatibleFileStorage(env.s3);
  }
  return new LocalDiskFileStorage(env.fileStorageDir);
}
