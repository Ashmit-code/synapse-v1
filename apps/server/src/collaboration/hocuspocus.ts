import crypto from 'node:crypto';
import { Hocuspocus } from '@hocuspocus/server';
import { and, asc, eq, gt, lte, sql } from 'drizzle-orm';
import { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import {
  ensureInitialPage,
  getActiveShapeCount,
  getDocumentTitleFromCrdt,
  getWhiteboardTitleFromCrdt,
  hasWorkspacePermission,
  HYDRATION_ORIGIN,
  listPagesSnapshot,
  parseCheckPersisted,
  type ServerPersistedAckPayload,
  type WorkspaceRole,
} from '@synapse/shared';
import type { Database } from '../db/index.js';
import {
  documents,
  whiteboards,
  whiteboardYjsUpdates,
  workspaceMembers,
  yjsUpdates,
} from '../db/schema.js';
import { logger } from '../lib/logger.js';
import type { CollaborationUpgradeHandler } from '../server.js';
import type { AuthenticatedSession } from '../services/auth.js';
import {
  DEFAULT_AUTO_CHECKPOINT_INTERVAL_MS,
  maybeCreateAutoDocumentCheckpoint,
  maybeCreateAutoWhiteboardCheckpoint,
  type LiveDocAccessor,
} from '../services/versions.js';

const DOC_NAME_RE = /^doc:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const WB_NAME_RE = /^wb:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
export const DEFAULT_COMPACTION_THRESHOLD = 25;

export type CollaborationTarget =
  { kind: 'document'; id: string } | { kind: 'whiteboard'; id: string };

export interface CollaborationOptions {
  compactionThreshold?: number;
  autoCheckpointIntervalMs?: number;
}

export interface PersistUpdateResult {
  sequenceId: number;
  deduplicated: boolean;
}

export interface CompactionResult {
  compacted: boolean;
  compactedCount: number;
  maxSeq: number | null;
}

export async function persistYjsUpdate(
  db: Database,
  documentId: string,
  update: Uint8Array,
): Promise<PersistUpdateResult> {
  const updateBuffer = Buffer.from(update);
  const updateHash = crypto.createHash('sha256').update(updateBuffer).digest('hex');

  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(yjsUpdates)
      .values({
        documentId,
        update: updateBuffer,
        updateHash,
      })
      .onConflictDoNothing({
        target: [yjsUpdates.documentId, yjsUpdates.updateHash],
      })
      .returning({ id: yjsUpdates.id });

    if (inserted[0]) {
      return { sequenceId: inserted[0].id, deduplicated: false };
    }

    const existing = await tx
      .select({ id: yjsUpdates.id })
      .from(yjsUpdates)
      .where(and(eq(yjsUpdates.documentId, documentId), eq(yjsUpdates.updateHash, updateHash)))
      .limit(1);

    return {
      sequenceId: existing[0]?.id ?? 0,
      deduplicated: true,
    };
  });
}

export async function compactDocumentUpdates(
  db: Database,
  documentId: string,
  document: Y.Doc,
  options?: { minUpdates?: number },
): Promise<CompactionResult> {
  const minUpdates = options?.minUpdates ?? DEFAULT_COMPACTION_THRESHOLD;

  return db.transaction(async (tx) => {
    const statsRows = await tx
      .select({
        count: sql<number>`count(*)::int`,
        maxSeq: sql<number | null>`max(${yjsUpdates.id})`,
      })
      .from(yjsUpdates)
      .where(eq(yjsUpdates.documentId, documentId));

    const updateCount = statsRows[0]?.count ?? 0;
    const maxSeq = statsRows[0]?.maxSeq ?? null;

    const snapshot = Buffer.from(Y.encodeStateAsUpdate(document));
    const title = getDocumentTitleFromCrdt(document);
    const activePages = listPagesSnapshot(document).filter((p) => p.status === 'active');

    const shouldCompact = maxSeq !== null && updateCount >= minUpdates;

    await tx
      .update(documents)
      .set({
        yjsSnapshot: snapshot,
        title,
        pageCount: Math.max(1, activePages.length),
        updatedAt: new Date(),
        ...(shouldCompact && maxSeq !== null ? { lastCompactedSeq: maxSeq } : {}),
      })
      .where(eq(documents.id, documentId));

    if (shouldCompact && maxSeq !== null) {
      await tx
        .delete(yjsUpdates)
        .where(and(eq(yjsUpdates.documentId, documentId), lte(yjsUpdates.id, maxSeq)));
    }

    return {
      compacted: shouldCompact,
      compactedCount: shouldCompact ? updateCount : 0,
      maxSeq,
    };
  });
}

