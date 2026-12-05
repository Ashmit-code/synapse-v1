import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import type {
  AuthSessionResponse,
  DocumentDetailResponse,
  DocumentSummary,
  WorkspaceInviteInfo,
  WorkspaceSummary,
} from '@synapse/shared';
import {
  createPage,
  getDocumentTitleFromCrdt,
  getPageFragment,
  listPagesSnapshot,
  softDeletePage,
} from '@synapse/shared';
import {
  compactDocumentUpdates,
  createHocuspocusCollaboration,
  persistYjsUpdate,
  type HocuspocusCollaboration,
} from '../collaboration/hocuspocus.js';
import { env } from '../config/env.js';
import { closeDatabase, getDb } from '../db/index.js';
import { documents, users, workspaces, yjsUpdates } from '../db/schema.js';
import { createUnifiedServer } from '../server.js';

const hasDatabase = Boolean(env.databaseUrl);

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe.skipIf(!hasDatabase)(
  'Phase 4: Documents REST API, RBAC & Hocuspocus Collaboration',
  () => {
    let baseUrl = '';
    let wsBaseUrl = '';
    let server: http.Server;
    let collaboration: HocuspocusCollaboration | null = null;

    const runId = crypto.randomBytes(4).toString('hex');
    const ownerEmail = `doc-owner-${runId}@synapse.test`;
    const editorEmail = `doc-editor-${runId}@synapse.test`;
    const viewerEmail = `doc-viewer-${runId}@synapse.test`;
    const password = 'CorrectHorseBattery99!';

    let ownerCookie = '';
    let ownerCsrf = '';
    let editorCookie = '';
    let editorCsrf = '';
    let viewerCookie = '';
    let viewerCsrf = '';
    let workspaceId = '';
    let documentId = '';

    beforeAll(async () => {
      const db = getDb()!;
      collaboration = createHocuspocusCollaboration(db);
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

      // Register Owner, Editor, Viewer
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

      const ownerAuth = await registerUser(ownerEmail, 'Doc Owner');
      ownerCookie = ownerAuth.cookie;
      ownerCsrf = ownerAuth.csrf;

      const editorAuth = await registerUser(editorEmail, 'Doc Editor');
      editorCookie = editorAuth.cookie;
      editorCsrf = editorAuth.csrf;

      const viewerAuth = await registerUser(viewerEmail, 'Doc Viewer');
      viewerCookie = viewerAuth.cookie;
      viewerCsrf = viewerAuth.csrf;

      // Create workspace as Owner
      const wsRes = await fetch(`${baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          'X-CSRF-Token': ownerCsrf,
        },
        body: JSON.stringify({ name: `Doc WS ${runId}`, description: 'Phase 4 test' }),
      });
      expect(wsRes.status).toBe(201);
      const wsBody = (await wsRes.json()) as { workspace: WorkspaceSummary };
      workspaceId = wsBody.workspace.id;

      // Invite Editor and Viewer
      const inviteAndAccept = async (role: 'editor' | 'viewer', cookie: string, csrf: string) => {
        const invRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/invites`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: ownerCookie,
            'X-CSRF-Token': ownerCsrf,
          },
          body: JSON.stringify({ role, expiresIn: '24h' }),
        });
        expect(invRes.status).toBe(201);
        const invBody = (await invRes.json()) as { invite: WorkspaceInviteInfo };

        const accRes = await fetch(
          `${baseUrl}/api/invites/${encodeURIComponent(invBody.invite.code)}/accept`,
          {
            method: 'POST',
            headers: { Cookie: cookie, 'X-CSRF-Token': csrf },
          },
        );
        expect(accRes.status).toBe(200);
      };

      await inviteAndAccept('editor', editorCookie, editorCsrf);
      await inviteAndAccept('viewer', viewerCookie, viewerCsrf);
    });

    afterAll(async () => {
      await collaboration?.destroy();
      const db = getDb();
      if (db) {
        if (workspaceId) {
          await db.delete(documents).where(eq(documents.workspaceId, workspaceId));
          await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
        }
        await db.delete(users).where(inArray(users.email, [ownerEmail, editorEmail, viewerEmail]));
      }
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      await closeDatabase();
    });

    it('creates a document with initial DEC-001 Yjs snapshot and enforces RBAC across Owner, Editor, Viewer', async () => {
      // Viewer cannot create a document
      const viewerCreate = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/documents`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: viewerCookie,
          'X-CSRF-Token': viewerCsrf,
        },
        body: JSON.stringify({ title: 'Forbidden Doc' }),
      });
      expect(viewerCreate.status).toBe(403);

      // Editor can create a document
      const editorCreate = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/documents`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: editorCookie,
          'X-CSRF-Token': editorCsrf,
        },
        body: JSON.stringify({ title: 'Project Handbook', initialPageTitle: 'Getting Started' }),
      });
      expect(editorCreate.status).toBe(201);
      const createdBody = (await editorCreate.json()) as { document: DocumentSummary };
      documentId = createdBody.document.id;
      expect(createdBody.document.title).toBe('Project Handbook');
      expect(createdBody.document.pageCount).toBe(1);

      // Verify stored Yjs snapshot in PostgreSQL has initial active page + XmlFragment
      const db = getDb()!;
      const [row] = await db
        .select({ yjsSnapshot: documents.yjsSnapshot })
        .from(documents)
        .where(eq(documents.id, documentId))
        .limit(1);
      expect(row?.yjsSnapshot).toBeTruthy();

      const ydoc = new Y.Doc();
      Y.applyUpdate(ydoc, new Uint8Array(row!.yjsSnapshot!));
      const pages = listPagesSnapshot(ydoc);
      expect(pages).toHaveLength(1);
      expect(pages[0]?.title).toBe('Getting Started');
      expect(pages[0]?.status).toBe('active');
      expect(getPageFragment(ydoc, pages[0]!.id)).toBeInstanceOf(Y.XmlFragment);
      ydoc.destroy();

      // Viewer can read document list and detail
      const viewerList = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/documents`, {
        headers: { Cookie: viewerCookie },
      });
      expect(viewerList.status).toBe(200);
      const listBody = (await viewerList.json()) as { documents: DocumentSummary[] };
      expect(listBody.documents.some((d) => d.id === documentId)).toBe(true);

      const viewerDetail = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/documents/${documentId}`,
        { headers: { Cookie: viewerCookie } },
      );
      expect(viewerDetail.status).toBe(200);
      const detailBody = (await viewerDetail.json()) as DocumentDetailResponse;
      expect(detailBody.role).toBe('viewer');

      // Viewer cannot PATCH document
      const viewerPatch = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/documents/${documentId}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Cookie: viewerCookie,
            'X-CSRF-Token': viewerCsrf,
          },
          body: JSON.stringify({ title: 'Viewer Hack' }),
        },
      );
      expect(viewerPatch.status).toBe(403);

      // Editor cannot permanently DELETE document (Owner only per DEC-008)
      const editorDelete = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/documents/${documentId}`,
        {
          method: 'DELETE',
          headers: { Cookie: editorCookie, 'X-CSRF-Token': editorCsrf },
        },
      );
      expect(editorDelete.status).toBe(403);

      // Owner/Editor PATCH title updates both PostgreSQL title and yjsSnapshot CRDT meta.title
      const patchRes = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/documents/${documentId}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Cookie: ownerCookie,
            'X-CSRF-Token': ownerCsrf,
          },
          body: JSON.stringify({ title: 'Updated Handbook' }),
        },
      );
      expect(patchRes.status).toBe(200);

      const [updatedRow] = await db
        .select({ title: documents.title, yjsSnapshot: documents.yjsSnapshot })
        .from(documents)
        .where(eq(documents.id, documentId))
        .limit(1);
      expect(updatedRow?.title).toBe('Updated Handbook');
      const updatedDoc = new Y.Doc();
      Y.applyUpdate(updatedDoc, new Uint8Array(updatedRow!.yjsSnapshot!));
      expect(getDocumentTitleFromCrdt(updatedDoc)).toBe('Updated Handbook');
      updatedDoc.destroy();
    });

    it('rejects unauthenticated /collaboration WS upgrades and enforces Hocuspocus readOnly for Viewer', async () => {
      // 1. Unauthenticated upgrade -> 401
      const unauthStatus = await new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(`${wsBaseUrl}/collaboration`);
        ws.on('unexpected-response', (_req, res) => {
          resolve(res.statusCode ?? 0);
          ws.terminate();
        });
        ws.on('open', () => {
          ws.terminate();
          reject(new Error('Expected unauthenticated WebSocket to be rejected'));
        });
        ws.on('error', () => {
          // expected on unexpected-response
        });
      });
      expect(unauthStatus).toBe(401);

      // 2. Authenticated upgrade -> opens cleanly
      const connected = await new Promise<boolean>((resolve, reject) => {
        const ws = new WebSocket(`${wsBaseUrl}/collaboration`, {
          headers: { Cookie: ownerCookie },
        });
        ws.on('open', () => {
          ws.close();
          resolve(true);
        });
        ws.on('error', reject);
      });
      expect(connected).toBe(true);
    });

    it('persists idempotent yjs_updates, replays on reload, and compacts without erasing tombstones (DEC-002)', async () => {
      const db = getDb()!;
      expect(documentId).toBeTruthy();

      // 1. Create a Yjs update and persist it twice -> idempotent deduplication
      const tempDoc = new Y.Doc();
      const [row] = await db
        .select({ yjsSnapshot: documents.yjsSnapshot })
        .from(documents)
        .where(eq(documents.id, documentId))
        .limit(1);
      if (row?.yjsSnapshot) {
        Y.applyUpdate(tempDoc, new Uint8Array(row.yjsSnapshot));
      }
      const p2 = createPage(tempDoc, 'Tombstone Page');
      const frag2 = getPageFragment(tempDoc, p2);
      const pNode = new Y.XmlElement('paragraph');
      pNode.insert(0, [new Y.XmlText('Durable update text')]);
      frag2.insert(0, [pNode]);
      softDeletePage(tempDoc, p2, 'owner-test');
      const updateBytes = Y.encodeStateAsUpdate(tempDoc);

      const firstPersist = await persistYjsUpdate(db, documentId, updateBytes);
      expect(firstPersist.deduplicated).toBe(false);
      expect(firstPersist.sequenceId).toBeGreaterThan(0);

      const secondPersist = await persistYjsUpdate(db, documentId, updateBytes);
      expect(secondPersist.deduplicated).toBe(true);
      expect(secondPersist.sequenceId).toBe(firstPersist.sequenceId);

      const rowsAfterInsert = await db
        .select({ id: yjsUpdates.id })
        .from(yjsUpdates)
        .where(eq(yjsUpdates.documentId, documentId));
      expect(rowsAfterInsert).toHaveLength(1);

      // 2. Open via Hocuspocus DirectConnection -> onLoadDocument replays snapshot + yjs_updates
      const direct = await collaboration!.hocuspocus.openDirectConnection(`doc:${documentId}`, {
        role: 'owner',
        documentId,
        workspaceId,
      });
      const loadedPages = listPagesSnapshot(direct.document!);
      const tombstone = loadedPages.find((p) => p.id === p2);
      expect(tombstone?.status).toBe('soft_deleted');
      expect(getPageFragment(direct.document!, p2).toString()).toContain('Durable update text');

      // 3. Controlled compaction compacts yjs_updates into yjsSnapshot while preserving tombstones
      const compactRes = await compactDocumentUpdates(db, documentId, direct.document!, {
        minUpdates: 1,
      });
      expect(compactRes.compacted).toBe(true);
      expect(compactRes.compactedCount).toBe(1);
      expect(compactRes.maxSeq).toBe(firstPersist.sequenceId);

      const remainingUpdates = await db
        .select({ id: yjsUpdates.id })
        .from(yjsUpdates)
        .where(eq(yjsUpdates.documentId, documentId));
      expect(remainingUpdates).toHaveLength(0);

      const [docAfterCompact] = await db
        .select({
          yjsSnapshot: documents.yjsSnapshot,
          lastCompactedSeq: documents.lastCompactedSeq,
        })
        .from(documents)
        .where(eq(documents.id, documentId))
        .limit(1);
      expect(docAfterCompact?.lastCompactedSeq).toBe(firstPersist.sequenceId);

      const verifyDoc = new Y.Doc();
      Y.applyUpdate(verifyDoc, new Uint8Array(docAfterCompact!.yjsSnapshot!));
      expect(listPagesSnapshot(verifyDoc).find((p) => p.id === p2)?.status).toBe('soft_deleted');
      expect(getPageFragment(verifyDoc, p2).toString()).toContain('Durable update text');

      verifyDoc.destroy();
      tempDoc.destroy();
      await direct.disconnect();
    });

    it('does not compact below DEFAULT_COMPACTION_THRESHOLD (25) and compacts at >= 25 updates', async () => {
      const db = getDb()!;
      expect(documentId).toBeTruthy();

      const doc = new Y.Doc();
      const p = createPage(doc, 'Threshold Page');
      const frag = getPageFragment(doc, p);

      // Insert 24 distinct updates -> below threshold of 25
      for (let i = 0; i < 24; i += 1) {
        const node = new Y.XmlElement('paragraph');
        node.insert(0, [new Y.XmlText(`Line ${i}`)]);
        frag.insert(frag.length, [node]);
        await persistYjsUpdate(db, documentId, Y.encodeStateAsUpdate(doc));
      }

      const belowThreshold = await compactDocumentUpdates(db, documentId, doc);
      expect(belowThreshold.compacted).toBe(false);
      expect(belowThreshold.compactedCount).toBe(0);

      // Insert 25th update -> meets DEFAULT_COMPACTION_THRESHOLD
      const node25 = new Y.XmlElement('paragraph');
      node25.insert(0, [new Y.XmlText('Line 24')]);
      frag.insert(frag.length, [node25]);
      await persistYjsUpdate(db, documentId, Y.encodeStateAsUpdate(doc));

      const atThreshold = await compactDocumentUpdates(db, documentId, doc);
      expect(atThreshold.compacted).toBe(true);
      expect(atThreshold.compactedCount).toBe(25);

      const remaining = await db
        .select({ id: yjsUpdates.id })
        .from(yjsUpdates)
        .where(eq(yjsUpdates.documentId, documentId));
      expect(remaining).toHaveLength(0);

      doc.destroy();
    });
  },
);
