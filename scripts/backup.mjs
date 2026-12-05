/* global process, console */
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

function findPgTool(toolName) {
  const exe = process.platform === 'win32' ? `${toolName}.exe` : toolName;
  const candidates = [
    exe,
    ...(process.platform === 'win32'
      ? [
          `C:\\Program Files\\PostgreSQL\\19\\bin\\${exe}`,
          `C:\\Program Files\\PostgreSQL\\18\\bin\\${exe}`,
          `C:\\Program Files\\PostgreSQL\\17\\bin\\${exe}`,
          `C:\\Program Files\\PostgreSQL\\16\\bin\\${exe}`,
        ]
      : []),
  ];

  for (const candidate of candidates) {
    if (candidate === exe) {
      try {
        execFileSync(candidate, ['--version'], { stdio: 'ignore' });
        return candidate;
      } catch {
        continue;
      }
    }
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    `Could not locate ${toolName}. Ensure PostgreSQL client tools are installed and on PATH.`,
  );
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function countFilesRecursive(dirPath) {
  if (!fs.existsSync(dirPath)) return { count: 0, totalBytes: 0 };
  let count = 0;
  let totalBytes = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const sub = countFilesRecursive(full);
      count += sub.count;
      totalBytes += sub.totalBytes;
    } else if (entry.isFile()) {
      count += 1;
      totalBytes += fs.statSync(full).size;
    }
  }
  return { count, totalBytes };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node scripts/backup.mjs [--out <backup-dir>]');
    process.exit(0);
  }

  const rootDir = path.resolve(import.meta.dirname, '..');
  loadEnvFile(path.join(rootDir, '.env'));

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('Error: DATABASE_URL is not set. Configure .env or environment variables.');
    process.exit(1);
  }

  const outFlagIdx = args.indexOf('--out');
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir =
    outFlagIdx >= 0 && args[outFlagIdx + 1]
      ? path.resolve(args[outFlagIdx + 1])
      : path.join(rootDir, 'backups', `synapse-backup-${timestamp}`);

  fs.mkdirSync(backupDir, { recursive: true });

  const pgDump = findPgTool('pg_dump');
  const dumpFile = path.join(backupDir, 'database.dump');

  console.log(`Creating PostgreSQL custom-format dump at ${dumpFile}...`);
  execFileSync(
    pgDump,
    ['--format=custom', '--no-owner', '--no-acl', `--file=${dumpFile}`, databaseUrl],
    { stdio: 'inherit' },
  );

  const storageDir = path.resolve(
    rootDir,
    process.env.FILE_STORAGE_DIR || path.join('data', 'uploads'),
  );
  const uploadsBackupDir = path.join(backupDir, 'uploads');
  let uploadStats = { count: 0, totalBytes: 0 };

  if (fs.existsSync(storageDir)) {
    fs.cpSync(storageDir, uploadsBackupDir, { recursive: true });
    uploadStats = countFilesRecursive(uploadsBackupDir);
  } else {
    fs.mkdirSync(uploadsBackupDir, { recursive: true });
  }

  const dumpStat = fs.statSync(dumpFile);
  const manifest = {
    version: '1.0',
    createdAt: new Date().toISOString(),
    database: {
      file: 'database.dump',
      format: 'custom',
      sizeBytes: dumpStat.size,
      sha256: sha256File(dumpFile),
    },
    uploads: {
      sourceDir: path.relative(rootDir, storageDir) || 'data/uploads',
      fileCount: uploadStats.count,
      totalBytes: uploadStats.totalBytes,
    },
  };

  const manifestPath = path.join(backupDir, 'manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  console.log('Backup completed successfully.');
  console.log(`Manifest: ${manifestPath}`);
}

main();
