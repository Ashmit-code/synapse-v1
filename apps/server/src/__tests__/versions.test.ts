import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import type {
  AuthSessionResponse,
  DocumentSummary,
  RestoreVersionResponse,
  VersionDetailResponse,
  VersionListResponse,
  VersionSummary,
  WhiteboardSummary,
  WorkspaceInviteInfo,
  WorkspaceSummary,
} from '@synapse/shared';
import {
  createPage,
  extractPagePlainText,
  getDocumentTitleFromCrdt,
  getPageFragment,
  getWhiteboardTitleFromCrdt,
  listPagesSnapshot,
  listShapesSnapshot,
  setDocumentTitleInCrdt,
  setWhiteboardTitleInCrdt,
  upsertShape,
} from '@synapse/shared';
import {
  compactDocumentUpdates,
  compactWhiteboardUpdates,
  createHocuspocusCollaboration,
  persistWhiteboardYjsUpdate,
  persistYjsUpdate,
  type HocuspocusCollaboration,
} from '../collaboration/hocuspocus.js';
import { env } from '../config/env.js';
import { closeDatabase, getDb } from '../db/index.js';
import { documentVersions, users, whiteboardVersions, workspaces } from '../db/schema.js';
import { createUnifiedServer } from '../server.js';

const hasDatabase = Boolean(env.databaseUrl);

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