export async function persistWhiteboardYjsUpdate(
  db: Database,
  whiteboardId: string,
  update: Uint8Array,
): Promise<PersistUpdateResult> {
  const updateBuffer = Buffer.from(update);
  const updateHash = crypto.createHash('sha256').update(updateBuffer).digest('hex');

  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(whiteboardYjsUpdates)
      .values({
        whiteboardId,
        update: updateBuffer,
        updateHash,
      })
      .onConflictDoNothing({
        target: [whiteboardYjsUpdates.whiteboardId, whiteboardYjsUpdates.updateHash],
      })
      .returning({ id: whiteboardYjsUpdates.id });

    if (inserted[0]) {
      return { sequenceId: inserted[0].id, deduplicated: false };
    }

    const existing = await tx
      .select({ id: whiteboardYjsUpdates.id })
      .from(whiteboardYjsUpdates)
      .where(
        and(
          eq(whiteboardYjsUpdates.whiteboardId, whiteboardId),
          eq(whiteboardYjsUpdates.updateHash, updateHash),
        ),
      )
      .limit(1);

    return {
      sequenceId: existing[0]?.id ?? 0,
      deduplicated: true,
    };
  });
}

export async function compactWhiteboardUpdates(
  db: Database,
  whiteboardId: string,
  document: Y.Doc,
  options?: { minUpdates?: number },
): Promise<CompactionResult> {
  const minUpdates = options?.minUpdates ?? DEFAULT_COMPACTION_THRESHOLD;

  return db.transaction(async (tx) => {
    const statsRows = await tx
      .select({
        count: sql<number>`count(*)::int`,
        maxSeq: sql<number | null>`max(${whiteboardYjsUpdates.id})`,
      })
      .from(whiteboardYjsUpdates)
      .where(eq(whiteboardYjsUpdates.whiteboardId, whiteboardId));

    const updateCount = statsRows[0]?.count ?? 0;
    const maxSeq = statsRows[0]?.maxSeq ?? null;

    const snapshot = Buffer.from(Y.encodeStateAsUpdate(document));
    const title = getWhiteboardTitleFromCrdt(document);
    const objectCount = getActiveShapeCount(document);

    const shouldCompact = maxSeq !== null && updateCount >= minUpdates;

    await tx
      .update(whiteboards)
      .set({
        yjsSnapshot: snapshot,
        title,
        objectCount,
        updatedAt: new Date(),
        ...(shouldCompact && maxSeq !== null ? { lastCompactedSeq: maxSeq } : {}),
      })
      .where(eq(whiteboards.id, whiteboardId));

    if (shouldCompact && maxSeq !== null) {
      await tx
        .delete(whiteboardYjsUpdates)
        .where(
          and(
            eq(whiteboardYjsUpdates.whiteboardId, whiteboardId),
            lte(whiteboardYjsUpdates.id, maxSeq),
          ),
        );
    }

    return {
      compacted: shouldCompact,
      compactedCount: shouldCompact ? updateCount : 0,
      maxSeq,
    };
  });
}

export interface CollaborationContext {
  auth?: AuthenticatedSession;
  role?: WorkspaceRole;
  documentId?: string;
  workspaceId?: string;
}

export interface HocuspocusCollaboration extends LiveDocAccessor {
  hocuspocus: Hocuspocus<CollaborationContext>;
  upgradeHandler: CollaborationUpgradeHandler;
  destroy: () => Promise<void>;
}

function parseCollaborationTarget(documentName: string): CollaborationTarget | null {
  const docMatch = DOC_NAME_RE.exec(documentName);
  if (docMatch?.[1]) {
    return { kind: 'document', id: docMatch[1] };
  }
  const wbMatch = WB_NAME_RE.exec(documentName);
  if (wbMatch?.[1]) {
    return { kind: 'whiteboard', id: wbMatch[1] };
  }
  return null;
}

