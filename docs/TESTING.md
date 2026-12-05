# SYNAPSE V1 — Testing Strategy & Suite Guide (`TESTING.md`)

**Status:** Phase 12 Verified  
**Test Runners:** Vitest (`vitest run`) + Playwright (`@playwright/test`)

---

## 1. Automated Verification Commands

Run the full verification pipeline from the repository root:

```bash
npm run format:check   # Prettier formatting check across all workspaces
npm run typecheck      # TypeScript strict --noEmit for shared, server, and web
npm run lint           # ESLint across all TypeScript/React/Node sources
npm run build          # Production build (shared tsc, server tsc, web vite build + Workbox SW)
npm run test           # Vitest unit & integration test suite (17 files, 95 tests)
npm run test:e2e       # Playwright Chromium end-to-end suite (11 spec files, 18 tests)
```

> **Note on E2E Concurrency:** Running Playwright with `--workers=1` (configured for CI and recommended locally) prevents auth rate-limiter contention and `vite preview` port/CPU contention when `e2e/offline.spec.ts` builds and serves the production PWA bundle.

---

## 2. Unit & Integration Test Coverage (`Vitest`)

### `@synapse/shared` (`packages/shared`)
- **`src/index.test.ts` (3 tests):** RBAC permission matrix (`Owner`, `Editor`, `Viewer`), sync status labels, and collaborator color slot assignment.
- **`src/documentCrdt.test.ts` (16 tests):** Multi-page document CRDT model (`pageId` container, page creation/reordering/renaming, `soft_deleted` tombstones, edit-vs-delete conflict detection & 3-option resolution, `server_persisted` ack state-vector coverage, page setup & pagination metadata).
- **`src/whiteboardCrdt.test.ts` (5 tests):** Whiteboard `Y.Map` shape CRUD, soft-delete tombstones, and z-order management.

### `@synapse/server` (`apps/server`)
- **`src/__tests__/server.test.ts` (8 tests):** Health endpoint (`/api/health`), structured 404/400 error handling, and `/collaboration` WebSocket upgrade routing.
- **`src/__tests__/auth-workspaces.test.ts` (9 tests):** User registration/login (`bcryptjs`), HttpOnly session cookies, CSRF token enforcement, workspace CRUD, expiring invite codes, and server-side RBAC enforcement.
- **`src/__tests__/documents-collaboration.test.ts` (4 tests):** Document REST APIs, Hocuspocus `onAuthenticate` room/role checks, durable `yjs_updates` PostgreSQL persistence, compaction, and `server_persisted` acks.
- **`src/__tests__/whiteboards-collaboration.test.ts` (3 tests):** Whiteboard REST APIs, Hocuspocus room sync, and RBAC enforcement.
- **`src/__tests__/versions.test.ts` (2 tests):** Immutable `document_versions` and `whiteboard_versions` checkpoints, isolation from live `yjs_updates` compaction, RBAC, and forward restoration.
- **`src/__tests__/files.test.ts` (3 tests):** File upload/download, MIME + magic-byte validation, DOCX/MD/TXT import & export, PDF overlay annotations CRUD + JSON export, and PPTX attachment-only handling.
- **`src/__tests__/docx-import-assets.test.ts` (7 tests):** OOXML DOCX import parsing, multi-section layout geometry, breaks, tables, and authenticated PNG/image asset extraction.
- **`src/__tests__/docx-export-stage4.test.ts` (3 tests):** Standard editable DOCX export, round-trip fidelity, and multi-page performance benchmarks.
- **`src/__tests__/security-reliability.test.ts` (6 tests):** Security headers (`X-Frame-Options`, `CSP`, `HSTS` in prod), WebSocket `Origin` CSWSH rejection, password-change session invalidation, rate limiting (`429 RATE_LIMITED`), path-traversal rejection, and malformed payload handling.

### `@synapse/web` (`apps/web`)
- **`src/__tests__/ui.test.tsx` (11 tests):** `Button`, `Input` (`aria-invalid` / `role="alert"`), `SyncStatusPill` (`role="status"` / `aria-live="polite"`), `AppShell` mobile drawer `Escape` handling, masked invite codes, and secondary menu deletion confirmations.
- **`src/__tests__/offline.test.tsx` (4 tests):** IndexedDB offline metadata cache, `lastAckedStateVector` tracking, and offline conflict copy export.
- **`src/__tests__/versions.test.tsx` (3 tests):** `VersionHistoryDrawer` and `VersionPreviewBanner` rendering, checkpoint creation, and RBAC read-only state.
- **`src/__tests__/files.test.tsx` (4 tests):** `FileManagementView` offline cached vs online-only placeholder states and PPTX attachment-only UI.
- **`src/__tests__/pagination.test.tsx` (4 tests):** Deterministic A4/Letter pagination geometry, block measurement, and page-break splitting.

---

## 3. End-to-End Browser Coverage (`Playwright`)

| Spec File | Capabilities Verified |
|---|---|
| `e2e/foundation.spec.ts` | Registration, workspace creation, expiring invite generation, second-user invite acceptance, Viewer RBAC enforcement, sign out |
| `e2e/documents.spec.ts` | Multi-page creation, Tiptap rich-text formatting, soft-delete tombstone recovery, 2-user real-time collaboration, Viewer read-only enforcement |
| `e2e/pagination-editor.spec.ts` | A4/Letter Page Setup, flowing pagination, lists, headings, breaks, tables, images, undo, read-only preview, and 2-client `CollaborationCaret` across page boundaries |
| `e2e/docx-import-stage3.spec.ts` | Multi-section OOXML DOCX import with flowing pagination, breaks, editable tables, and authenticated PNG assets |
| `e2e/docx-roundtrip-stage4.spec.ts` | DOCX import → edit → export → re-import round-trip and offline image + edit availability |
| `e2e/offline.spec.ts` | Offline editing in IndexedDB, honest offline status indicator, reconnect sync, true offline browser refresh via Workbox Service Worker (`vite preview`) |
| `e2e/phase6-sync-conflicts.spec.ts` | Offline edit-vs-delete conflict detection and 3-option Owner resolution modal (`DEC-001`, `DEC-002`) |
| `e2e/whiteboard.spec.ts` | Konva drawing tools (Rect, Ellipse, Line/Arrow, Text, Swatch), zoom controls, undo/redo, 2-user real-time sync, Viewer lock |
| `e2e/versions.spec.ts` | Document & Whiteboard version checkpoints, read-only snapshot preview, forward restoration with live sync, mobile slide-over drawer (`< 900px`) |
| `e2e/files.spec.ts` | Upload, magic-byte rejection, DOCX/MD import & export, PDF.js canvas + overlay annotations + JSON export, PPTX attachment, RBAC, offline cache/placeholder |
| `e2e/qa-responsive-a11y.spec.ts` | 60/30/10 palette (`#F3F3E7` / `#111111`), `prefers-reduced-motion: reduce`, `aria-live="polite"`, `Escape` modal/drawer dismissal, zero horizontal overflow at `375x812` across Dashboard, Documents, Whiteboard, Files, and PDF Viewer |

---

## 4. Manual Verification Matrix (User / Release Sign-off)

While automated tests cover single-machine multi-context collaboration and simulated offline (`page.context().setOffline(true)`), the following real-world scenarios are recommended for final human sign-off:
- Two separate physical devices on different networks (home Wi-Fi vs mobile hotspot).
- Physical laptop sleep/wake and hard browser restart during active editing.
- Extended 30+ minute writing/whiteboard session for subjective visual comfort and 60 FPS feel.
