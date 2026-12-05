import type { AddressInfo } from 'node:net';
import http from 'node:http';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HealthResponse } from '@synapse/shared';
import { loadConfig } from '../config/env.js';
import { checkDatabaseHealth } from '../db/index.js';
import { createUnifiedServer } from '../server.js';

describe('server config & unified HTTP+WS server', () => {
  it('requires SESSION_SECRET and DATABASE_URL in production (no hardcoded secrets)', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
      }),
    ).toThrow(/SESSION_SECRET/);

    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        SESSION_SECRET: 'a'.repeat(32),
      }),
    ).toThrow(/DATABASE_URL/);
  });

  it('generates an ephemeral non-hardcoded secret in development when omitted', () => {
    const cfg1 = loadConfig({ NODE_ENV: 'development' });
    const cfg2 = loadConfig({ NODE_ENV: 'development' });
    expect(cfg1.ephemeralSessionSecret).toBe(true);
    expect(cfg1.sessionSecret).toHaveLength(64);
    expect(cfg1.sessionSecret).not.toBe(cfg2.sessionSecret);
  });

  describe('HTTP endpoints and WebSocket upgrade routing', () => {
    let baseUrl = '';
    let server: http.Server;

    beforeAll(async () => {
      const unified = createUnifiedServer({
        checkDb: async () => ({ status: 'connected', latencyMs: 1.5 }),
        collaborationReady: false,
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

    it('returns ok health payload from GET /api/health when DB is connected', async () => {
      const res = await fetch(`${baseUrl}/api/health`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as HealthResponse;
      expect(body.status).toBe('ok');
      expect(body.database.status).toBe('connected');
      expect(body.collaboration.path).toBe('/collaboration');
      expect(res.headers.get('x-request-id')).toBeTruthy();
    });

    it('returns structured 404 JSON error for unknown API routes', async () => {
      const res = await fetch(`${baseUrl}/api/does-not-exist`);
      expect(res.status).toBe(404);
      const body = (await res.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe('NOT_FOUND');
    });

    it('returns 503 on /collaboration upgrade before Phase 6 Hocuspocus attachment', async () => {
      const addr = server.address() as AddressInfo;
      const statusLine = await new Promise<string>((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1',
          port: addr.port,
          path: '/collaboration',
          headers: {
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

      expect(statusLine).toBe('503');
    });

    it('returns 400 BAD_REQUEST for malformed JSON request bodies', async () => {
      const res = await fetch(`${baseUrl}/api/health`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('BAD_REQUEST');
    });
  });

  describe('checkDatabaseHealth', () => {
    it('returns unconfigured when pool is null', async () => {
      const health = await checkDatabaseHealth(null);
      expect(health.status).toBe('unconfigured');
    });

    it('returns disconnected when pool query fails', async () => {
      const failingPool = {
        query: async () => {
          throw new Error('ECONNREFUSED');
        },
      } as unknown as Pool;
      const health = await checkDatabaseHealth(failingPool);
      expect(health.status).toBe('disconnected');
      expect(health.message).toBe('ECONNREFUSED');
    });
  });
});
