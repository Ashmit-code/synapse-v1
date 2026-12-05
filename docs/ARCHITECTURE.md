# SYNAPSE V1 — System Architecture (`ARCHITECTURE.md`)

**Status:** Phase 12 Verified (V1 Release Candidate)  
**References:** [SECURITY.md](SECURITY.md), [BACKUP_AND_RECOVERY.md](BACKUP_AND_RECOVERY.md), [API.md](API.md), [TESTING.md](TESTING.md)

---

## 1. High-Level Topology (`DEC-003`)

SYNAPSE V1 uses a **unified stateful Node.js `http.Server`** (`apps/server/src/server.ts`) paired with a **React 19 + Vite 8 PWA frontend** (`apps/web`):

```text
Browser (React 19 + Tiptap 3 + Konva 10 + PDF.js 6 + Yjs + y-indexeddb + Workbox SW)
  │
  ├── HTTPS /api/*  ──────────────► Express 5 REST API (apps/server/src/app.ts)
  │                                  ├─ Auth, Sessions, CSRF, Rate Limiting
  │                                  ├─ Workspaces, Members, Invites (RBAC)
  │                                  ├─ Documents, Whiteboards, Versions
  │                                  └─ Files, DOCX/MD/TXT Import/Export, PDF Annotations
  │
  └── WSS /collaboration ─────────► Hocuspocus 4 Server (apps/server/src/collaboration/hocuspocus.ts)
                                     ├─ Origin CSWSH Check & Session Auth (onAuthenticate)
                                     ├─ Room Authorization (doc:<uuid>, wb:<uuid>)
                                     └─ Durable PostgreSQL Persistence + server_persisted Acks
  │
  ▼
PostgreSQL (pg + drizzle-orm) + FileStorageAdapter (LocalDiskFileStorage / S3 stub)
```

Because Hocuspocus maintains in-memory Yjs rooms and long-lived WebSocket connections, production deployments require a **stateful Node.js process/container** behind a TLS-terminating reverse proxy (`https://` + `wss://`), rather than stateless serverless functions.

---

## 2. Monorepo Structure

```text
SYNAPSE/
├── apps/
│   ├── server/          # Unified Express 5 + Hocuspocus 4 server, Drizzle schema & migrations
│   │   ├── drizzle/     # Versioned SQL migrations (0000..0006)
│   │   └── src/
│   │       ├── collaboration/  # Hocuspocus lifecycle, durable Yjs persistence, acks
│   │       ├── config/         # Zod-validated environment loader (env.ts)
│   │       ├── db/             # pg.Pool + Drizzle schema (13 tables)
│   │       ├── lib/            # Logger with secret redaction, HTTP error helpers
│   │       ├── middleware/     # Auth, CSRF, RBAC, rate limiting, security headers
│   │       ├── routes/         # REST routers (health, auth, workspaces, docs, whiteboards, versions, files)
│   │       └── services/       # Business logic, file validation, storage adapter, DOCX/MD/TXT
│   └── web/             # React 19 + TypeScript + Vite 8 + Tailwind CSS v4 + Motion 14
│       ├── public/      # Favicon & PWA icons
│       └── src/
│           ├── components/     # Shell, auth, workspaces, documents, whiteboards, versions, files, UI
│           ├── lib/            # API client, IndexedDB offline cache, Yjs/Hocuspocus hooks, sync state
│           └── styles/         # tokens.css (60/30/10 palette) & index.css
├── packages/
│   └── shared/          # Shared RBAC matrix, CRDT document/whiteboard helpers, file constants, types
├── e2e/                 # Playwright Chromium end-to-end specs
├── scripts/             # Cross-platform PostgreSQL + uploads backup.mjs & restore.mjs
└── docs/                # Architecture, design system, security, testing, and decision docs
```

---

## 3. Collaboration & Offline-First Data Flow (`DEC-001`, `DEC-002`, `DEC-004`, `DEC-005`)

### 3.1 Multi-Page Document CRDT Model (`packages/shared/src/documentCrdt.ts`)
- Each document is a `Y.Doc` containing:
  - `pageOrder`: `Y.Array<string>` of stable `pageId` UUIDs.
  - `pages`: `Y.Map<Y.Map>` storing per-page metadata (`title`, `status: 'active' | 'soft_deleted'`, `deletedAt`, `deletedBy`, `lastEditedAt`, `lastEditedBy`).
  - Per-page rich-text content in `Y.XmlFragment` keyed by `page:<pageId>`.
- **Soft-Delete Tombstones:** Deleting a page marks `status = 'soft_deleted'` rather than removing the fragment. If an offline editor modifies a page that was deleted online, both states are preserved and surfaced via the 3-option Owner Conflict Resolution Modal (Restore Page, Keep Deleted & Archive, or Duplicate as New Page).
- **UndoManager Guard:** Tiptap's `UndoManager` is bound only after `y-indexeddb` `whenSynced` resolves so `Ctrl+Z` cannot undo initial local hydration.

