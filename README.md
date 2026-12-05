# SYNAPSE

**Offline-first, real-time collaborative workspace** for paginated multi-page documents, visual whiteboards, version history, and file management.

---

## Overview

SYNAPSE enables teams to collaborate across networks in real time via CRDTs (`Yjs` + `Hocuspocus`), continue editing seamlessly when offline (`IndexedDB` + `y-indexeddb` + Workbox PWA), and recover safely from concurrent edits, page deletions, and network interruptions.

### Core Capabilities

1. **Collaborative Paginated Document Editor:** Multi-page rich-text editing (`Tiptap v3` + `ProseMirror` + `Yjs`) with A4 pagination geometry, automatic overflow/page breaks, tables, embedded images, live collaborator carets, and recoverable soft-delete tombstones.
2. **Collaborative Whiteboard:** Interactive `Konva.js` canvas with Rectangle, Ellipse, Line, Arrow, Freehand, and Text tools, Stroke/Fill swatches, zoom/pan, undo/redo, and throttled Yjs Awareness cursors.
3. **Offline-First Engine:** Workbox Service Worker app-shell precaching, `y-indexeddb` local CRDT persistence, `lastAckedStateVector` tracking, and explicit sync status indicators.
4. **Workspace Management & RBAC:** Account registration/login (`bcryptjs`), `HttpOnly` / `SameSite=lax` session cookies, CSRF protection, profile & password management, workspace creation, masked expiring invite codes, and server-enforced RBAC (`Owner`, `Editor`, `Viewer`).
5. **Version History & Restoration:** Immutable `document_versions` and `whiteboard_versions` checkpoints in PostgreSQL (isolated from live `yjs_updates` compaction) with read-only preview and forward restoration.
6. **File Management & Interoperability:** Upload/download with MIME + magic-byte validation, DOCX import/export (`mammoth` / `docx`) with embedded image round-trip support, Markdown & TXT import/export, PDF.js viewing with non-destructive JSON overlay annotations, and PPTX attachment storage.
7. **Real-Time Collaboration & Conflict Recovery:** Unified Express 5 + Hocuspocus 4 `http.Server` (`/collaboration`) with WebSocket `onAuthenticate`, CSWSH `Origin` validation, post-commit `server_persisted` acknowledgements, 3-option Owner edit-vs-delete conflict resolution, and exportable local conflict copies on offline permission revocation.

### Explicitly Excluded from V1

- LaTeX Studio / compilation and BibTeX/Biber integration
- AI assistant / AI-generated content
- Native PowerPoint (`.pptx`) presentation editing (stored as downloadable attachments only)
- Dedicated mobile native app

---

## Visual Identity

SYNAPSE follows a **60 / 30 / 10** editorial palette:

- **60% Alabaster (`#F3F3E7`):** Primary workspace and reading surfaces
- **30% Cherry (`#890149`):** Brand identity, primary actions, active states
- **10% Black (`#111111`):** High-contrast typography, borders, structural hierarchy
- **Typography:** Self-hosted `Newsreader` (display/titles), `Plus Jakarta Sans` (UI/body), and `JetBrains Mono` (invite codes, state vectors, timestamps).

---

## Repository Structure

```text
SYNAPSE/
├── apps/
│   ├── server/          # Node.js + Express 5 + Hocuspocus 4 unified server + Drizzle ORM
│   └── web/             # React 19 + TypeScript + Vite 8 + Tailwind CSS v4 + Motion
├── packages/
│   └── shared/          # Shared RBAC matrix, CRDT document/whiteboard helpers, file constants, types
├── e2e/                 # Playwright Chromium end-to-end test suite (11 spec files, 18 tests)
├── scripts/             # Cross-platform backup.mjs and restore.mjs utilities
├── docs/                # Architecture, API, design system, security, testing, and decision docs
├── .env.example         # Environment variable template (no secrets)
├── CHANGELOG.md         # V1.0.0 release notes
└── LICENSE              # MIT License
```

---

## Local Development Setup

### Prerequisites

- **Node.js** `>= 24.0.0` and **npm** `>= 10.0.0`
- **PostgreSQL** (e.g., PostgreSQL 17–19 running locally)

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment variables

Copy `.env.example` to `.env` at the repository root:

```bash
cp .env.example .env
```

Or on Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

Update `.env` with your local PostgreSQL connection string (`DATABASE_URL`) and a random `SESSION_SECRET` (at least 32 characters):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### 3. Create the database and apply migrations

Create a PostgreSQL database named `synapse` (matching your `DATABASE_URL` in `.env`), then run:

```bash
npm run db:migrate
```

### 4. Start the development servers