async function connectRawYjsWs(
  wsBaseUrl: string,
  cookie: string,
  roomName: string,
): Promise<{
  ydoc: Y.Doc;
  close: () => void;
}> {
  const { HocuspocusProvider } = await import('@hocuspocus/provider');
  const ydoc = new Y.Doc();

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out connecting HocuspocusProvider to ${roomName}`));
    }, 8000);

    const provider = new HocuspocusProvider({
      url: `${wsBaseUrl}/collaboration`,
      name: roomName,
      document: ydoc,
      WebSocketPolyfill: class extends WebSocket {
        constructor(address: string | URL, protocols?: string | string[]) {
          super(address, protocols, {
            headers: { Cookie: cookie },
          });
        }
      } as unknown as typeof globalThis.WebSocket,
      onSynced() {
        clearTimeout(timer);
        resolve({
          ydoc,
          close: () => {
            provider.destroy();
            ydoc.destroy();
          },
        });
      },
      onAuthenticationFailed({ reason }: { reason: string }) {
        clearTimeout(timer);
        reject(new Error(`Auth failed: ${reason}`));
      },
    } as unknown as ConstructorParameters<typeof HocuspocusProvider>[0]);
  });
}

describe.skipIf(!hasDatabase)(
  'Phase 8: Version History & Restoration (Documents & Whiteboards)',
  () => {
    let baseUrl = '';
    let wsBaseUrl = '';
    let server: http.Server;
    let collaboration: HocuspocusCollaboration | null = null;

    const runId = crypto.randomBytes(4).toString('hex');
    const ownerEmail = `ver-owner-${runId}@synapse.test`;
    const editorEmail = `ver-editor-${runId}@synapse.test`;
    const viewerEmail = `ver-viewer-${runId}@synapse.test`;
    const password = 'CorrectHorseBattery99!';

    let ownerCookie = '';
    let ownerCsrf = '';
    let editorCookie = '';
    let editorCsrf = '';
    let viewerCookie = '';
    let viewerCsrf = '';
    let workspaceId = '';

    beforeAll(async () => {
      const db = getDb()!;
      collaboration = createHocuspocusCollaboration(db, {
        compactionThreshold: 2,
        autoCheckpointIntervalMs: 0,
      });
      const unified = createUnifiedServer({ collaborationReady: true });
      unified.setCollaborationUpgradeHandler(collaboration.upgradeHandler);
      unified.setLiveDocAccessor(collaboration);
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
        const body = (await res.json()) as AuthSessionResponse;
        return {
          cookie: extractCookie(res.headers.get('set-cookie')),
          csrf: body.csrfToken,
        };
      };

      const ownerAuth = await registerUser(ownerEmail, 'Version Owner');
      ownerCookie = ownerAuth.cookie;
      ownerCsrf = ownerAuth.csrf;

      const editorAuth = await registerUser(editorEmail, 'Version Editor');
      editorCookie = editorAuth.cookie;
      editorCsrf = editorAuth.csrf;

      const viewerAuth = await registerUser(viewerEmail, 'Version Viewer');
      viewerCookie = viewerAuth.cookie;
      viewerCsrf = viewerAuth.csrf;

      const wsRes = await fetch(`${baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          'X-CSRF-Token': ownerCsrf,
        },
        body: JSON.stringify({ name: `Version Lab ${runId}`, description: 'Phase 8 tests' }),
      });
      const wsData = (await wsRes.json()) as { workspace: WorkspaceSummary };
      workspaceId = wsData.workspace.id;

      const inviteAndJoin = async (role: 'editor' | 'viewer', cookie: string, csrf: string) => {
        const invRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/invites`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: ownerCookie,
            'X-CSRF-Token': ownerCsrf,
          },
          body: JSON.stringify({ role, expiresIn: '24h' }),
        });
        const invData = (await invRes.json()) as { invite: WorkspaceInviteInfo };
        await fetch(`${baseUrl}/api/invites/${invData.invite.code}/accept`, {
          method: 'POST',
          headers: { Cookie: cookie, 'X-CSRF-Token': csrf },
        });
      };

      await inviteAndJoin('editor', editorCookie, editorCsrf);
      await inviteAndJoin('viewer', viewerCookie, viewerCsrf);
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

    it('manages document version checkpoints, enforces RBAC, isolates from compaction, and restores live rooms', async () => {
      // 1. Create document -> auto creates v1
      const createRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/documents`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          'X-CSRF-Token': ownerCsrf,
        },
        body: JSON.stringify({ title: 'Architecture Spec', initialPageTitle: 'Overview' }),
      });
      expect(createRes.status).toBe(201);
      const { document } = (await createRes.json()) as { document: DocumentSummary };

      const listV1Res = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/documents/${document.id}/versions`,
        { headers: { Cookie: viewerCookie } },
      );
      expect(listV1Res.status).toBe(200);
      const listV1 = (await listV1Res.json()) as VersionListResponse;
      expect(listV1.versions).toHaveLength(1);
      expect(listV1.versions[0]).toMatchObject({
        versionNumber: 1,
        checkpointType: 'auto',
        label: 'Initial version',
        title: 'Architecture Spec',
      });

      // 2. Connect live Hocuspocus client as Owner and edit content
      const client = await connectRawYjsWs(wsBaseUrl, ownerCookie, `doc:${document.id}`);
      try {
        const pages = listPagesSnapshot(client.ydoc);
        const p1Id = pages[0]!.id;
        const frag1 = getPageFragment(client.ydoc, p1Id);
        client.ydoc.transact(() => {
          const para = new Y.XmlElement('paragraph');
          para.insert(0, [new Y.XmlText('V2 milestone content')]);
          frag1.insert(0, [para]);
        }, 'local');
        setDocumentTitleInCrdt(client.ydoc, 'Architecture Spec v2');

        // Wait briefly for Hocuspocus onChange to apply to server Y.Doc
        await new Promise((r) => setTimeout(r, 250));

        // 3. Viewer cannot create a manual checkpoint (DEC-008)
        const viewerCreateRes = await fetch(
          `${baseUrl}/api/workspaces/${workspaceId}/documents/${document.id}/versions`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Cookie: viewerCookie,
              'X-CSRF-Token': viewerCsrf,
            },
            body: JSON.stringify({ label: 'Should fail' }),
          },
        );
        expect(viewerCreateRes.status).toBe(403);

        // 4. Editor CAN create manual checkpoint v2
        const editorCreateRes = await fetch(
          `${baseUrl}/api/workspaces/${workspaceId}/documents/${document.id}/versions`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Cookie: editorCookie,
              'X-CSRF-Token': editorCsrf,
            },
            body: JSON.stringify({ label: 'Milestone 2' }),
          },
        );
        expect(editorCreateRes.status).toBe(201);
        const { version: v2 } = (await editorCreateRes.json()) as { version: VersionSummary };
        expect(v2.versionNumber).toBe(2);
        expect(v2.checkpointType).toBe('manual');
        expect(v2.label).toBe('Milestone 2');
        expect(v2.title).toBe('Architecture Spec v2');

        // 5. Make un-checkpointed v3 edits + add a second page
        const p2Id = createPage(client.ydoc, 'Appendix');
        const frag2 = getPageFragment(client.ydoc, p2Id);
        client.ydoc.transact(() => {
          const para = new Y.XmlElement('paragraph');
          para.insert(0, [new Y.XmlText('Uncheckpointed draft')]);
          frag2.insert(0, [para]);
        }, 'local');
        setDocumentTitleInCrdt(client.ydoc, 'Architecture Spec v3');

        await new Promise((r) => setTimeout(r, 250));

        // 6. Verify compaction isolation (DEC-006): compactDocumentUpdates does not delete document_versions
        const db = getDb()!;
        await persistYjsUpdate(db, document.id, Y.encodeStateAsUpdate(client.ydoc));
        await persistYjsUpdate(
          db,
          document.id,
          Y.encodeStateAsUpdate(new Y.Doc()), // second update to meet threshold
        );
        await compactDocumentUpdates(db, document.id, client.ydoc, { minUpdates: 1 });
        const versionsAfterCompact = await db
          .select()
          .from(documentVersions)
          .where(eq(documentVersions.documentId, document.id));
        expect(versionsAfterCompact.length).toBeGreaterThanOrEqual(2);

        // 7. Viewer can inspect v2 snapshot detail, but CANNOT restore
        const detailRes = await fetch(
          `${baseUrl}/api/workspaces/${workspaceId}/documents/${document.id}/versions/${v2.id}`,
          { headers: { Cookie: viewerCookie } },
        );
        expect(detailRes.status).toBe(200);
        const detail = (await detailRes.json()) as VersionDetailResponse;
        expect(detail.snapshotBase64.length).toBeGreaterThan(10);

        const viewerRestoreRes = await fetch(
          `${baseUrl}/api/workspaces/${workspaceId}/documents/${document.id}/versions/${v2.id}/restore`,
          {
            method: 'POST',
            headers: { Cookie: viewerCookie, 'X-CSRF-Token': viewerCsrf },
          },
        );
        expect(viewerRestoreRes.status).toBe(403);

        // 8. Editor restores v2 -> creates pre-restore auto checkpoint + forward restore version
        const restoreRes = await fetch(
          `${baseUrl}/api/workspaces/${workspaceId}/documents/${document.id}/versions/${v2.id}/restore`,
          {
            method: 'POST',
            headers: { Cookie: editorCookie, 'X-CSRF-Token': editorCsrf },
          },
        );
        expect(restoreRes.status).toBe(200);
        const restoreData = (await restoreRes.json()) as RestoreVersionResponse;
        expect(restoreData.preRestoreVersion).toBeDefined();
        expect(restoreData.preRestoreVersion?.checkpointType).toBe('auto');
        expect(restoreData.version.checkpointType).toBe('restore');
        expect(restoreData.version.restoredFromVersionId).toBe(v2.id);
        expect(restoreData.version.label).toBe('Restored from v2');

        // 9. Verify live connected client receives restored state via Yjs sync
        await new Promise((r) => setTimeout(r, 300));
        expect(getDocumentTitleFromCrdt(client.ydoc)).toBe('Architecture Spec v2');
        const livePagesAfter = listPagesSnapshot(client.ydoc).filter((p) => p.status === 'active');
        expect(livePagesAfter).toHaveLength(1);
        expect(extractPagePlainText(client.ydoc, p1Id)).toBe('V2 milestone content');

        // 10. Verify all prior history is preserved (never erased)
        const finalListRes = await fetch(
          `${baseUrl}/api/workspaces/${workspaceId}/documents/${document.id}/versions`,
          { headers: { Cookie: ownerCookie } },
        );
        const finalList = (await finalListRes.json()) as VersionListResponse;
        expect(finalList.versions.length).toBeGreaterThanOrEqual(4);
        expect(finalList.versions[0]?.checkpointType).toBe('restore');
      } finally {
        client.close();
      }
    });

    it('manages whiteboard version checkpoints, enforces RBAC, isolates from compaction, and restores live rooms', async () => {
      // 1. Create whiteboard -> auto creates v1
      const createRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/whiteboards`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          'X-CSRF-Token': ownerCsrf,
        },
        body: JSON.stringify({ title: 'System Diagram' }),
      });
      expect(createRes.status).toBe(201);
      const { whiteboard } = (await createRes.json()) as { whiteboard: WhiteboardSummary };

      const listV1Res = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/whiteboards/${whiteboard.id}/versions`,
        { headers: { Cookie: viewerCookie } },
      );
      expect(listV1Res.status).toBe(200);
      const listV1 = (await listV1Res.json()) as VersionListResponse;
      expect(listV1.versions).toHaveLength(1);
      const v1 = listV1.versions[0]!;
      expect(v1.versionNumber).toBe(1);
      expect(v1.resourceKind).toBe('whiteboard');

      // 2. Connect live Hocuspocus client and draw shapes
      const client = await connectRawYjsWs(wsBaseUrl, ownerCookie, `wb:${whiteboard.id}`);
      try {
        const rectId = upsertShape(client.ydoc, {
          type: 'rect',
          x: 40,
          y: 60,
          width: 150,
          height: 90,
          stroke: '#890149',
        });
        setWhiteboardTitleInCrdt(client.ydoc, 'System Diagram v2');
        await new Promise((r) => setTimeout(r, 250));

        // 3. Viewer cannot create checkpoint
        const viewerCreateRes = await fetch(
          `${baseUrl}/api/workspaces/${workspaceId}/whiteboards/${whiteboard.id}/versions`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Cookie: viewerCookie,
              'X-CSRF-Token': viewerCsrf,
            },
            body: JSON.stringify({ label: 'Blocked' }),
          },
        );
        expect(viewerCreateRes.status).toBe(403);

        // 4. Owner creates manual checkpoint v2
        const v2Res = await fetch(
          `${baseUrl}/api/workspaces/${workspaceId}/whiteboards/${whiteboard.id}/versions`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Cookie: ownerCookie,
              'X-CSRF-Token': ownerCsrf,
            },
            body: JSON.stringify({ label: 'With initial box' }),
          },
        );
        expect(v2Res.status).toBe(201);
        const { version: v2 } = (await v2Res.json()) as { version: VersionSummary };
        expect(v2.itemCount).toBe(1);

        // 5. Add another shape (un-checkpointed)
        upsertShape(client.ydoc, {
          type: 'ellipse',
          x: 300,
          y: 200,
          width: 80,
          height: 80,
          stroke: '#111111',
        });
        await new Promise((r) => setTimeout(r, 250));
        expect(listShapesSnapshot(client.ydoc)).toHaveLength(2);

        // 6. Compaction isolation (DEC-006)
        const db = getDb()!;
        await persistWhiteboardYjsUpdate(db, whiteboard.id, Y.encodeStateAsUpdate(client.ydoc));
        await compactWhiteboardUpdates(db, whiteboard.id, client.ydoc, { minUpdates: 1 });
        const wbVersionsAfterCompact = await db
          .select()
          .from(whiteboardVersions)
          .where(eq(whiteboardVersions.whiteboardId, whiteboard.id));
        expect(wbVersionsAfterCompact.length).toBeGreaterThanOrEqual(2);

        // 7. Viewer cannot restore
        const viewerRestoreRes = await fetch(
          `${baseUrl}/api/workspaces/${workspaceId}/whiteboards/${whiteboard.id}/versions/${v2.id}/restore`,
          {
            method: 'POST',
            headers: { Cookie: viewerCookie, 'X-CSRF-Token': viewerCsrf },
          },
        );
        expect(viewerRestoreRes.status).toBe(403);

        // 8. Editor restores v2 -> live client receives restored 1-shape canvas
        const restoreRes = await fetch(
          `${baseUrl}/api/workspaces/${workspaceId}/whiteboards/${whiteboard.id}/versions/${v2.id}/restore`,
          {
            method: 'POST',
            headers: { Cookie: editorCookie, 'X-CSRF-Token': editorCsrf },
          },
        );
        expect(restoreRes.status).toBe(200);
        const restoreData = (await restoreRes.json()) as RestoreVersionResponse;
        expect(restoreData.version.checkpointType).toBe('restore');
        expect(restoreData.version.restoredFromVersionId).toBe(v2.id);
        expect(restoreData.preRestoreVersion).toBeDefined();

        await new Promise((r) => setTimeout(r, 300));
        const shapesAfter = listShapesSnapshot(client.ydoc);
        expect(shapesAfter).toHaveLength(1);
        expect(shapesAfter[0]?.id).toBe(rectId);
        expect(getWhiteboardTitleFromCrdt(client.ydoc)).toBe('System Diagram v2');
      } finally {
        client.close();
      }
    });
  },
);
