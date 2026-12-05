import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import type {
  AuthSessionResponse,
  WhiteboardDetailResponse,
  WhiteboardSummary,
  WorkspaceInviteInfo,
  WorkspaceSummary,
} from '@synapse/shared';
import {
  getWhiteboardTitleFromCrdt,
  listShapesSnapshot,
  parseServerPersistedAck,
  softDeleteShape,
  upsertShape,
} from '@synapse/shared';
import {
  compactWhiteboardUpdates,
  createHocuspocusCollaboration,
  persistWhiteboardYjsUpdate,
  type HocuspocusCollaboration,
} from '../collaboration/hocuspocus.js';
import { env } from '../config/env.js';
import { closeDatabase, getDb } from '../db/index.js';
import { users, whiteboards, whiteboardYjsUpdates, workspaces } from '../db/schema.js';
import { createUnifiedServer } from '../server.js';

const hasDatabase = Boolean(env.databaseUrl);

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

function waitForProviderSync(provider: HocuspocusProvider, timeoutMs = 4000): Promise<void> {
  if (provider.synced) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      provider.off('synced', onSynced);
      reject(new Error('Timed out waiting for HocuspocusProvider synced'));
    }, timeoutMs);
    const onSynced = ({ state }: { state: boolean }) => {
      if (!state) return;
      clearTimeout(timer);
      provider.off('synced', onSynced);
      resolve();
    };
    provider.on('synced', onSynced);
  });
}