export function createHocuspocusCollaboration(
  db: Database,
  options?: CollaborationOptions,
): HocuspocusCollaboration {
  const compactionThreshold = options?.compactionThreshold ?? DEFAULT_COMPACTION_THRESHOLD;
  const autoCheckpointIntervalMs =
    options?.autoCheckpointIntervalMs ?? DEFAULT_AUTO_CHECKPOINT_INTERVAL_MS;
  const inflightPersists = new Map<string, Promise<unknown>>();

  const trackPersist = <T>(documentId: string, promise: Promise<T>): Promise<T> => {
    const prev = inflightPersists.get(documentId) ?? Promise.resolve();
    const chained = prev.then(
      () => promise,
      () => promise,
    );
    inflightPersists.set(documentId, chained);
    void chained.finally(() => {
      if (inflightPersists.get(documentId) === chained) {
        inflightPersists.delete(documentId);
      }
    });
    return chained;
  };

  const hocuspocus = new Hocuspocus<CollaborationContext>({
    quiet: true,
    debounce: 800,
    maxDebounce: 3000,
    unloadImmediately: true,

    async onAuthenticate({ context, documentName, connectionConfig }) {
      const auth = context.auth;
      if (!auth) {
        throw new Error('Authentication required.');
      }

      const target = parseCollaborationTarget(documentName);
      if (!target) {
        throw new Error('Invalid collaboration document identifier.');
      }

      const rows =
        target.kind === 'document'
          ? await db
              .select({
                resourceId: documents.id,
                workspaceId: documents.workspaceId,
                role: workspaceMembers.role,
              })
              .from(documents)
              .innerJoin(
                workspaceMembers,
                and(
                  eq(workspaceMembers.workspaceId, documents.workspaceId),
                  eq(workspaceMembers.userId, auth.user.id),
                ),
              )
              .where(eq(documents.id, target.id))
              .limit(1)
          : await db
              .select({
                resourceId: whiteboards.id,
                workspaceId: whiteboards.workspaceId,
                role: workspaceMembers.role,
              })
              .from(whiteboards)
              .innerJoin(
                workspaceMembers,
                and(
                  eq(workspaceMembers.workspaceId, whiteboards.workspaceId),
                  eq(workspaceMembers.userId, auth.user.id),
                ),
              )
              .where(eq(whiteboards.id, target.id))
              .limit(1);

      const row = rows[0];
      if (!row) {
        throw new Error(
          target.kind === 'document'
            ? 'You do not have access to this document.'
            : 'You do not have access to this whiteboard.',
        );
      }

      const canEdit = hasWorkspacePermission(row.role, 'canEdit');
      connectionConfig.isAuthenticated = true;
      connectionConfig.readOnly = !canEdit;

      return {
        auth,
        role: row.role,
        documentId: row.resourceId,
        workspaceId: row.workspaceId,
      };
    },

    async onLoadDocument({ document, documentName }) {
      const target = parseCollaborationTarget(documentName);
      if (!target) return;

      if (target.kind === 'document') {
        const rows = await db
          .select({
            title: documents.title,
            yjsSnapshot: documents.yjsSnapshot,
            lastCompactedSeq: documents.lastCompactedSeq,
          })
          .from(documents)
          .where(eq(documents.id, target.id))
          .limit(1);

        const row = rows[0];
        if (!row) return;

        if (row.yjsSnapshot && row.yjsSnapshot.byteLength > 0) {
          Y.applyUpdate(document, new Uint8Array(row.yjsSnapshot), HYDRATION_ORIGIN);
        }

        const pendingUpdates = await db
          .select({
            id: yjsUpdates.id,
            update: yjsUpdates.update,
          })
          .from(yjsUpdates)
          .where(and(eq(yjsUpdates.documentId, target.id), gt(yjsUpdates.id, row.lastCompactedSeq)))
          .orderBy(asc(yjsUpdates.id));

        for (const entry of pendingUpdates) {
          if (entry.update && entry.update.byteLength > 0) {
            Y.applyUpdate(document, new Uint8Array(entry.update), HYDRATION_ORIGIN);
          }
        }

        ensureInitialPage(document, 'Page 1', HYDRATION_ORIGIN);
      } else {
        const rows = await db
          .select({
            title: whiteboards.title,
            yjsSnapshot: whiteboards.yjsSnapshot,
            lastCompactedSeq: whiteboards.lastCompactedSeq,
          })
          .from(whiteboards)
          .where(eq(whiteboards.id, target.id))
          .limit(1);

        const row = rows[0];
        if (!row) return;

        if (row.yjsSnapshot && row.yjsSnapshot.byteLength > 0) {
          Y.applyUpdate(document, new Uint8Array(row.yjsSnapshot), HYDRATION_ORIGIN);
        }

        const pendingUpdates = await db
          .select({
            id: whiteboardYjsUpdates.id,
            update: whiteboardYjsUpdates.update,
          })
          .from(whiteboardYjsUpdates)
          .where(
            and(
              eq(whiteboardYjsUpdates.whiteboardId, target.id),
              gt(whiteboardYjsUpdates.id, row.lastCompactedSeq),
            ),
          )
          .orderBy(asc(whiteboardYjsUpdates.id));

        for (const entry of pendingUpdates) {
          if (entry.update && entry.update.byteLength > 0) {
            Y.applyUpdate(document, new Uint8Array(entry.update), HYDRATION_ORIGIN);
          }
        }
      }
    },

    async onChange({ document, documentName, update, transactionOrigin, context, connection }) {
      if (transactionOrigin === HYDRATION_ORIGIN || !update || update.byteLength === 0) {
        return;
      }

      const target = parseCollaborationTarget(documentName);
      if (!target) return;

      if (context?.role && !hasWorkspacePermission(context.role, 'canEdit')) {
        return;
      }

      const { sequenceId } = await trackPersist(
        target.id,
        target.kind === 'document'
          ? persistYjsUpdate(db, target.id, update)
          : persistWhiteboardYjsUpdate(db, target.id, update),
      );

      // DEC-002: Emit explicit server_persisted acknowledgement ONLY after PostgreSQL commits.
      // Use Connection.sendStateless (MessageType.Stateless = 5) so @hocuspocus/provider receives it.
      const ack: ServerPersistedAckPayload = {
        type: 'server_persisted',
        documentId: target.id,
        sequenceId,
        stateVector: Array.from(Y.encodeStateVector(document)),
        persistedAt: new Date().toISOString(),
      };
      const payload = JSON.stringify(ack);
      const connections = document.getConnections();
      if (connections.length > 0) {
        for (const conn of connections) {
          conn.sendStateless(payload);
        }
      } else {
        connection?.sendStateless(payload);
      }
    },

    async onStateless({ document, documentName, payload, connection }) {
      const req = parseCheckPersisted(payload);
      if (!req) return;

      const target = parseCollaborationTarget(documentName);
      if (!target || req.documentId !== target.id) return;

      // Wait for any in-flight PostgreSQL transaction for this resource to commit first
      const pending = inflightPersists.get(target.id);
      if (pending) {
        await pending.catch(() => undefined);
      }

      const sequenceId =
        target.kind === 'document'
          ? await (async () => {
              const [updateStats, docRows] = await Promise.all([
                db
                  .select({ maxSeq: sql<number | null>`max(${yjsUpdates.id})` })
                  .from(yjsUpdates)
                  .where(eq(yjsUpdates.documentId, target.id)),
                db
                  .select({ lastCompactedSeq: documents.lastCompactedSeq })
                  .from(documents)
                  .where(eq(documents.id, target.id))
                  .limit(1),
              ]);
              return updateStats[0]?.maxSeq ?? docRows[0]?.lastCompactedSeq ?? 0;
            })()
          : await (async () => {
              const [updateStats, wbRows] = await Promise.all([
                db
                  .select({ maxSeq: sql<number | null>`max(${whiteboardYjsUpdates.id})` })
                  .from(whiteboardYjsUpdates)
                  .where(eq(whiteboardYjsUpdates.whiteboardId, target.id)),
                db
                  .select({ lastCompactedSeq: whiteboards.lastCompactedSeq })
                  .from(whiteboards)
                  .where(eq(whiteboards.id, target.id))
                  .limit(1),
              ]);
              return updateStats[0]?.maxSeq ?? wbRows[0]?.lastCompactedSeq ?? 0;
            })();

      const ack: ServerPersistedAckPayload = {
        type: 'server_persisted',
        documentId: target.id,
        sequenceId,
        stateVector: Array.from(Y.encodeStateVector(document)),
        persistedAt: new Date().toISOString(),
      };
      connection.sendStateless(JSON.stringify(ack));
    },

    async onStoreDocument({ document, documentName }) {
      const target = parseCollaborationTarget(documentName);
      if (!target) return;

      if (target.kind === 'document') {
        await compactDocumentUpdates(db, target.id, document, {
          minUpdates: compactionThreshold,
        });
        await maybeCreateAutoDocumentCheckpoint(db, target.id, document, autoCheckpointIntervalMs);
      } else {
        await compactWhiteboardUpdates(db, target.id, document, {
          minUpdates: compactionThreshold,
        });
        await maybeCreateAutoWhiteboardCheckpoint(
          db,
          target.id,
          document,
          autoCheckpointIntervalMs,
        );
      }
    },

    async onDisconnect({ documentName }) {
      if (hocuspocus.debouncer.isDebounced(documentName)) {
        await hocuspocus.debouncer.executeNow(documentName);
      }
    },
  });

  const wss = new WebSocketServer({ noServer: true });

  const upgradeHandler: CollaborationUpgradeHandler = (request, socket, head, auth) => {
    wss.handleUpgrade(request, socket, head, (ws) => {
      const clientConnection = hocuspocus.handleConnection(ws, request as unknown as Request, {
        auth,
      });

      ws.on('message', (data) => {
        const bytes =
          data instanceof Uint8Array
            ? data
            : Array.isArray(data)
              ? Buffer.concat(data)
              : new Uint8Array(data);
        clientConnection.handleMessage(bytes);
      });

      ws.on('close', (code, reason) => {
        clientConnection.handleClose({
          code,
          reason: reason.toString(),
        });
      });

      ws.on('pong', () => {
        clientConnection.touch();
      });

      ws.on('error', (err) => {
        logger.warn('Collaboration WebSocket error', { error: err.message });
      });
    });
  };

  return {
    hocuspocus,
    upgradeHandler,
    getLiveDoc(documentName: string) {
      return hocuspocus.documents.get(documentName);
    },
    async destroy() {
      hocuspocus.flushPendingStores();
      hocuspocus.closeConnections();
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    },
  };
}
