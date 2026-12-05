# Changelog

All notable changes to **SYNAPSE** are documented in this file.

## [1.0.0] — 2026-11-30 (V1 Release Candidate)

### Added
- **Authentication & Workspaces (Phase 3):** Registration and login (`bcryptjs`), `HttpOnly` / `SameSite=lax` session cookies, CSRF protection (`x-csrf-token`), profile & password management (with other-session invalidation), workspace CRUD, expiring shareable invite codes, and server-enforced RBAC (`Owner`, `Editor`, `Viewer`).
- **Collaborative Multi-Page Document Editor (Phase 4):** Tiptap v3 + ProseMirror rich-text editor backed by Yjs CRDTs (`pageId` container, per-page `Y.XmlFragment`, soft-delete tombstones, guarded `UndoManager`, live collaborator carets & presence).
- **Offline-First Engine (Phase 5):** Workbox Service Worker (`vite-plugin-pwa`) for offline app-shell precaching, `y-indexeddb` CRDT persistence, IndexedDB metadata/profile cache, `navigator.storage.persist()` request, and accurate sync status indicators (`Offline (unsynced local changes)`, `Reconnecting`, `Syncing`, `Saved locally / Persisting to server`, `Synchronized`).
- **Synchronization & Conflict Recovery (Phase 6):** Unified Express 5 + Hocuspocus 4 `http.Server` (`/collaboration` WebSocket upgrade), durable PostgreSQL `yjs_updates` append-only log + periodic compaction, stateless `server_persisted` acknowledgements emitted only after DB commit, edit-vs-delete 3-option Owner conflict resolution modal, and exportable local conflict copies on offline permission revocation.
- **Collaborative Whiteboard (Phase 7):** Konva.js (`react-konva`) interactive canvas with Rectangle, Ellipse, Line, Arrow, Freehand, and Text tools, Stroke/Fill swatch popover, zoom/pan controls, undo/redo, `Y.Map` CRDT shape storage, and throttled Yjs Awareness cursors.
- **Version History & Restoration (Phase 8):** Immutable `document_versions` and `whiteboard_versions` checkpoints in PostgreSQL isolated from live `yjs_updates` compaction, read-only snapshot preview banner, and forward restoration.
- **File Management & Interoperability (Phase 9):** Workspace file upload/download with MIME + magic-byte validation, DOCX import (`mammoth`) and export (`docx`), Markdown and TXT import/export, PDF.js viewer with non-destructive JSON overlay annotations and export, PPTX attachment-only storage, and selective offline caching.
- **Security, Backup & QA (Phases 10–11):** Security headers (`CSP`, `X-Frame-Options`, `HSTS` in prod), WebSocket `Origin` CSWSH protection, rate limiting, log redaction, cross-platform `scripts/backup.mjs` and `scripts/restore.mjs` with SHA-256 verification, code-splitting (`React.lazy`), and full Vitest + Playwright QA verification.