describe.skipIf(!hasDatabase)(
  'Phase 7: Whiteboards REST API, RBAC & Hocuspocus Collaboration',
  () => {
    let baseUrl = '';
    let wsBaseUrl = '';
    let server: http.Server;
    let collaboration: HocuspocusCollaboration | null = null;

    const runId = crypto.randomBytes(4).toString('hex');
    const ownerEmail = `wb-owner-${runId}@synapse.test`;
    const editorEmail = `wb-editor-${runId}@synapse.test`;
    const viewerEmail = `wb-viewer-${runId}@synapse.test`;
    const password = 'CorrectHorseBattery99!';

    let ownerCookie = '';
    let ownerCsrf = '';
    let editorCookie = '';
    let editorCsrf = '';
    let viewerCookie = '';
    let viewerCsrf = '';
    let workspaceId = '';
    let whiteboardId = '';

    beforeAll(async () => {
      const db = getDb()!;
      collaboration = createHocuspocusCollaboration(db, { compactionThreshold: 3 });
      const unified = createUnifiedServer({ collaborationReady: true });
      unified.setCollaborationUpgradeHandler(collaboration.upgradeHandler);
      server = unified.httpServer;

      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address() as AddressInfo;
          baseUrl = `http://127.0.0.1:${addr.port}`;
          wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
          resolve();
        });
      });

      const registerUser = async (email: string, displayName: string) => {
        const res = await fetch(`${baseUrl}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, displayName, password }),
        });
        expect(res.status).toBe(201);
        const body = (await res.json()) as AuthSessionResponse;
        return {
          cookie: extractCookie(res.headers.get('set-cookie')),
          csrf: body.csrfToken,
        };
      };

      const ownerAuth = await registerUser(ownerEmail, 'WB Owner');
      ownerCookie = ownerAuth.cookie;
      ownerCsrf = ownerAuth.csrf;

      const editorAuth = await registerUser(editorEmail, 'WB Editor');
      editorCookie = editorAuth.cookie;
      editorCsrf = editorAuth.csrf;

      const viewerAuth = await registerUser(viewerEmail, 'WB Viewer');
      viewerCookie = viewerAuth.cookie;
      viewerCsrf = viewerAuth.csrf;

      const wsRes = await fetch(`${baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          'X-CSRF-Token': ownerCsrf,
        },
        body: JSON.stringify({ name: `WB WS ${runId}`, description: 'Phase 7 test' }),
      });
      expect(wsRes.status).toBe(201);
      const wsBody = (await wsRes.json()) as { workspace: WorkspaceSummary };
      workspaceId = wsBody.workspace.id;

      const inviteAndAccept = async (role: 'editor' | 'viewer', cookie: string, csrf: string) => {
        const invRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/invites`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: ownerCookie,
            'X-CSRF-Token': ownerCsrf,
          },
          body: JSON.stringify({ role, expiresInHours: 24 }),
        });
        expect(invRes.status).toBe(201);
        const invBody = (await invRes.json()) as { invite: WorkspaceInviteInfo };

        const accRes = await fetch(`${baseUrl}/api/invites/${invBody.invite.code}/accept`, {
          method: 'POST',
          headers: {
            Cookie: cookie,
            'X-CSRF-Token': csrf,
          },
        });
        expect(accRes.status).toBe(200);
      };

      await inviteAndAccept('editor', editorCookie, editorCsrf);
      await inviteAndAccept('viewer', viewerCookie, viewerCsrf);
    });

    afterAll(async () => {
      await collaboration?.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));

      const db = getDb();
      if (db) {
        if (workspaceId) {
          await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
        }
        await db.delete(users).where(inArray(users.email, [ownerEmail, editorEmail, viewerEmail]));
      }
      await closeDatabase();
    });

    it('enforces RBAC on whiteboard REST CRUD endpoints', async () => {
      // Viewer cannot create
      const viewerCreate = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/whiteboards`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: viewerCookie,
          'X-CSRF-Token': viewerCsrf,
        },
        body: JSON.stringify({ title: 'Denied Board' }),
      });
      expect(viewerCreate.status).toBe(403);

      // Editor can create
      const editorCreate = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/whiteboards`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: editorCookie,
          'X-CSRF-Token': editorCsrf,
        },
        body: JSON.stringify({ title: 'System Diagram' }),
      });
      expect(editorCreate.status).toBe(201);
      const createdBody = (await editorCreate.json()) as { whiteboard: WhiteboardSummary };
      whiteboardId = createdBody.whiteboard.id;
      expect(createdBody.whiteboard.title).toBe('System Diagram');
      expect(createdBody.whiteboard.objectCount).toBe(0);

      // Viewer can list and read detail
      const viewerList = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/whiteboards`, {
        headers: { Cookie: viewerCookie },
      });
      expect(viewerList.status).toBe(200);
      const listBody = (await viewerList.json()) as { whiteboards: WhiteboardSummary[] };
      expect(listBody.whiteboards.some((w) => w.id === whiteboardId)).toBe(true);

      const viewerDetail = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/whiteboards/${whiteboardId}`,
        { headers: { Cookie: viewerCookie } },
      );
      expect(viewerDetail.status).toBe(200);
      const detailBody = (await viewerDetail.json()) as WhiteboardDetailResponse;
      expect(detailBody.role).toBe('viewer');

      // Viewer cannot PATCH
      const viewerPatch = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/whiteboards/${whiteboardId}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Cookie: viewerCookie,
            'X-CSRF-Token': viewerCsrf,
          },
          body: JSON.stringify({ title: 'Hacked' }),
        },
      );
      expect(viewerPatch.status).toBe(403);

      // Editor cannot DELETE (Owner only)
      const editorDelete = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/whiteboards/${whiteboardId}`,
        {
          method: 'DELETE',
          headers: {
            Cookie: editorCookie,
            'X-CSRF-Token': editorCsrf,
          },
        },
      );
      expect(editorDelete.status).toBe(403);
    });

    it('synchronizes shapes over Hocuspocus wb:<id>, emits server_persisted acks, and blocks Viewer writes', async () => {
      const docOwner = new Y.Doc();
      const docViewer = new Y.Doc();

      const acks: number[] = [];

      const WebSocketWithOwnerCookie = class extends WebSocket {
        constructor(address: string, protocols?: string | string[]) {
          super(address, protocols, { headers: { Cookie: ownerCookie } });
        }
      } as unknown as typeof WebSocket;

      const WebSocketWithViewerCookie = class extends WebSocket {
        constructor(address: string, protocols?: string | string[]) {
          super(address, protocols, { headers: { Cookie: viewerCookie } });
        }
      } as unknown as typeof WebSocket;

      const ownerProvider = new HocuspocusProvider({
        url: `${wsBaseUrl}/collaboration`,
        name: `wb:${whiteboardId}`,
        document: docOwner,
        WebSocketPolyfill: WebSocketWithOwnerCookie,
        onStateless: ({ payload }) => {
          const ack = parseServerPersistedAck(payload);
          if (ack && ack.documentId === whiteboardId) {
            acks.push(ack.sequenceId);
          }
        },
      } as ConstructorParameters<typeof HocuspocusProvider>[0] & {
        WebSocketPolyfill: typeof WebSocket;
      });

      const viewerProvider = new HocuspocusProvider({
        url: `${wsBaseUrl}/collaboration`,
        name: `wb:${whiteboardId}`,
        document: docViewer,
        WebSocketPolyfill: WebSocketWithViewerCookie,
      } as ConstructorParameters<typeof HocuspocusProvider>[0] & {
        WebSocketPolyfill: typeof WebSocket;
      });

      try {
        await Promise.all([
          waitForProviderSync(ownerProvider),
          waitForProviderSync(viewerProvider),
        ]);
        expect(getWhiteboardTitleFromCrdt(docOwner)).toBe('System Diagram');

        // Owner draws a rectangle
        const rectId = upsertShape(docOwner, {
          type: 'rect',
          x: 50,
          y: 80,
          width: 140,
          height: 90,
          fill: '#F6E6EE',
          stroke: '#890149',
        });

        // Wait for replication to Viewer and server_persisted ack
        await new Promise<void>((resolve, reject) => {
          const start = Date.now();
          const check = () => {
            const viewerShapes = listShapesSnapshot(docViewer);
            if (viewerShapes.some((s) => s.id === rectId) && acks.length > 0) {
              resolve();
              return;
            }
            if (Date.now() - start > 4000) {
              reject(
                new Error('Timed out waiting for whiteboard shape sync + server_persisted ack'),
              );
              return;
            }
            setTimeout(check, 40);
          };
          check();
        });

        expect(acks[0]).toBeGreaterThan(0);

        // Viewer attempts a write — Hocuspocus readOnly must NOT persist or broadcast it
        const rogueId = upsertShape(docViewer, {
          type: 'ellipse',
          x: 200,
          y: 200,
          width: 60,
          height: 60,
        });

        await new Promise((r) => setTimeout(r, 300));
        expect(listShapesSnapshot(docOwner).some((s) => s.id === rogueId)).toBe(false);
      } finally {
        ownerProvider.destroy();
        viewerProvider.destroy();
        docOwner.destroy();
        docViewer.destroy();
      }
    });

    it('persists durable whiteboard_yjs_updates and compacts into whiteboards.yjs_snapshot', async () => {
      const db = getDb()!;
      const ydoc = new Y.Doc();
      const s1 = upsertShape(ydoc, { type: 'rect', x: 10, y: 10, width: 40, height: 40 });
      const u1 = Y.encodeStateAsUpdate(ydoc);
      await persistWhiteboardYjsUpdate(db, whiteboardId, u1);

      const s2 = upsertShape(ydoc, { type: 'ellipse', x: 70, y: 70, width: 40, height: 40 });
      const u2 = Y.encodeStateAsUpdate(ydoc);
      await persistWhiteboardYjsUpdate(db, whiteboardId, u2);

      softDeleteShape(ydoc, s1);
      const u3 = Y.encodeStateAsUpdate(ydoc);
      await persistWhiteboardYjsUpdate(db, whiteboardId, u3);

      const compacted = await compactWhiteboardUpdates(db, whiteboardId, ydoc, { minUpdates: 2 });
      expect(compacted.compacted).toBe(true);

      const remainingLogs = await db
        .select({ id: whiteboardYjsUpdates.id })
        .from(whiteboardYjsUpdates)
        .where(eq(whiteboardYjsUpdates.whiteboardId, whiteboardId));
      expect(remainingLogs).toHaveLength(0);

      const [wbRow] = await db
        .select({
          yjsSnapshot: whiteboards.yjsSnapshot,
          objectCount: whiteboards.objectCount,
        })
        .from(whiteboards)
        .where(eq(whiteboards.id, whiteboardId))
        .limit(1);
      expect(wbRow?.yjsSnapshot).toBeTruthy();

      const restored = new Y.Doc();
      Y.applyUpdate(restored, new Uint8Array(wbRow!.yjsSnapshot!));
      const active = listShapesSnapshot(restored);
      expect(active.some((s) => s.id === s2)).toBe(true);
      expect(active.some((s) => s.id === s1)).toBe(false);
      ydoc.destroy();
      restored.destroy();
    });
  },
);