```bash
npm run dev
```

- **Frontend (Vite 8):** `http://localhost:5173`
- **Backend (Express 5 + Hocuspocus 4):** `http://127.0.0.1:4000`
- **Health Check:** `http://127.0.0.1:4000/api/health`

---

## Environment Variables

All environment variables are validated at startup in [apps/server/src/config/env.ts](apps/server/src/config/env.ts):

| Variable | Default | Required in Prod | Description |
|---|---|---|---|
| `NODE_ENV` | `development` | Yes | `development`, `test`, or `production` |
| `PORT` | `4000` | No | Unified HTTP/WebSocket server port |
| `HOST` | `127.0.0.1` | No | Server bind address |
| `CLIENT_ORIGIN` | `http://localhost:5173,http://127.0.0.1:5173` | Yes | Comma-separated CORS & WebSocket `Origin` allowlist |
| `LOG_LEVEL` | `info` | No | `debug`, `info`, `warn`, or `error` |
| `DATABASE_URL` | — | Yes | PostgreSQL connection string |
| `SESSION_SECRET` | Ephemeral in dev | Yes | `>= 32`-character random secret for session signing |
| `FILE_STORAGE_BACKEND` | `local` | No | `local` or `s3` (S3 is a stub in V1) |
| `FILE_STORAGE_DIR` | `data/uploads` | No | Local directory for uploaded binary files |
| `MAX_FILE_UPLOAD_BYTES` | `26214400` (25 MB) | No | Max upload size in bytes (`1024`–`104857600`) |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | — | No | Optional S3-compatible object storage variables (V1 S3 adapter is a `501` stub) |
| `VITE_API_BASE_URL` | `/api` | No | Frontend API base URL |

---

## Scripts

| Script | Description |
|---|---|
| `npm run dev` | Run `@synapse/server` and `@synapse/web` concurrently |
| `npm run build` | Build `@synapse/shared`, `@synapse/server`, and `@synapse/web` (with Workbox SW) |
| `npm run typecheck` | Run TypeScript `tsc --noEmit` across all workspaces |
| `npm run lint` | Run ESLint across the repository |
| `npm run format` | Format code and docs with Prettier |
| `npm run format:check` | Verify Prettier formatting |
| `npm run test` | Run Vitest unit & integration test suite |
| `npm run test:e2e` | Run Playwright Chromium end-to-end tests |
| `npm run db:generate` | Generate Drizzle SQL migrations |
| `npm run db:migrate` | Apply Drizzle SQL migrations to PostgreSQL |
| `npm run backup` | Back up PostgreSQL + `FILE_STORAGE_DIR` with SHA-256 manifest |
| `npm run restore` | Verify and restore a backup (requires `--confirm`) |

---

## Testing & Verification

See [docs/TESTING.md](docs/TESTING.md) for full details:

- **Unit & Integration (`npm run test`):** Vitest suite across `@synapse/shared`, `@synapse/server`, and `@synapse/web` (17 test files, 95 tests).
- **End-to-End (`npm run test:e2e`):** Playwright Chromium suite covering auth, multi-user document & whiteboard collaboration, A4 pagination, DOCX import/export round-trip, offline Workbox PWA refresh, edit-vs-delete conflicts, version history, file management/PDF annotations, and mobile `375x812` responsive/a11y checks (11 spec files, 18 tests).

---

## Known V1 Limitations

1. **Quick Switcher (`Ctrl/Cmd + K`):** Deferred from V1; workspace/document navigation uses the persistent left rail and dashboard.
2. **DOCX / PDF Conversion Fidelity:** Complex layouts, embedded macros, and custom fonts may not round-trip identically (disclosed in the UI).
3. **Offline Binary Attachments:** Uploaded PDF/DOCX/PPTX files are online-only by default unless explicitly cached via the `Cache Offline` action.
4. **Single-Node Rate Limiter & S3 Stub:** In-memory rate limiting resets on restart; `S3CompatibleFileStorage` is an explicit interface stub (`501 S3_NOT_CONFIGURED`) in V1.

---

## Documentation Index

- [Architecture Overview](docs/ARCHITECTURE.md)
- [API & Collaboration Protocol](docs/API.md)
- [Security Architecture & Review](docs/SECURITY.md)
- [Backup, Recovery & Reliability](docs/BACKUP_AND_RECOVERY.md)
- [Testing Strategy & Suite Guide](docs/TESTING.md)

---

## Contributing & License

- Contributions should follow the repository's TypeScript, ESLint, and Prettier standards (`npm run format:check`, `npm run typecheck`, `npm run lint`, `npm run test`).
- Licensed under the [MIT License](LICENSE).
