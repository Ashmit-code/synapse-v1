# SYNAPSE V1 — Security Architecture & Review (`SECURITY.md`)

**Status:** Phase 10 Verified  
**Scope:** SYNAPSE V1 Backend (`@synapse/server`), Collaboration Layer (`Hocuspocus` + `Yjs`), Frontend (`@synapse/web`), and Storage (`PostgreSQL` + `LocalDiskFileStorage`)

---

## 1. Security Architecture Overview

SYNAPSE V1 uses a unified stateful Node.js `http.Server` (`apps/server/src/server.ts`) that serves:
- REST API endpoints under `/api/*` via Express 5 (`apps/server/src/app.ts`)
- Real-time CRDT collaboration WebSockets under `/collaboration` via Hocuspocus 4 (`apps/server/src/collaboration/hocuspocus.ts`)

All security controls are enforced server-side. Client-side UI guards (such as disabling buttons for `Viewer` roles) are strictly UX conveniences and never relied upon for access control.

---

## 2. Authentication & Session Management (`DEC-008`)

- **Password Hashing:** `bcryptjs` with cost factor `12` (`apps/server/src/services/auth.ts`). Passwords require a minimum of 8 characters and maximum of 128 characters.
- **Session Tokens:** 256-bit cryptographically random tokens (`crypto.randomBytes(32)`). Only the SHA-256 hash (`tokenHash`) is persisted in the PostgreSQL `sessions` table (`apps/server/src/db/schema.ts`); raw tokens are never stored in the database.
- **Session Cookies:** Stored in `synapse_session` with:
  - `HttpOnly: true` (inaccessible to `document.cookie` / XSS)
  - `SameSite: 'lax'`
  - `Secure: true` in `NODE_ENV=production`
  - 7-day expiration (`SESSION_TTL_MS`)
- **Password Change Session Invalidation:** `POST /api/auth/password` executes inside a database transaction that updates the password hash and deletes all other active sessions for that user (`sessions.id != currentSessionId`).
- **Ephemeral vs. Production Secrets:** In `NODE_ENV=production`, `loadConfig()` (`apps/server/src/config/env.ts`) refuses to start without `SESSION_SECRET` (minimum 32 characters) and `DATABASE_URL`. In development/test, an ephemeral random 256-bit secret is generated if `SESSION_SECRET` is omitted — no hardcoded fallback secret exists.

---

## 3. CSRF & CORS Protection

- **CSRF Protection:** Every session is issued a 256-bit `csrfToken`. All mutating REST endpoints (`POST`, `PUT`, `PATCH`, `DELETE`) for authenticated routes enforce `requireCsrf` (`apps/server/src/middleware/auth.ts`), which validates the `x-csrf-token` request header against the session's `csrfToken` using `crypto.timingSafeEqual` (`timingSafeEqualStrings`).
- **CORS Policy:** Configured in `apps/server/src/app.ts` with `credentials: true` and an explicit origin allowlist parsed from `CLIENT_ORIGIN`.

---

## 4. Authorization & RBAC (`DEC-008`)

All workspace-scoped resources (documents, whiteboards, versions, files, PDF annotations, members, and invites) enforce `requireAuth` and `requireWorkspaceRole(allowedRoles)` server-side against the `workspace_members` table:

| Capability | `Owner` | `Editor` | `Viewer` |
|---|---|---|---|
| View workspace, docs, whiteboards, files, versions | Yes | Yes | Yes |
| Download / export docs, files, PDF annotations | Yes | Yes | Yes |
| Create / edit docs & whiteboards, upload/delete files, manage PDF annotations | Yes | Yes | No |
| Create / restore version snapshots | Yes | Yes | No |
| Resolve soft-delete conflicts / permanently delete workspace | Yes | No | No |
| Manage workspace settings, members, & invites | Yes | No | No |

---

## 5. WebSocket Collaboration Security

1. **Origin Validation (CSWSH Protection):** On `httpServer.on('upgrade')` for `/collaboration` (`apps/server/src/server.ts`), if an `Origin` header is present, it must match `CLIENT_ORIGIN` or the request `Host`; otherwise the upgrade is rejected with `403 Forbidden`.
2. **Session Authentication:** `authenticateWebSocketUpgrade()` validates the `synapse_session` cookie against PostgreSQL before passing the socket to Hocuspocus; unauthenticated upgrades are rejected with `401 Unauthorized`.
3. **Room & Role Authorization (`onAuthenticate`):** `apps/server/src/collaboration/hocuspocus.ts` parses `doc:<uuid>` / `wb:<uuid>` room names, verifies workspace membership in PostgreSQL, sets `connectionConfig.readOnly = true` for `Viewer` roles, and `onChange` skips persistence if the connection role lacks `canEdit`.

