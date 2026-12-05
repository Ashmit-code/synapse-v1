import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import http from 'node:http';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AuthSessionResponse,
  InvitePreviewResponse,
  WorkspaceDetailResponse,
  WorkspaceInviteInfo,
  WorkspaceSummary,
} from '@synapse/shared';
import { env } from '../config/env.js';
import { closeDatabase, getDb } from '../db/index.js';
import { users, workspaceInvites } from '../db/schema.js';
import { createUnifiedServer } from '../server.js';
import { authenticateWebSocketUpgrade } from '../services/auth.js';

const hasDatabase = Boolean(env.databaseUrl);

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe.skipIf(!hasDatabase)('Phase 3: Auth, Sessions, CSRF, Workspaces, Invites & RBAC', () => {
  let baseUrl = '';
  let server: http.Server;

  const runId = crypto.randomBytes(4).toString('hex');
  const ownerEmail = `owner-${runId}@synapse.test`;
  const editorEmail = `editor-${runId}@synapse.test`;
  const outsiderEmail = `outsider-${runId}@synapse.test`;
  const password = 'CorrectHorseBattery99!';

  let ownerCookie = '';
  let ownerCsrf = '';
  let editorCookie = '';
  let editorCsrf = '';
  let outsiderCookie = '';
  let outsiderCsrf = '';
  let workspaceId = '';
  let inviteCode = '';
  let revokedInviteCode = '';

  beforeAll(async () => {
    const unified = createUnifiedServer();
    server = unified.httpServer;
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    const db = getDb();
    if (db) {
      await db.delete(users).where(inArray(users.email, [ownerEmail, editorEmail, outsiderEmail]));
    }
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await closeDatabase();
  });

  it('registers users with HttpOnly SameSite cookies and rejects duplicate email', async () => {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: ownerEmail,
        displayName: 'Owner User',
        password,
      }),
    });
    expect(res.status).toBe(201);
    const setCookie = res.headers.get('set-cookie');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    ownerCookie = extractCookie(setCookie);

    const body = (await res.json()) as AuthSessionResponse;
    expect(body.user.email).toBe(ownerEmail);
    expect(body.csrfToken).toBeTruthy();
    ownerCsrf = body.csrfToken;

    const dup = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: ownerEmail,
        displayName: 'Duplicate',
        password,
      }),
    });
    expect(dup.status).toBe(409);
  });

  it('rejects invalid credentials and authenticates valid login', async () => {
    const bad = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: ownerEmail, password: 'wrong-password' }),
    });
    expect(bad.status).toBe(401);

    const regEditor = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: editorEmail, displayName: 'Editor User', password }),
    });
    expect(regEditor.status).toBe(201);
    editorCookie = extractCookie(regEditor.headers.get('set-cookie'));
    editorCsrf = ((await regEditor.json()) as AuthSessionResponse).csrfToken;

    const regOutsider = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: outsiderEmail, displayName: 'Outsider User', password }),
    });
    expect(regOutsider.status).toBe(201);
    outsiderCookie = extractCookie(regOutsider.headers.get('set-cookie'));
    outsiderCsrf = ((await regOutsider.json()) as AuthSessionResponse).csrfToken;
  });

  it('enforces authentication and CSRF protection on workspace mutations', async () => {
    const unauth = await fetch(`${baseUrl}/api/workspaces`);
    expect(unauth.status).toBe(401);

    const noCsrf = await fetch(`${baseUrl}/api/workspaces`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
      },
      body: JSON.stringify({ name: 'Should Fail', description: '' }),
    });
    expect(noCsrf.status).toBe(403);
    const errBody = (await noCsrf.json()) as { error: { code: string } };
    expect(errBody.error.code).toBe('CSRF_INVALID');
  });

  it('creates workspace as Owner and generates expiring invite links', async () => {
    const createRes = await fetch(`${baseUrl}/api/workspaces`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
        'X-CSRF-Token': ownerCsrf,
      },
      body: JSON.stringify({ name: `Alpha-${runId}`, description: 'Shared workspace' }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { workspace: WorkspaceSummary };
    expect(created.workspace.role).toBe('owner');
    workspaceId = created.workspace.id;

    const invRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/invites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
        'X-CSRF-Token': ownerCsrf,
      },
      body: JSON.stringify({ role: 'editor', expiresIn: '24h' }),
    });
    expect(invRes.status).toBe(201);
    inviteCode = ((await invRes.json()) as { invite: WorkspaceInviteInfo }).invite.code;

    const revRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/invites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
        'X-CSRF-Token': ownerCsrf,
      },
      body: JSON.stringify({ role: 'viewer', expiresIn: 'single_use' }),
    });
    expect(revRes.status).toBe(201);
    const revInv = ((await revRes.json()) as { invite: WorkspaceInviteInfo }).invite;
    revokedInviteCode = revInv.code;

    const delInv = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/invites/${revInv.id}`, {
      method: 'DELETE',
      headers: {
        Cookie: ownerCookie,
        'X-CSRF-Token': ownerCsrf,
      },
    });
    expect(delInv.status).toBe(200);
  });

  it('allows invited user to preview & accept invite, and rejects revoked invites', async () => {
    const revPreview = await fetch(`${baseUrl}/api/invites/${revokedInviteCode}`, {
      headers: { Cookie: editorCookie },
    });
    expect(revPreview.status).toBe(410);

    const previewRes = await fetch(`${baseUrl}/api/invites/${inviteCode}`, {
      headers: { Cookie: editorCookie },
    });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as InvitePreviewResponse;
    expect(preview.role).toBe('editor');
    expect(preview.alreadyMember).toBe(false);

    const acceptRes = await fetch(`${baseUrl}/api/invites/${inviteCode}/accept`, {
      method: 'POST',
      headers: {
        Cookie: editorCookie,
        'X-CSRF-Token': editorCsrf,
      },
    });
    expect(acceptRes.status).toBe(200);
    const accepted = (await acceptRes.json()) as { workspaceId: string; role: string };
    expect(accepted.workspaceId).toBe(workspaceId);
    expect(accepted.role).toBe('editor');
  });

  it('enforces RBAC server-side across Owner, Editor, Viewer, and non-members', async () => {
    // Non-member cannot read workspace
    const outsiderRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}`, {
      headers: { Cookie: outsiderCookie },
    });
    expect(outsiderRes.status).toBe(403);

    // Editor can read workspace but receives empty invites list and cannot modify settings
    const editorRead = await fetch(`${baseUrl}/api/workspaces/${workspaceId}`, {
      headers: { Cookie: editorCookie },
    });
    expect(editorRead.status).toBe(200);
    const detail = (await editorRead.json()) as WorkspaceDetailResponse;
    expect(detail.invites).toHaveLength(0);
    expect(detail.members).toHaveLength(2);

    const editorPatch = await fetch(`${baseUrl}/api/workspaces/${workspaceId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: editorCookie,
        'X-CSRF-Token': editorCsrf,
      },
      body: JSON.stringify({ name: 'Hijacked' }),
    });
    expect(editorPatch.status).toBe(403);

    // Owner cannot be demoted when they are the last Owner
    const ownerMember = detail.members.find((m) => m.role === 'owner')!;
    const lastOwnerRes = await fetch(
      `${baseUrl}/api/workspaces/${workspaceId}/members/${ownerMember.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          'X-CSRF-Token': ownerCsrf,
        },
        body: JSON.stringify({ role: 'viewer' }),
      },
    );
    expect(lastOwnerRes.status).toBe(400);
  });

  it('rejects expired invites and prevents concurrent double-use of single_use invites', async () => {
    const db = getDb()!;

    // Create an invite and backdate its expiresAt to test 410 INVITE_EXPIRED
    const expCreate = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/invites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
        'X-CSRF-Token': ownerCsrf,
      },
      body: JSON.stringify({ role: 'viewer', expiresIn: '24h' }),
    });
    expect(expCreate.status).toBe(201);
    const expInvite = ((await expCreate.json()) as { invite: WorkspaceInviteInfo }).invite;

    await db
      .update(workspaceInvites)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(workspaceInvites.id, expInvite.id));

    const expPreview = await fetch(`${baseUrl}/api/invites/${expInvite.code}`, {
      headers: { Cookie: outsiderCookie },
    });
    expect(expPreview.status).toBe(410);
    const expErr = (await expPreview.json()) as { error: { code: string } };
    expect(expErr.error.code).toBe('INVITE_EXPIRED');

    // Create a single_use invite and accept it from outsider, then verify exhausted for a second user
    const singleCreate = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/invites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
        'X-CSRF-Token': ownerCsrf,
      },
      body: JSON.stringify({ role: 'viewer', expiresIn: 'single_use' }),
    });
    expect(singleCreate.status).toBe(201);
    const singleInvite = ((await singleCreate.json()) as { invite: WorkspaceInviteInfo }).invite;

    const fourthEmail = `fourth-${runId}@synapse.test`;
    const regFourth = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: fourthEmail, displayName: 'Fourth User', password }),
    });
    expect(regFourth.status).toBe(201);
    const fourthCookie = extractCookie(regFourth.headers.get('set-cookie'));
    const fourthCsrf = ((await regFourth.json()) as AuthSessionResponse).csrfToken;

    try {
      const [r1, r2] = await Promise.all([
        fetch(`${baseUrl}/api/invites/${singleInvite.code}/accept`, {
          method: 'POST',
          headers: { Cookie: outsiderCookie, 'X-CSRF-Token': outsiderCsrf },
        }),
        fetch(`${baseUrl}/api/invites/${singleInvite.code}/accept`, {
          method: 'POST',
          headers: { Cookie: fourthCookie, 'X-CSRF-Token': fourthCsrf },
        }),
      ]);

      const statuses = [r1.status, r2.status].sort();
      expect(statuses).toEqual([200, 410]);

      const exhaustedPreview = await fetch(`${baseUrl}/api/invites/${singleInvite.code}`, {
        headers: { Cookie: fourthCookie },
      });
      expect(exhaustedPreview.status).toBe(410);
      const exhaustedErr = (await exhaustedPreview.json()) as { error: { code: string } };
      expect(exhaustedErr.error.code).toBe('INVITE_EXHAUSTED');
    } finally {
      await db.delete(users).where(eq(users.email, fourthEmail));
    }
  });

  it('authenticates WebSocket upgrades via session cookie', async () => {
    const db = getDb();
    const unauthReq = { headers: {} } as http.IncomingMessage;
    expect(await authenticateWebSocketUpgrade(unauthReq, db)).toBeNull();

    const authReq = { headers: { cookie: ownerCookie } } as http.IncomingMessage;
    const session = await authenticateWebSocketUpgrade(authReq, db);
    expect(session?.user.email).toBe(ownerEmail);
  });

  it('requires exact workspace name confirmation to delete workspace and supports logout', async () => {
    const wrongDelete = await fetch(`${baseUrl}/api/workspaces/${workspaceId}`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
        'X-CSRF-Token': ownerCsrf,
      },
      body: JSON.stringify({ confirmName: 'Wrong Name' }),
    });
    expect(wrongDelete.status).toBe(400);

    const rightDelete = await fetch(`${baseUrl}/api/workspaces/${workspaceId}`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
        'X-CSRF-Token': ownerCsrf,
      },
      body: JSON.stringify({ confirmName: `Alpha-${runId}` }),
    });
    expect(rightDelete.status).toBe(200);

    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: ownerCookie,
        'X-CSRF-Token': ownerCsrf,
      },
    });
    expect(logoutRes.status).toBe(200);

    const afterLogout = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: ownerCookie },
    });
    expect(afterLogout.status).toBe(401);
  });
});