### 3.2 Whiteboard CRDT Model (`packages/shared/src/whiteboardCrdt.ts`)
- Each whiteboard is a `Y.Doc` with a `shapes` `Y.Map` keyed by `shapeId` UUID, storing nested `Y.Map` attributes (`type`, `x`, `y`, `width`, `height`, `rotation`, `fill`, `stroke`, `points`, `text`, `zIndex`, `deletedAt`).
- Live drag/resize previews and collaborator cursors are broadcast over throttled Yjs Awareness and committed to `Y.Doc` on throttled intervals / pointer-up.

### 3.3 Durable Persistence & Explicit Acknowledgements
1. Local edits write immediately to `Y.Doc` and `y-indexeddb` in the browser.
2. When online, Hocuspocus transmits updates to the server over `/collaboration`.
3. `apps/server/src/collaboration/hocuspocus.ts` persists incoming updates inside a PostgreSQL transaction (`yjs_updates` / `whiteboard_yjs_updates` with SHA-256 deduplication) and compacts periodic snapshots into `documents.yjs_snapshot` / `whiteboards.yjs_snapshot`.
4. **Only after** the PostgreSQL transaction commits does the server emit a stateless `server_persisted` acknowledgement containing the committed state vector.
5. The client stores `lastAckedStateVector` in IndexedDB and derives accurate UI states: `Offline (unsynced local changes)`, `Reconnecting`, `Syncing`, `Saved locally / Persisting to server`, and `Synchronized`.
6. **Offline Permission Revocation (`DEC-008`):** If a user's write access is revoked while offline, the server rejects their pending updates on reconnect and the client exports/preserves the rejected local edits as a downloadable JSON conflict copy.

### 3.4 Offline App Shell (`vite-plugin-pwa`)
- Workbox precaches the production app shell (`dist/`), including self-hosted `@fontsource` fonts (`Newsreader`, `Plus Jakarta Sans`, `JetBrains Mono`), enabling offline browser refresh.
- Workspace/document metadata and the current user profile snapshot are cached in IndexedDB.
- Binary attachments (PDF/DOCX/PPTX) remain online-only by default with explicit offline placeholders unless selectively cached by the user.

---

## 4. Database Schema (`apps/server/src/db/schema.ts`)

PostgreSQL is accessed via `pg` + `drizzle-orm` with versioned SQL migrations in `apps/server/drizzle/`:

| Table | Purpose |
|---|---|
| `users` | User accounts (`email`, `display_name`, `password_hash`) |
| `sessions` | SHA-256 hashed session tokens, CSRF tokens, expiration |
| `workspaces` | Shared workspace metadata |
| `workspace_members` | RBAC memberships (`owner`, `editor`, `viewer`) |
| `workspace_invites` | Expiring shareable invite codes with max-use & revocation tracking |
| `documents` | Multi-page document metadata & compacted `yjs_snapshot` |
| `yjs_updates` | Append-only durable Yjs update log for documents (SHA-256 deduplicated) |
| `document_versions` | Immutable document checkpoints isolated from live `yjs_updates` compaction (`DEC-006`) |
| `whiteboards` | Whiteboard metadata & compacted `yjs_snapshot` |
| `whiteboard_yjs_updates` | Append-only durable Yjs update log for whiteboards |
| `whiteboard_versions` | Immutable whiteboard checkpoints isolated from live compaction (`DEC-006`) |
| `workspace_files` | Binary attachment metadata (`format`, `mime_type`, `size_bytes`, `storage_key`, `sha256`) |
| `pdf_annotations` | Non-destructive PDF overlay highlights & sticky notes (`rect_json`, `quote_text`, `comment`) |

---

## 5. File Storage & Interoperability (`DEC-009`)

- **Storage Abstraction (`apps/server/src/services/fileStorage.ts`):** `FileStorageAdapter` interface implemented by `LocalDiskFileStorage` (with path-traversal guards) and `S3CompatibleFileStorage` (explicit V1 stub returning `501 S3_NOT_CONFIGURED`).
- **Validation (`apps/server/src/services/fileValidation.ts`):** Enforces size limits (`MAX_FILE_UPLOAD_BYTES`, default 25 MB), extension allowlists, MIME checks, and magic-byte verification (`%PDF-`, ZIP `PK\x03\x04` + `word/` or `ppt/`, strict UTF-8 for `.md`/`.txt`).
- **Interoperability:**
  - **DOCX:** `mammoth` import, `docx` export.
  - **Markdown / TXT:** Bidirectional import and export.
  - **PDF:** `pdfjs-dist` viewer with non-destructive overlay annotations stored in PostgreSQL and exportable as JSON.
  - **PPTX:** Upload, storage, and download only (no native editor in V1).

---

## 6. Performance & Code-Splitting

`apps/web/src/App.tsx` and `FileManagementView.tsx` lazy-load heavy feature modules (`DocumentEditorView`, `WhiteboardEditorView`, `PdfViewerView`) via `React.lazy` + `Suspense`, reducing the initial JS bundle by 70% (`570.58 kB` raw / `171.01 kB` gzipped) while preserving Workbox PWA offline precaching.
