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

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log('Usage: node scripts/restore.mjs <backup-dir> --confirm');
    process.exit(0);
  }

  const confirmed = args.includes('--confirm');
  const backupArg = args.find((arg) => !arg.startsWith('--'));
  if (!backupArg) {
    console.error('Error: Please provide the backup directory path.');
    process.exit(1);
  }

  const rootDir = path.resolve(import.meta.dirname, '..');
  loadEnvFile(path.join(rootDir, '.env'));

  const backupDir = path.resolve(backupArg);
  const manifestPath = path.join(backupDir, 'manifest.json');
  const dumpFile = path.join(backupDir, 'database.dump');

  if (!fs.existsSync(manifestPath) || !fs.existsSync(dumpFile)) {
    console.error(
      `Error: Invalid backup directory (missing manifest.json or database.dump): ${backupDir}`,
    );
    process.exit(1);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const actualSha = sha256File(dumpFile);
  if (manifest.database?.sha256 && actualSha !== manifest.database.sha256) {
    console.error(
      'Error: Backup integrity check failed (database.dump SHA-256 mismatch). Aborting restore.',
    );
    process.exit(1);
  }

  if (!confirmed) {
    console.error(
      'Refusing to run destructive restore without --confirm. Integrity check passed; re-run with --confirm to restore.',
    );
    process.exit(1);
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('Error: DATABASE_URL is not set.');
    process.exit(1);
  }

  const pgRestore = findPgTool('pg_restore');
  console.log(`Restoring PostgreSQL database from ${dumpFile}...`);
  execFileSync(
    pgRestore,
    ['--clean', '--if-exists', '--no-owner', '--no-acl', `--dbname=${databaseUrl}`, dumpFile],
    { stdio: 'inherit' },
  );

  const uploadsBackupDir = path.join(backupDir, 'uploads');
  const storageDir = path.resolve(
    rootDir,
    process.env.FILE_STORAGE_DIR || path.join('data', 'uploads'),
  );

  if (fs.existsSync(uploadsBackupDir)) {
    fs.mkdirSync(storageDir, { recursive: true });
    fs.cpSync(uploadsBackupDir, storageDir, { recursive: true, force: true });
    console.log(`Restored binary uploads to ${storageDir}.`);
  }

  console.log('Restore completed successfully.');
}

main();
