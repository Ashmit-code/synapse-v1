import http, { type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Express } from 'express';
import { createApp, type CreateAppOptions } from './app.js';
import { env } from './config/env.js';
import { getDb } from './db/index.js';
import { logger } from './lib/logger.js';
import { authenticateWebSocketUpgrade, type AuthenticatedSession } from './services/auth.js';
import type { LiveDocAccessor } from './services/versions.js';

export type CollaborationUpgradeHandler = (
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  auth: AuthenticatedSession,
) => void;

export interface UnifiedServer {
  app: Express;
  httpServer: http.Server;
  setCollaborationUpgradeHandler: (handler: CollaborationUpgradeHandler) => void;
  setLiveDocAccessor: (accessor: LiveDocAccessor) => void;
}

function isAllowedWebSocketOrigin(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  if (!origin) {
    return true;
  }
  const allowedOrigins = new Set(
    env.clientOrigin
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );
  if (request.headers.host) {
    allowedOrigins.add(`http://${request.headers.host}`);
    allowedOrigins.add(`https://${request.headers.host}`);
  }
  return allowedOrigins.has(origin);
}

/**
 * Unified HTTP + WebSocket server (DEC-003).
 * Express 5 handles /api/* HTTP requests; /collaboration WebSocket upgrades
 * are routed to the collaboration server (Hocuspocus in Phase 6).
 */
export function createUnifiedServer(options: CreateAppOptions = {}): UnifiedServer {
  let liveDocAccessor: LiveDocAccessor | null = null;
  const app = createApp({
    ...options,
    getLiveDocAccessor: options.getLiveDocAccessor ?? (() => liveDocAccessor),
  });
  const httpServer = http.createServer(app);

  let collaborationHandler: CollaborationUpgradeHandler | null = null;

  httpServer.on('upgrade', (request, socket, head) => {
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;

    if (pathname === '/collaboration') {
      if (!isAllowedWebSocketOrigin(request)) {
        logger.warn('Rejected WebSocket upgrade from disallowed origin', {
          origin: request.headers.origin,
        });
        socket.write(
          'HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nForbidden WebSocket origin.',
        );
        socket.destroy();
        return;
      }

      if (collaborationHandler) {
        void authenticateWebSocketUpgrade(request, getDb())
          .then((auth) => {
            if (!auth) {
              socket.write(
                'HTTP/1.1 401 Unauthorized\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nAuthentication required for collaboration.',
              );
              socket.destroy();
              return;
            }
            collaborationHandler?.(request, socket, head, auth);
          })
          .catch(() => {
            socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n');
            socket.destroy();
          });
        return;
      }

      logger.warn('WebSocket upgrade requested on /collaboration before Hocuspocus is attached');
      socket.write(
        'HTTP/1.1 503 Service Unavailable\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nCollaboration service not yet initialized.',
      );
      socket.destroy();
      return;
    }

    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    socket.destroy();
  });

  return {
    app,
    httpServer,
    setCollaborationUpgradeHandler(handler: CollaborationUpgradeHandler) {
      collaborationHandler = handler;
    },
    setLiveDocAccessor(accessor: LiveDocAccessor) {
      liveDocAccessor = accessor;
    },
  };
}
