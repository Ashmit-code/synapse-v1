import type { AddressInfo } from 'node:net';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { checkDatabaseHealth, closeDatabase, getDb } from '../db/index.js';
import { users, workspaces } from '../db/schema.js';
import { redactLogValue, redactSensitiveString } from '../lib/logger.js';
import { createUnifiedServer } from '../server.js';
import { LocalDiskFileStorage } from '../services/fileStorage.js';

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

describe('Phase 10: Security & Reliability Hardening', () => {
  const createdEmails: string[] = [];
  const createdWorkspaceIds: string[] = [];

  afterAll(async () => {
    const db = getDb();
    if (db) {
      for (const wsId of createdWorkspaceIds) {
        await db.delete(workspaces).where(eq(workspaces.id, wsId));
      }
      for (const email of createdEmails) {
        await db.delete(users).where(eq(users.email, email));
      }
    }
    await closeDatabase();
  });

  describe('Security Headers', () => {
    it('sets strict security headers on API responses and HSTS only in production', async () => {
      const devUnified = createUnifiedServer({
        checkDb: async () => ({ status: 'connected', latencyMs: 1 }),
        isProduction: false,
      });
      await new Promise<void>((resolve) => devUnified.httpServer.listen(0, '127.0.0.1', resolve));
      const devPort = (devUnified.httpServer.address() as AddressInfo).port;

      const devRes = await fetch(`http://127.0.0.1:${devPort}/api/health`);
      expect(devRes.headers.get('x-powered-by')).toBeNull();
      expect(devRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(devRes.headers.get('x-frame-options')).toBe('DENY');
      expect(devRes.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
      expect(devRes.headers.get('cross-origin-opener-policy')).toBe('same-origin');
      expect(devRes.headers.get('permissions-policy')).toContain('camera=()');
      expect(devRes.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(devRes.headers.get('strict-transport-security')).toBeNull();

      await new Promise<void>((resolve, reject) =>
        devUnified.httpServer.close((err) => (err ? reject(err) : resolve())),
      );

      const prodUnified = createUnifiedServer({
        checkDb: async () => ({ status: 'connected', latencyMs: 1 }),
        isProduction: true,
      });
      await new Promise<void>((resolve) => prodUnified.httpServer.listen(0, '127.0.0.1', resolve));
      const prodPort = (prodUnified.httpServer.address() as AddressInfo).port;

      const prodRes = await fetch(`http://127.0.0.1:${prodPort}/api/health`);
      expect(prodRes.headers.get('strict-transport-security')).toBe(
        'max-age=31536000; includeSubDomains',
      );

      await new Promise<void>((resolve, reject) =>
        prodUnified.httpServer.close((err) => (err ? reject(err) : resolve())),
      );
    });
  });

  describe('Log Redaction', () => {
    it('redacts sensitive keys, connection string passwords, Bearer tokens, and circular refs', () => {
      const circular: Record<string, unknown> = {
        email: 'user@example.com',
        password: 'super-secret-password',
        csrfToken: 'csrf-123',
        nested: {
          authorization: 'Bearer abc.def.ghi',
          sessionSecret: 'secret-value',
        },
      };
      circular.self = circular;

      const redacted = redactLogValue(circular) as Record<string, unknown>;
      expect(redacted.email).toBe('user@example.com');
      expect(redacted.password).toBe('[REDACTED]');
      expect(redacted.csrfToken).toBe('[REDACTED]');
      expect((redacted.nested as Record<string, unknown>).authorization).toBe('[REDACTED]');
      expect((redacted.nested as Record<string, unknown>).sessionSecret).toBe('[REDACTED]');
      expect(redacted.self).toBe('[Circular]');

      const connErr = redactSensitiveString(
        'Connection failed: postgresql://postgres:mySecretPass@localhost:5433/synapse',
      );
      expect(connErr).toBe(
        'Connection failed: postgresql://postgres:[REDACTED]@localhost:5433/synapse',
      );
      expect(connErr).not.toContain('mySecretPass');

      const authHeader = redactSensitiveString('Header Bearer tok_1234567890 failed');
      expect(authHeader).toBe('Header Bearer [REDACTED] failed');
    });
  });

  describe('Path Traversal & Storage Safety', () => {
    it('rejects directory traversal, absolute paths, and null bytes in LocalDiskFileStorage', async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'synapse-sec-storage-'));
      try {
        const storage = new LocalDiskFileStorage(tmpDir);
        await expect(
          storage.putObject('../escape.txt', Buffer.from('x'), 'text/plain'),
        ).rejects.toMatchObject({ code: 'INVALID_STORAGE_KEY' });
        await expect(storage.getObject('ws/../../etc/passwd')).rejects.toMatchObject({
          code: 'INVALID_STORAGE_KEY',
        });
        await expect(
          storage.putObject('ws/file\0.txt', Buffer.from('x'), 'text/plain'),
        ).rejects.toMatchObject({ code: 'INVALID_STORAGE_KEY' });
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('Rate Limiting, Password Session Invalidation & WebSocket Origin Checks', () => {
    let baseUrl = '';
    let server: http.Server;

    beforeAll(async () => {
      const unified = createUnifiedServer({
        rateLimit: {
          windowMs: 60_000,
          authMax: 5,
          inviteMax: 2,
          uploadMax: 2,
        },
      });
      unified.setCollaborationUpgradeHandler(() => {
        // Handler present so upgrade reaches origin + session checks
      });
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
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    });

    it('rejects WebSocket upgrades from disallowed Origin with 403 and unauthenticated with 401', async () => {
      const addr = server.address() as AddressInfo;

      const badOriginStatus = await new Promise<string>((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1',
          port: addr.port,
          path: '/collaboration',
          headers: {
            Origin: 'https://evil-attacker.example.com',
            Connection: 'Upgrade',
            Upgrade: 'websocket',
            'Sec-WebSocket-Version': '13',
            'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
          },
        });
        req.on('response', (res) => {
          resolve(`${res.statusCode}`);
          res.resume();
        });
        req.on('error', reject);
        req.end();
      });
      expect(badOriginStatus).toBe('403');

      const unauthStatus = await new Promise<string>((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1',
          port: addr.port,
          path: '/collaboration',
          headers: {
            Origin: 'http://localhost:5173',
            Connection: 'Upgrade',
            Upgrade: 'websocket',
            'Sec-WebSocket-Version': '13',
            'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
          },
        });
        req.on('response', (res) => {
          resolve(`${res.statusCode}`);
          res.resume();
        });
        req.on('error', reject);
        req.end();
      });
      expect(unauthStatus).toBe('401');
    });

    it('invalidates other active sessions on password change and enforces auth/invite/upload rate limits', async () => {
      const email = `sec-test-${Date.now()}@example.com`;
      createdEmails.push(email);

      // 1. Register (auth count = 1)
      const regRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          displayName: 'Security Tester',
          password: 'InitialPassword123!',
        }),
      });
      expect(regRes.status).toBe(201);
      const cookie1 = extractCookie(regRes.headers.get('set-cookie'));
      const regBody = (await regRes.json()) as { csrfToken: string };

      // 2. Second login session (auth count = 2)
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          password: 'InitialPassword123!',
        }),
      });
      expect(loginRes.status).toBe(200);
      const cookie2 = extractCookie(loginRes.headers.get('set-cookie'));

      // 3. Change password using session 1 (auth count = 3)
      const pwRes = await fetch(`${baseUrl}/api/auth/password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookie1,
          'x-csrf-token': regBody.csrfToken,
        },
        body: JSON.stringify({
          currentPassword: 'InitialPassword123!',
          newPassword: 'UpdatedPassword456!',
        }),
      });
      expect(pwRes.status).toBe(200);

      // Session 1 remains valid; Session 2 is invalidated
      const me1 = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie1 } });
      expect(me1.status).toBe(200);
      const me2 = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie2 } });
      expect(me2.status).toBe(401);

      // 4. Exhaust remaining auth rate limit (counts 4, 5 succeed/401, count 6 -> 429)
      for (let i = 0; i < 2; i += 1) {
        await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password: 'wrong' }),
        });
      }
      const rateLimitedAuth = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'wrong' }),
      });
      expect(rateLimitedAuth.status).toBe(429);
      expect(rateLimitedAuth.headers.get('retry-after')).toBeTruthy();
      expect(rateLimitedAuth.headers.get('x-ratelimit-remaining')).toBe('0');

      // 5. Invite rate limit (inviteMax = 2)
      await fetch(`${baseUrl}/api/invites/nonexistent1`, { headers: { Cookie: cookie1 } });
      await fetch(`${baseUrl}/api/invites/nonexistent2`, { headers: { Cookie: cookie1 } });
      const limitedInvite = await fetch(`${baseUrl}/api/invites/nonexistent3`, {
        headers: { Cookie: cookie1 },
      });
      expect(limitedInvite.status).toBe(429);

      // 6. Create workspace + test upload rate limit (uploadMax = 2)
      const wsRes = await fetch(`${baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookie1,
          'x-csrf-token': regBody.csrfToken,
        },
        body: JSON.stringify({ name: 'Rate Limit WS', description: '' }),
      });
      expect(wsRes.status).toBe(201);
      const wsBody = (await wsRes.json()) as { workspace: { id: string } };
      createdWorkspaceIds.push(wsBody.workspace.id);

      const makeTxtForm = () => {
        const form = new FormData();
        form.append('file', new Blob(['hello'], { type: 'text/plain' }), 'note.txt');
        return form;
      };

      const up1 = await fetch(`${baseUrl}/api/workspaces/${wsBody.workspace.id}/files`, {
        method: 'POST',
        headers: { Cookie: cookie1, 'x-csrf-token': regBody.csrfToken },
        body: makeTxtForm(),
      });
      expect(up1.status).toBe(201);

      const up2 = await fetch(`${baseUrl}/api/workspaces/${wsBody.workspace.id}/files`, {
        method: 'POST',
        headers: { Cookie: cookie1, 'x-csrf-token': regBody.csrfToken },
        body: makeTxtForm(),
      });
      expect(up2.status).toBe(201);

      const up3 = await fetch(`${baseUrl}/api/workspaces/${wsBody.workspace.id}/files`, {
        method: 'POST',
        headers: { Cookie: cookie1, 'x-csrf-token': regBody.csrfToken },
        body: makeTxtForm(),
      });
      expect(up3.status).toBe(429);
    });
  });

  describe('Database Health Reliability', () => {
    it('reports unconfigured when pool is null', async () => {
      const health = await checkDatabaseHealth(null);
      expect(health.status).toBe('unconfigured');
    });
  });
});
