# SYNAPSE V1 — API & Collaboration Protocol (`API.md`)

**Base URL:** `/api` (REST) and `/collaboration` (WebSocket)  
**Authentication:** `HttpOnly`, `SameSite=lax` session cookie (`synapse_session`)  
**CSRF Protection:** Mutating authenticated REST requests (`POST`, `PUT`, `PATCH`, `DELETE`) require the `x-csrf-token` header matching the active session's `csrfToken`.

---

## 1. Health & Info (`apps/server/src/routes/health.ts`)

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/health` | Public | Returns `{ status: 'ok' \| 'degraded', db: { ok, latencyMs }, collaborationReady }` |
| `GET` | `/api/info` | Public | Returns service name, environment, and capabilities metadata |

---

## 2. Authentication & Profile (`apps/server/src/routes/auth.ts`)

| Method | Path | Auth / CSRF | Rate Limit | Description |
|---|---|---|---|---|
| `POST` | `/api/auth/register` | Public | Auth | Create user account (`email`, `displayName`, `password`), sets `synapse_session` cookie, returns user + `csrfToken` |
| `POST` | `/api/auth/login` | Public | Auth | Authenticate credentials, sets `synapse_session` cookie, returns user + `csrfToken` |
| `POST` | `/api/auth/logout` | Auth + CSRF | — | Deletes current session and clears `synapse_session` cookie |
| `GET` | `/api/auth/me` | Auth | — | Returns current authenticated user and `csrfToken` |
| `PATCH` | `/api/auth/profile` | Auth + CSRF | — | Updates `displayName` |
| `POST` | `/api/auth/password` | Auth + CSRF | Auth | Updates password (verifies `currentPassword`) and invalidates all other active sessions |

---

## 3. Workspaces, Members & Invites (`apps/server/src/routes/workspaces.ts`)

| Method | Path | Role | CSRF | Description |
|---|---|---|---|---|
| `GET` | `/api/workspaces` | Member | — | List workspaces for the authenticated user |
| `POST` | `/api/workspaces` | Authenticated | Yes | Create workspace (creator becomes `owner`) |
| `GET` | `/api/workspaces/:workspaceId` | `owner`, `editor`, `viewer` | — | Get workspace details, members, and active invites (invites visible to `owner`) |
| `PATCH` | `/api/workspaces/:workspaceId` | `owner` | Yes | Update workspace `name` / `description` |
| `DELETE` | `/api/workspaces/:workspaceId` | `owner` | Yes | Permanently delete workspace and cascaded resources |
| `PATCH` | `/api/workspaces/:workspaceId/members/:memberId` | `owner` | Yes | Update member role (`owner`, `editor`, `viewer`) |
| `DELETE` | `/api/workspaces/:workspaceId/members/:memberId` | `owner` | Yes | Remove member from workspace |
| `POST` | `/api/workspaces/:workspaceId/invites` | `owner` | Yes | Create expiring shareable invite code (`role`, `expiresInHours`, `maxUses`) |
| `DELETE` | `/api/workspaces/:workspaceId/invites/:inviteId` | `owner` | Yes | Revoke an active invite |
| `GET` | `/api/invites/:code` | Authenticated | — | Preview invite workspace & role (rate-limited) |
| `POST` | `/api/invites/:code/accept` | Authenticated | Yes | Accept invite and join workspace (rate-limited) |

---

## 4. Documents (`apps/server/src/routes/documents.ts`)

| Method | Path | Role | CSRF | Description |
|---|---|---|---|---|
| `GET` | `/api/workspaces/:workspaceId/documents` | `owner`, `editor`, `viewer` | — | List workspace documents |
| `POST` | `/api/workspaces/:workspaceId/documents` | `owner`, `editor` | Yes | Create a new multi-page document |
| `GET` | `/api/workspaces/:workspaceId/documents/:documentId` | `owner`, `editor`, `viewer` | — | Get document metadata |
| `PATCH` | `/api/workspaces/:workspaceId/documents/:documentId` | `owner`, `editor` | Yes | Update document `title` |
| `DELETE` | `/api/workspaces/:workspaceId/documents/:documentId` | `owner` | Yes | Permanently delete document |
| `GET` | `/api/workspaces/:workspaceId/documents/:documentId/export` | `owner`, `editor`, `viewer` | — | Export document as `?format=docx\|md\|txt` (with optional `?pageId=`) |

---

## 5. Whiteboards (`apps/server/src/routes/whiteboards.ts`)

| Method | Path | Role | CSRF | Description |
|---|---|---|---|---|
| `GET` | `/api/workspaces/:workspaceId/whiteboards` | `owner`, `editor`, `viewer` | — | List workspace whiteboards |
| `POST` | `/api/workspaces/:workspaceId/whiteboards` | `owner`, `editor` | Yes | Create a new whiteboard |
| `GET` | `/api/workspaces/:workspaceId/whiteboards/:whiteboardId` | `owner`, `editor`, `viewer` | — | Get whiteboard metadata |
| `PATCH` | `/api/workspaces/:workspaceId/whiteboards/:whiteboardId` | `owner`, `editor` | Yes | Update whiteboard `title` |
| `DELETE` | `/api/workspaces/:workspaceId/whiteboards/:whiteboardId` | `owner` | Yes | Permanently delete whiteboard |

---

## 6. Version History (`apps/server/src/routes/versions.ts`)

| Method | Path | Role | CSRF | Description |
|---|---|---|---|---|
| `GET` | `/api/workspaces/:workspaceId/documents/:documentId/versions` | `owner`, `editor`, `viewer` | — | List immutable document version checkpoints |
| `POST` | `/api/workspaces/:workspaceId/documents/:documentId/versions` | `owner`, `editor` | Yes | Create a manual document version checkpoint |
| `GET` | `/api/workspaces/:workspaceId/documents/:documentId/versions/:versionId` | `owner`, `editor`, `viewer` | — | Get document version snapshot payload for read-only preview |
| `POST` | `/api/workspaces/:workspaceId/documents/:documentId/versions/:versionId/restore` | `owner`, `editor` | Yes | Restore document to version (creates safety checkpoint + forward-applies to live CRDT room) |
| `GET` | `/api/workspaces/:workspaceId/whiteboards/:whiteboardId/versions` | `owner`, `editor`, `viewer` | — | List immutable whiteboard version checkpoints |
| `POST` | `/api/workspaces/:workspaceId/whiteboards/:whiteboardId/versions` | `owner`, `editor` | Yes | Create a manual whiteboard version checkpoint |
| `GET` | `/api/workspaces/:workspaceId/whiteboards/:whiteboardId/versions/:versionId` | `owner`, `editor`, `viewer` | — | Get whiteboard version snapshot payload for read-only preview |
| `POST` | `/api/workspaces/:workspaceId/whiteboards/:whiteboardId/versions/:versionId/restore` | `owner`, `editor` | Yes | Restore whiteboard to version (creates safety checkpoint + forward-applies to live CRDT room) |

---

## 7. Files & PDF Annotations (`apps/server/src/routes/files.ts`)

| Method | Path | Role | CSRF | Description |
|---|---|---|---|---|
| `GET` | `/api/workspaces/:workspaceId/files` | `owner`, `editor`, `viewer` | — | List workspace files |
| `POST` | `/api/workspaces/:workspaceId/files` | `owner`, `editor` | Yes | Upload file (`multipart/form-data`, rate-limited, MIME + magic-byte validated) |
| `POST` | `/api/workspaces/:workspaceId/files/import-document` | `owner`, `editor` | Yes | Import `.docx`, `.md`, or `.txt` into a new collaborative document (rate-limited) |
| `GET` | `/api/workspaces/:workspaceId/files/:fileId` | `owner`, `editor`, `viewer` | — | Get file metadata |
| `GET` | `/api/workspaces/:workspaceId/files/:fileId/download` | `owner`, `editor`, `viewer` | — | Download binary file payload |
| `DELETE` | `/api/workspaces/:workspaceId/files/:fileId` | `owner`, `editor` | Yes | Delete file and associated annotations |
| `GET` | `/api/workspaces/:workspaceId/files/:fileId/annotations` | `owner`, `editor`, `viewer` | — | List PDF overlay annotations (`highlight` / `note`) |
| `POST` | `/api/workspaces/:workspaceId/files/:fileId/annotations` | `owner`, `editor` | Yes | Create PDF overlay annotation |
| `PATCH` | `/api/workspaces/:workspaceId/files/:fileId/annotations/:annotationId` | `owner`, `editor` | Yes | Update PDF overlay annotation |
| `DELETE` | `/api/workspaces/:workspaceId/files/:fileId/annotations/:annotationId` | `owner`, `editor` | Yes | Delete PDF overlay annotation |
| `GET` | `/api/workspaces/:workspaceId/files/:fileId/annotations/export` | `owner`, `editor`, `viewer` | — | Export PDF annotations as JSON |

---

## 8. Real-Time Collaboration WebSocket (`/collaboration`)

- **Transport:** WebSocket upgrade handled on `/collaboration` (`apps/server/src/server.ts` -> `apps/server/src/collaboration/hocuspocus.ts`).
- **CSWSH & Auth:** Upgrade validates `Origin` against `CLIENT_ORIGIN` / `Host` (`403` on mismatch) and validates `synapse_session` cookie (`401` if unauthenticated).
- **Room Naming:**
  - `doc:<documentId>` — Multi-page Tiptap/Yjs document room.
  - `wb:<whiteboardId>` — Konva/Yjs whiteboard room.
- **Authorization:** `onAuthenticate` verifies workspace membership and sets `connectionConfig.readOnly = true` for `viewer` roles.
- **Durable Ack Protocol (`DEC-002`):** After persisting incoming Yjs updates in PostgreSQL (`yjs_updates` / `whiteboard_yjs_updates`), the server broadcasts a stateless JSON message `{ type: 'server_persisted', documentName, stateVector, persistedAt }` so clients can update `lastAckedStateVector` in IndexedDB.