---

## 6. HTTP Security Headers & Transport

`createSecurityHeadersMiddleware` (`apps/server/src/middleware/securityHeaders.ts`) sets on all API responses:
- `X-Powered-By` disabled (`app.disable('x-powered-by')`)
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `X-DNS-Prefetch-Control: off`
- `X-Download-Options: noopen`
- `Cross-Origin-Opener-Policy: same-origin`
- `Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()`
- `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`
- `Strict-Transport-Security: max-age=31536000; includeSubDomains` (enabled when `NODE_ENV=production`)
- `app.set('trust proxy', 1)` in production for reverse-proxy deployments terminating TLS (`https://` and `wss://`).

---

## 7. Rate Limiting & Input Validation

- **Rate Limiting (`apps/server/src/middleware/rateLimit.ts`):**
  - Auth endpoints (`/api/auth/register`, `/api/auth/login`, `/api/auth/password`): 30 requests / 15 min per IP in `production` (120 in `development`/`test`).
  - Invite endpoints (`/api/workspaces/:workspaceId/invites`, `/api/invites/:code`, `/api/invites/:code/accept`): 30 requests / 15 min per user/IP in `production` (120 in `development`/`test`).
  - File upload & import endpoints (`POST /api/workspaces/:workspaceId/files`, `POST /api/workspaces/:workspaceId/files/import-document`): 40 requests / 15 min per user/IP in `production` (120 in `development`/`test`).
  - Exceeding limits returns `429 RATE_LIMITED` with `Retry-After` and `X-RateLimit-*` headers.
- **Input Validation:** All request bodies are validated via strict `zod` schemas; path UUIDs are validated against `UUID_RE`; JSON body size is capped at `1mb`.
- **SQL Injection Prevention:** All database queries use `drizzle-orm` parameterized queries.

---

## 8. File Upload & Path Traversal Protections (`DEC-009`)

- **Size Limit:** Enforced at both Multer (`LIMIT_FILE_SIZE`, default 25 MB via `MAX_FILE_UPLOAD_BYTES`) and `validateUploadedFile()`.
- **Allowlist & Magic-Byte Validation (`apps/server/src/services/fileValidation.ts`):**
  - Extensions restricted to `.pdf`, `.docx`, `.pptx`, `.md`, `.markdown`, `.txt`.
  - MIME types validated against `ALLOWED_MIME_BY_FORMAT`.
  - Magic-byte signatures verified (`%PDF-` for PDF; ZIP `PK\x03\x04` + `word/` or `ppt/` for DOCX/PPTX; strict UTF-8 without null/disallowed control bytes for Markdown/TXT).
- **Filename & Path Traversal Safety:**
  - `sanitizeFilename()` strips directory components, control characters, and reserved characters.
  - `LocalDiskFileStorage.resolveSafePath()` (`apps/server/src/services/fileStorage.ts`) rejects null bytes, `..`, absolute paths, and verifies `path.relative(baseDir, resolved)` cannot escape `baseDir`.
  - Downloads set `X-Content-Type-Options: nosniff` and safe `Content-Disposition` headers.

---

## 9. Secret Management & Log Redaction

- `.env` is excluded from Git via `.gitignore`; `.env.example` contains placeholder values only.
- `apps/server/src/lib/logger.ts` applies `redactLogValue()` and `redactSensitiveString()` to all log messages and contexts, redacting sensitive keys (`password`, `secret`, `token`, `cookie`, `authorization`, `csrf`, `sessionId`, `databaseUrl`), PostgreSQL connection string passwords, and `Bearer`/`Basic` tokens.

---

## 10. Known Security Limitations (V1)

1. **Single-Node In-Memory Rate Limiter:** Rate-limit buckets are stored in process memory and reset on server restart; multi-instance deployments would require a shared store (e.g., Redis) in a future version.
2. **WebSocket Role Revocation Timing:** If an Owner revokes or downgrades a connected user's role while their WebSocket is already open, Hocuspocus enforces the role cached at `onAuthenticate` until the connection reconnects. (Offline edits rejected on reconnect are preserved client-side as exportable conflict copies per `DEC-008`.)
3. **S3 Storage Adapter Stub:** `S3CompatibleFileStorage` is an explicit interface stub in V1 (`501 S3_NOT_CONFIGURED`) until an S3 SDK/signer is configured for cloud object storage.
4. **No Email Verification / MFA in V1:** Account registration does not send verification emails (by design to avoid mandatory external SMTP costs; workspaces use expiring shareable invite codes).
