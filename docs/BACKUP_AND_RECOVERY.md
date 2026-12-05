# SYNAPSE V1 — Backup, Recovery & Reliability Guide (`BACKUP_AND_RECOVERY.md`)

**Status:** Phase 10 Verified  
**Scope:** PostgreSQL database, binary file uploads (`FILE_STORAGE_DIR`), CRDT persistence, and server reliability

---

## 1. Data Inventory (What Must Be Backed Up)

To achieve a complete, recoverable backup of a SYNAPSE V1 deployment, two stateful stores must be backed up together:

1. **PostgreSQL Database (`DATABASE_URL`):**
   - `users`, `sessions`
   - `workspaces`, `workspace_members`, `workspace_invites`
   - `documents`, `yjs_updates`, `document_versions` (immutable snapshots)
   - `whiteboards`, `whiteboard_yjs_updates`, `whiteboard_versions` (immutable snapshots)
   - `workspace_files`, `pdf_annotations`
2. **Binary File Storage (`FILE_STORAGE_DIR`, default `data/uploads`):**
   - Uploaded `.pdf`, `.docx`, `.pptx`, `.md`, and `.txt` payloads referenced by `workspace_files.storage_key`.

---

## 2. Automated Backup & Restore Scripts

SYNAPSE provides cross-platform Node.js scripts in `scripts/backup.mjs` and `scripts/restore.mjs`:

### Creating a Backup
```bash
npm run backup
# Optional custom output directory:
npm run backup -- --out backups/manual-2026-11-30
```
What `scripts/backup.mjs` does:
1. Loads `.env` and locates `pg_dump` (from `PATH` or standard Windows PostgreSQL installation directories).
2. Runs `pg_dump --format=custom --no-owner --no-acl` to produce `database.dump`.
3. Copies `FILE_STORAGE_DIR` into `uploads/`.
4. Writes `manifest.json` containing the timestamp, `database.dump` byte size, SHA-256 checksum, and upload file count/size.

### Restoring from a Backup
```bash
# 1. Verify backup integrity without modifying the database:
node scripts/restore.mjs backups/synapse-backup-<timestamp>

# 2. Perform the restore (requires explicit --confirm flag):
npm run restore -- backups/synapse-backup-<timestamp> --confirm
```
What `scripts/restore.mjs` does:
1. Verifies `manifest.json` and `database.dump` exist.
2. Recomputes the SHA-256 checksum of `database.dump` and aborts if it does not match `manifest.json`.
3. Refuses to proceed unless `--confirm` is explicitly passed.
4. Runs `pg_restore --clean --if-exists --no-owner --no-acl` against `DATABASE_URL`.
5. Restores binary files from `uploads/` into `FILE_STORAGE_DIR`.

> **Note:** Stop the SYNAPSE server before running a full restore so active Hocuspocus rooms and connection pools do not hold stale state or locks.

---

## 3. Manual `pg_dump` / `pg_restore` Commands

### Windows (Native PostgreSQL 19 on port 5433, per `DEC-007`)
```powershell
& "C:\Program Files\PostgreSQL\19\bin\pg_dump.exe" `
  --format=custom --no-owner --no-acl `
  --file="synapse.dump" `
  "postgresql://postgres:YOUR_PASSWORD@localhost:5433/synapse"

& "C:\Program Files\PostgreSQL\19\bin\pg_restore.exe" `
  --clean --if-exists --no-owner --no-acl `
  --dbname="postgresql://postgres:YOUR_PASSWORD@localhost:5433/synapse" `
  "synapse.dump"
```

### Linux / macOS
```bash
pg_dump --format=custom --no-owner --no-acl --file=synapse.dump "$DATABASE_URL"
pg_restore --clean --if-exists --no-owner --no-acl --dbname="$DATABASE_URL" synapse.dump
```

---

## 4. Reliability & Data-Safety Mechanisms

1. **Durable CRDT Persistence (`DEC-002`):**
   - Incoming Yjs document and whiteboard updates are written inside PostgreSQL transactions (`persistYjsUpdate` / `persistWhiteboardYjsUpdate`) with SHA-256 deduplication (`onConflictDoNothing`).
   - `server_persisted` acknowledgements are emitted **only after** the PostgreSQL transaction commits.
   - `onDisconnect` flushes any debounced compaction/checkpoint work immediately.
2. **Immutable Version History Isolation (`DEC-006`):**
   - `document_versions` and `whiteboard_versions` are stored independently from live `yjs_updates` compaction, ensuring historical checkpoints cannot be lost during update compaction.
3. **Database Connection Pool & Health Checks:**
   - `apps/server/src/db/index.ts` configures `pg.Pool` with `max: 10`, `idleTimeoutMillis: 30_000`, `connectionTimeoutMillis: 3_000`, and an error listener.
   - `GET /api/health` (`apps/server/src/routes/health.ts`) executes `SELECT 1` and reports `status: 'ok' | 'degraded'`, database latency, and collaboration readiness.
4. **Graceful Shutdown (`apps/server/src/index.ts`):**
   - Handles `SIGINT` and `SIGTERM` by closing the HTTP server, flushing pending Hocuspocus stores and closing WebSocket connections (`collaboration.destroy()`), and draining the PostgreSQL pool (`closeDatabase()`), with a 5-second force-exit safety timer.
5. **Client-Side Offline Resilience (`DEC-004`, `DEC-008`):**
   - Local CRDT state persists in IndexedDB via `y-indexeddb` alongside `lastAckedStateVector`.
   - If a user's write permission is revoked while offline, rejected local edits are preserved in an exportable JSON conflict copy.

---

## 5. Recovery Limitations (Honest Disclosure)

- **RPO (Recovery Point Objective):** Determined by backup frequency. Changes committed between scheduled backups are not covered unless PostgreSQL WAL archiving / point-in-time recovery (PITR) is enabled by the operator.
- **Browser Storage Eviction:** Client-side offline edits stored in IndexedDB are subject to browser storage quotas and user clearing of site data (`navigator.storage.persist()` is requested where supported, but cannot guarantee immunity from OS/browser cleanup).
- **Backup Consistency:** File-system copy of `FILE_STORAGE_DIR` and `pg_dump` are sequential; for high-traffic production deployments, snapshot the volume or pause uploads during backup.
