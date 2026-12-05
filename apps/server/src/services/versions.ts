import crypto from 'node:crypto';
import { and, asc, desc, eq, gt, lte, sql } from 'drizzle-orm';
import * as Y from 'yjs';
import {
  ensureInitialPage,
  getActiveShapeCount,
  getDocumentTitleFromCrdt,
  getWhiteboardTitleFromCrdt,
  HYDRATION_ORIGIN,
  listPagesSnapshot,
  restoreDocumentFromSnapshot,
  RESTORE_ORIGIN,
  restoreWhiteboardFromSnapshot,
  type RestoreVersionResponse,
  type VersionCheckpointType,
  type VersionSummary,
} from '@synapse/shared';
import type { Database } from '../db/index.js';
import {
  documents,
  documentVersions,
  users,
  whiteboards,
  whiteboardVersions,
  whiteboardYjsUpdates,
  yjsUpdates,
} from '../db/schema.js';
import { AppError } from '../middleware/errorHandler.js';

export const DEFAULT_AUTO_CHECKPOINT_INTERVAL_MS = 5 * 60 * 1000;

export interface LiveDocAccessor {
  getLiveDoc: (documentName: string) => Y.Doc | undefined;
}

function hashSnapshot(snapshot: Buffer): string {
  return crypto.createHash('sha256').update(snapshot).digest('hex');
}

function mapDocVersionRow(row: {
  id: string;
  documentId: string;
  versionNumber: number;
  checkpointType: VersionCheckpointType;
  label: string | null;
  title: string;
  pageCount: number;
  restoredFromVersionId: string | null;
  createdBy: string;
  createdByName?: string | null;
  createdAt: Date;
}): VersionSummary {
  return {
    id: row.id,
    resourceKind: 'document',
    resourceId: row.documentId,
    versionNumber: row.versionNumber,
    checkpointType: row.checkpointType,
    label: row.label,
    title: row.title,
    itemCount: row.pageCount,
    restoredFromVersionId: row.restoredFromVersionId,
    createdBy: row.createdBy,
    createdByName: row.createdByName ?? undefined,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapWbVersionRow(row: {
  id: string;
  whiteboardId: string;
  versionNumber: number;
  checkpointType: VersionCheckpointType;
  label: string | null;
  title: string;
  objectCount: number;
  restoredFromVersionId: string | null;
  createdBy: string;
  createdByName?: string | null;
  createdAt: Date;
}): VersionSummary {
  return {
    id: row.id,
    resourceKind: 'whiteboard',
    resourceId: row.whiteboardId,
    versionNumber: row.versionNumber,
    checkpointType: row.checkpointType,
    label: row.label,
    title: row.title,
    itemCount: row.objectCount,
    restoredFromVersionId: row.restoredFromVersionId,
    createdBy: row.createdBy,
    createdByName: row.createdByName ?? undefined,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function loadAuthoritativeDocumentYDoc(
  db: Database,
  workspaceId: string,
  documentId: string,
  liveAccessor?: LiveDocAccessor | null,
): Promise<{
  ydoc: Y.Doc;
  isLive: boolean;
  dbRow: { id: string; title: string; lastCompactedSeq: number; updatedBy: string };
}> {
  const rows = await db
    .select({
      id: documents.id,
      title: documents.title,
      yjsSnapshot: documents.yjsSnapshot,
      lastCompactedSeq: documents.lastCompactedSeq,
      updatedBy: documents.updatedBy,
    })
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.workspaceId, workspaceId)))
    .limit(1);

  const row = rows[0];
  if (!row) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found in this workspace.');
  }

  const liveDoc = liveAccessor?.getLiveDoc(`doc:${documentId}`);
  if (liveDoc) {
    return {
      ydoc: liveDoc,
      isLive: true,
      dbRow: {
        id: row.id,
        title: row.title,
        lastCompactedSeq: row.lastCompactedSeq,
        updatedBy: row.updatedBy,
      },
    };
  }

  const ydoc = new Y.Doc();
  if (row.yjsSnapshot && row.yjsSnapshot.byteLength > 0) {
    Y.applyUpdate(ydoc, new Uint8Array(row.yjsSnapshot), HYDRATION_ORIGIN);
  }

  const pendingUpdates = await db
    .select({ update: yjsUpdates.update })
    .from(yjsUpdates)
    .where(and(eq(yjsUpdates.documentId, documentId), gt(yjsUpdates.id, row.lastCompactedSeq)))
    .orderBy(asc(yjsUpdates.id));

  for (const entry of pendingUpdates) {
    if (entry.update && entry.update.byteLength > 0) {
      Y.applyUpdate(ydoc, new Uint8Array(entry.update), HYDRATION_ORIGIN);
    }
  }

  ensureInitialPage(ydoc, 'Page 1', HYDRATION_ORIGIN);

  return {
    ydoc,
    isLive: false,
    dbRow: {
      id: row.id,
      title: row.title,
      lastCompactedSeq: row.lastCompactedSeq,
      updatedBy: row.updatedBy,
    },
  };
}

export async function loadAuthoritativeWhiteboardYDoc(
  db: Database,
  workspaceId: string,
  whiteboardId: string,
  liveAccessor?: LiveDocAccessor | null,
): Promise<{
  ydoc: Y.Doc;
  isLive: boolean;
  dbRow: { id: string; title: string; lastCompactedSeq: number; updatedBy: string };
}> {
  const rows = await db
    .select({
      id: whiteboards.id,
      title: whiteboards.title,
      yjsSnapshot: whiteboards.yjsSnapshot,
      lastCompactedSeq: whiteboards.lastCompactedSeq,
      updatedBy: whiteboards.updatedBy,
    })
    .from(whiteboards)
    .where(and(eq(whiteboards.id, whiteboardId), eq(whiteboards.workspaceId, workspaceId)))
    .limit(1);

  const row = rows[0];
  if (!row) {
    throw new AppError(404, 'WHITEBOARD_NOT_FOUND', 'Whiteboard not found in this workspace.');
  }

  const liveDoc = liveAccessor?.getLiveDoc(`wb:${whiteboardId}`);
  if (liveDoc) {
    return {
      ydoc: liveDoc,
      isLive: true,
      dbRow: {
        id: row.id,
        title: row.title,
        lastCompactedSeq: row.lastCompactedSeq,
        updatedBy: row.updatedBy,
      },
    };
  }

  const ydoc = new Y.Doc();
  if (row.yjsSnapshot && row.yjsSnapshot.byteLength > 0) {
    Y.applyUpdate(ydoc, new Uint8Array(row.yjsSnapshot), HYDRATION_ORIGIN);
  }

  const pendingUpdates = await db
    .select({ update: whiteboardYjsUpdates.update })
    .from(whiteboardYjsUpdates)
    .where(
      and(
        eq(whiteboardYjsUpdates.whiteboardId, whiteboardId),
        gt(whiteboardYjsUpdates.id, row.lastCompactedSeq),
      ),
    )
    .orderBy(asc(whiteboardYjsUpdates.id));

  for (const entry of pendingUpdates) {
    if (entry.update && entry.update.byteLength > 0) {
      Y.applyUpdate(ydoc, new Uint8Array(entry.update), HYDRATION_ORIGIN);
    }
  }

  return {
    ydoc,
    isLive: false,
    dbRow: {
      id: row.id,
      title: row.title,
      lastCompactedSeq: row.lastCompactedSeq,
      updatedBy: row.updatedBy,
    },
  };
}

export async function createDocumentVersionSnapshot(
  db: Database,
  input: {
    documentId: string;
    ydoc: Y.Doc;
    createdBy: string;
    createdByName?: string;
    checkpointType: VersionCheckpointType;
    label?: string | null;
    restoredFromVersionId?: string | null;
    fallbackTitle?: string;
  },
): Promise<VersionSummary> {
  const snapshot = Buffer.from(Y.encodeStateAsUpdate(input.ydoc));
  const snapshotHash = hashSnapshot(snapshot);
  const titleFromCrdt = getDocumentTitleFromCrdt(input.ydoc);
  const title =
    titleFromCrdt === 'Untitled Document' && input.fallbackTitle
      ? input.fallbackTitle
      : titleFromCrdt;
  const activePages = listPagesSnapshot(input.ydoc).filter((p) => p.status === 'active');
  const pageCount = Math.max(1, activePages.length);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const inserted = await db.transaction(async (tx) => {
        const stats = await tx
          .select({ maxVer: sql<number>`coalesce(max(${documentVersions.versionNumber}), 0)::int` })
          .from(documentVersions)
          .where(eq(documentVersions.documentId, input.documentId));

        const nextVersion = (stats[0]?.maxVer ?? 0) + 1;
        const [row] = await tx
          .insert(documentVersions)
          .values({
            documentId: input.documentId,
            versionNumber: nextVersion,
            checkpointType: input.checkpointType,
            label: input.label ?? null,
            title,
            pageCount,
            yjsSnapshot: snapshot,
            snapshotHash,
            restoredFromVersionId: input.restoredFromVersionId ?? null,
            createdBy: input.createdBy,
          })
          .returning();
        return row;
      });

      if (inserted) {
        return mapDocVersionRow({
          ...inserted,
          createdByName: input.createdByName,
        });
      }
    } catch (err) {
      const pgCode = (err as { code?: string }).code;
      if (pgCode === '23505' && attempt < 2) {
        continue;
      }
      throw err;
    }
  }

  throw new AppError(500, 'VERSION_CREATE_FAILED', 'Failed to create document version snapshot.');
}

export async function createWhiteboardVersionSnapshot(
  db: Database,
  input: {
    whiteboardId: string;
    ydoc: Y.Doc;
    createdBy: string;
    createdByName?: string;
    checkpointType: VersionCheckpointType;
    label?: string | null;
    restoredFromVersionId?: string | null;
    fallbackTitle?: string;
  },
): Promise<VersionSummary> {
  const snapshot = Buffer.from(Y.encodeStateAsUpdate(input.ydoc));
  const snapshotHash = hashSnapshot(snapshot);
  const titleFromCrdt = getWhiteboardTitleFromCrdt(input.ydoc);
  const title =
    titleFromCrdt === 'Untitled Whiteboard' && input.fallbackTitle
      ? input.fallbackTitle
      : titleFromCrdt;
  const objectCount = getActiveShapeCount(input.ydoc);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const inserted = await db.transaction(async (tx) => {
        const stats = await tx
          .select({
            maxVer: sql<number>`coalesce(max(${whiteboardVersions.versionNumber}), 0)::int`,
          })
          .from(whiteboardVersions)
          .where(eq(whiteboardVersions.whiteboardId, input.whiteboardId));

        const nextVersion = (stats[0]?.maxVer ?? 0) + 1;
        const [row] = await tx
          .insert(whiteboardVersions)
          .values({
            whiteboardId: input.whiteboardId,
            versionNumber: nextVersion,
            checkpointType: input.checkpointType,
            label: input.label ?? null,
            title,
            objectCount,
            yjsSnapshot: snapshot,
            snapshotHash,
            restoredFromVersionId: input.restoredFromVersionId ?? null,
            createdBy: input.createdBy,
          })
          .returning();
        return row;
      });

      if (inserted) {
        return mapWbVersionRow({
          ...inserted,
          createdByName: input.createdByName,
        });
      }
    } catch (err) {
      const pgCode = (err as { code?: string }).code;
      if (pgCode === '23505' && attempt < 2) {
        continue;
      }
      throw err;
    }
  }

  throw new AppError(500, 'VERSION_CREATE_FAILED', 'Failed to create whiteboard version snapshot.');
}

export async function maybeCreateAutoDocumentCheckpoint(
  db: Database,
  documentId: string,
  ydoc: Y.Doc,
  minIntervalMs = DEFAULT_AUTO_CHECKPOINT_INTERVAL_MS,
): Promise<VersionSummary | null> {
  const snapshot = Buffer.from(Y.encodeStateAsUpdate(ydoc));
  const currentHash = hashSnapshot(snapshot);

  const [latestRows, docRows] = await Promise.all([
    db
      .select({
        snapshotHash: documentVersions.snapshotHash,
        createdAt: documentVersions.createdAt,
      })
      .from(documentVersions)
      .where(eq(documentVersions.documentId, documentId))
      .orderBy(desc(documentVersions.versionNumber))
      .limit(1),
    db
      .select({
        updatedBy: documents.updatedBy,
        title: documents.title,
      })
      .from(documents)
      .where(eq(documents.id, documentId))
      .limit(1),
  ]);

  const docRow = docRows[0];
  if (!docRow) return null;

  const latest = latestRows[0];
  if (latest) {
    if (latest.snapshotHash === currentHash) {
      return null;
    }
    if (Date.now() - latest.createdAt.getTime() < minIntervalMs) {
      return null;
    }
  }

  return createDocumentVersionSnapshot(db, {
    documentId,
    ydoc,
    createdBy: docRow.updatedBy,
    checkpointType: 'auto',
    label: latest ? 'Auto checkpoint' : 'Initial version',
    fallbackTitle: docRow.title,
  });
}

export async function maybeCreateAutoWhiteboardCheckpoint(
  db: Database,
  whiteboardId: string,
  ydoc: Y.Doc,
  minIntervalMs = DEFAULT_AUTO_CHECKPOINT_INTERVAL_MS,
): Promise<VersionSummary | null> {
  const snapshot = Buffer.from(Y.encodeStateAsUpdate(ydoc));
  const currentHash = hashSnapshot(snapshot);

  const [latestRows, wbRows] = await Promise.all([
    db
      .select({
        snapshotHash: whiteboardVersions.snapshotHash,
        createdAt: whiteboardVersions.createdAt,
      })
      .from(whiteboardVersions)
      .where(eq(whiteboardVersions.whiteboardId, whiteboardId))
      .orderBy(desc(whiteboardVersions.versionNumber))
      .limit(1),
    db
      .select({
        updatedBy: whiteboards.updatedBy,
        title: whiteboards.title,
      })
      .from(whiteboards)
      .where(eq(whiteboards.id, whiteboardId))
      .limit(1),
  ]);

  const wbRow = wbRows[0];
  if (!wbRow) return null;

  const latest = latestRows[0];
  if (latest) {
    if (latest.snapshotHash === currentHash) {
      return null;
    }
    if (Date.now() - latest.createdAt.getTime() < minIntervalMs) {
      return null;
    }
  }

  return createWhiteboardVersionSnapshot(db, {
    whiteboardId,
    ydoc,
    createdBy: wbRow.updatedBy,
    checkpointType: 'auto',
    label: latest ? 'Auto checkpoint' : 'Initial version',
    fallbackTitle: wbRow.title,
  });
}

export async function listDocumentVersions(
  db: Database,
  workspaceId: string,
  documentId: string,
): Promise<VersionSummary[]> {
  const docExists = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.workspaceId, workspaceId)))
    .limit(1);

  if (!docExists[0]) {
    throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found in this workspace.');
  }

  const rows = await db
    .select({
      id: documentVersions.id,
      documentId: documentVersions.documentId,
      versionNumber: documentVersions.versionNumber,
      checkpointType: documentVersions.checkpointType,
      label: documentVersions.label,
      title: documentVersions.title,
      pageCount: documentVersions.pageCount,
      restoredFromVersionId: documentVersions.restoredFromVersionId,
      createdBy: documentVersions.createdBy,
      createdByName: users.displayName,
      createdAt: documentVersions.createdAt,
    })
    .from(documentVersions)
    .leftJoin(users, eq(documentVersions.createdBy, users.id))
    .where(eq(documentVersions.documentId, documentId))
    .orderBy(desc(documentVersions.versionNumber));

  return rows.map(mapDocVersionRow);
}

export async function getDocumentVersionDetail(
  db: Database,
  workspaceId: string,
  documentId: string,
  versionId: string,
): Promise<{ version: VersionSummary; snapshotBase64: string }> {
  const rows = await db
    .select({
      id: documentVersions.id,
      documentId: documentVersions.documentId,
      versionNumber: documentVersions.versionNumber,
      checkpointType: documentVersions.checkpointType,
      label: documentVersions.label,
      title: documentVersions.title,
      pageCount: documentVersions.pageCount,
      yjsSnapshot: documentVersions.yjsSnapshot,
      restoredFromVersionId: documentVersions.restoredFromVersionId,
      createdBy: documentVersions.createdBy,
      createdByName: users.displayName,
      createdAt: documentVersions.createdAt,
    })
    .from(documentVersions)
    .innerJoin(documents, eq(documentVersions.documentId, documents.id))
    .leftJoin(users, eq(documentVersions.createdBy, users.id))
    .where(
      and(
        eq(documentVersions.id, versionId),
        eq(documentVersions.documentId, documentId),
        eq(documents.workspaceId, workspaceId),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row) {
    throw new AppError(404, 'VERSION_NOT_FOUND', 'Document version snapshot not found.');
  }

  return {
    version: mapDocVersionRow(row),
    snapshotBase64: row.yjsSnapshot.toString('base64'),
  };
}

export async function restoreDocumentVersion(
  db: Database,
  input: {
    workspaceId: string;
    documentId: string;
    versionId: string;
    userId: string;
    userDisplayName?: string;
    liveAccessor?: LiveDocAccessor | null;
  },
): Promise<RestoreVersionResponse> {
  const targetRows = await db
    .select({
      id: documentVersions.id,
      versionNumber: documentVersions.versionNumber,
      yjsSnapshot: documentVersions.yjsSnapshot,
    })
    .from(documentVersions)
    .innerJoin(documents, eq(documentVersions.documentId, documents.id))
    .where(
      and(
        eq(documentVersions.id, input.versionId),
        eq(documentVersions.documentId, input.documentId),
        eq(documents.workspaceId, input.workspaceId),
      ),
    )
    .limit(1);

  const target = targetRows[0];
  if (!target) {
    throw new AppError(404, 'VERSION_NOT_FOUND', 'Document version snapshot not found.');
  }

  const { ydoc, isLive, dbRow } = await loadAuthoritativeDocumentYDoc(
    db,
    input.workspaceId,
    input.documentId,
    input.liveAccessor,
  );

  try {
    // Preserve any un-checkpointed live changes before applying restore
    const currentSnapshot = Buffer.from(Y.encodeStateAsUpdate(ydoc));
    const currentHash = hashSnapshot(currentSnapshot);

    const latestRows = await db
      .select({ snapshotHash: documentVersions.snapshotHash })
      .from(documentVersions)
      .where(eq(documentVersions.documentId, input.documentId))
      .orderBy(desc(documentVersions.versionNumber))
      .limit(1);

    let preRestoreVersion: VersionSummary | undefined;
    if (!latestRows[0] || latestRows[0].snapshotHash !== currentHash) {
      preRestoreVersion = await createDocumentVersionSnapshot(db, {
        documentId: input.documentId,
        ydoc,
        createdBy: input.userId,
        createdByName: input.userDisplayName,
        checkpointType: 'auto',
        label: 'Auto checkpoint before restore',
        fallbackTitle: dbRow.title,
      });
    }

    // Apply target snapshot to live Y.Doc (broadcasts to connected clients if live)
    restoreDocumentFromSnapshot(ydoc, new Uint8Array(target.yjsSnapshot), RESTORE_ORIGIN);

    const restoredTitle = getDocumentTitleFromCrdt(ydoc);
    const activePages = listPagesSnapshot(ydoc).filter((p) => p.status === 'active');
    const restoredPageCount = Math.max(1, activePages.length);
    const restoredSnapshot = Buffer.from(Y.encodeStateAsUpdate(ydoc));

    if (isLive) {
      await db
        .update(documents)
        .set({
          yjsSnapshot: restoredSnapshot,
          title: restoredTitle,
          pageCount: restoredPageCount,
          updatedBy: input.userId,
          updatedAt: new Date(),
        })
        .where(eq(documents.id, input.documentId));
    } else {
      await db.transaction(async (tx) => {
        const stats = await tx
          .select({ maxSeq: sql<number | null>`max(${yjsUpdates.id})` })
          .from(yjsUpdates)
          .where(eq(yjsUpdates.documentId, input.documentId));
        const maxSeq = stats[0]?.maxSeq ?? null;

        await tx
          .update(documents)
          .set({
            yjsSnapshot: restoredSnapshot,
            title: restoredTitle,
            pageCount: restoredPageCount,
            updatedBy: input.userId,
            updatedAt: new Date(),
            ...(maxSeq !== null ? { lastCompactedSeq: maxSeq } : {}),
          })
          .where(eq(documents.id, input.documentId));

        if (maxSeq !== null) {
          await tx
            .delete(yjsUpdates)
            .where(and(eq(yjsUpdates.documentId, input.documentId), lte(yjsUpdates.id, maxSeq)));
        }
      });
    }

    const version = await createDocumentVersionSnapshot(db, {
      documentId: input.documentId,
      ydoc,
      createdBy: input.userId,
      createdByName: input.userDisplayName,
      checkpointType: 'restore',
      label: `Restored from v${target.versionNumber}`,
      restoredFromVersionId: target.id,
      fallbackTitle: restoredTitle,
    });

    return {
      version,
      ...(preRestoreVersion ? { preRestoreVersion } : {}),
      title: restoredTitle,
      itemCount: restoredPageCount,
    };
  } finally {
    if (!isLive) {
      ydoc.destroy();
    }
  }
}

export async function listWhiteboardVersions(
  db: Database,
  workspaceId: string,
  whiteboardId: string,
): Promise<VersionSummary[]> {
  const wbExists = await db
    .select({ id: whiteboards.id })
    .from(whiteboards)
    .where(and(eq(whiteboards.id, whiteboardId), eq(whiteboards.workspaceId, workspaceId)))
    .limit(1);

  if (!wbExists[0]) {
    throw new AppError(404, 'WHITEBOARD_NOT_FOUND', 'Whiteboard not found in this workspace.');
  }

  const rows = await db
    .select({
      id: whiteboardVersions.id,
      whiteboardId: whiteboardVersions.whiteboardId,
      versionNumber: whiteboardVersions.versionNumber,
      checkpointType: whiteboardVersions.checkpointType,
      label: whiteboardVersions.label,
      title: whiteboardVersions.title,
      objectCount: whiteboardVersions.objectCount,
      restoredFromVersionId: whiteboardVersions.restoredFromVersionId,
      createdBy: whiteboardVersions.createdBy,
      createdByName: users.displayName,
      createdAt: whiteboardVersions.createdAt,
    })
    .from(whiteboardVersions)
    .leftJoin(users, eq(whiteboardVersions.createdBy, users.id))
    .where(eq(whiteboardVersions.whiteboardId, whiteboardId))
    .orderBy(desc(whiteboardVersions.versionNumber));

  return rows.map(mapWbVersionRow);
}

export async function getWhiteboardVersionDetail(
  db: Database,
  workspaceId: string,
  whiteboardId: string,
  versionId: string,
): Promise<{ version: VersionSummary; snapshotBase64: string }> {
  const rows = await db
    .select({
      id: whiteboardVersions.id,
      whiteboardId: whiteboardVersions.whiteboardId,
      versionNumber: whiteboardVersions.versionNumber,
      checkpointType: whiteboardVersions.checkpointType,
      label: whiteboardVersions.label,
      title: whiteboardVersions.title,
      objectCount: whiteboardVersions.objectCount,
      yjsSnapshot: whiteboardVersions.yjsSnapshot,
      restoredFromVersionId: whiteboardVersions.restoredFromVersionId,
      createdBy: whiteboardVersions.createdBy,
      createdByName: users.displayName,
      createdAt: whiteboardVersions.createdAt,
    })
    .from(whiteboardVersions)
    .innerJoin(whiteboards, eq(whiteboardVersions.whiteboardId, whiteboards.id))
    .leftJoin(users, eq(whiteboardVersions.createdBy, users.id))
    .where(
      and(
        eq(whiteboardVersions.id, versionId),
        eq(whiteboardVersions.whiteboardId, whiteboardId),
        eq(whiteboards.workspaceId, workspaceId),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row) {
    throw new AppError(404, 'VERSION_NOT_FOUND', 'Whiteboard version snapshot not found.');
  }

  return {
    version: mapWbVersionRow(row),
    snapshotBase64: row.yjsSnapshot.toString('base64'),
  };
}

export async function restoreWhiteboardVersion(
  db: Database,
  input: {
    workspaceId: string;
    whiteboardId: string;
    versionId: string;
    userId: string;
    userDisplayName?: string;
    liveAccessor?: LiveDocAccessor | null;
  },
): Promise<RestoreVersionResponse> {
  const targetRows = await db
    .select({
      id: whiteboardVersions.id,
      versionNumber: whiteboardVersions.versionNumber,
      yjsSnapshot: whiteboardVersions.yjsSnapshot,
    })
    .from(whiteboardVersions)
    .innerJoin(whiteboards, eq(whiteboardVersions.whiteboardId, whiteboards.id))
    .where(
      and(
        eq(whiteboardVersions.id, input.versionId),
        eq(whiteboardVersions.whiteboardId, input.whiteboardId),
        eq(whiteboards.workspaceId, input.workspaceId),
      ),
    )
    .limit(1);

  const target = targetRows[0];
  if (!target) {
    throw new AppError(404, 'VERSION_NOT_FOUND', 'Whiteboard version snapshot not found.');
  }

  const { ydoc, isLive, dbRow } = await loadAuthoritativeWhiteboardYDoc(
    db,
    input.workspaceId,
    input.whiteboardId,
    input.liveAccessor,
  );

  try {
    const currentSnapshot = Buffer.from(Y.encodeStateAsUpdate(ydoc));
    const currentHash = hashSnapshot(currentSnapshot);

    const latestRows = await db
      .select({ snapshotHash: whiteboardVersions.snapshotHash })
      .from(whiteboardVersions)
      .where(eq(whiteboardVersions.whiteboardId, input.whiteboardId))
      .orderBy(desc(whiteboardVersions.versionNumber))
      .limit(1);

    let preRestoreVersion: VersionSummary | undefined;
    if (!latestRows[0] || latestRows[0].snapshotHash !== currentHash) {
      preRestoreVersion = await createWhiteboardVersionSnapshot(db, {
        whiteboardId: input.whiteboardId,
        ydoc,
        createdBy: input.userId,
        createdByName: input.userDisplayName,
        checkpointType: 'auto',
        label: 'Auto checkpoint before restore',
        fallbackTitle: dbRow.title,
      });
    }

    restoreWhiteboardFromSnapshot(ydoc, new Uint8Array(target.yjsSnapshot), RESTORE_ORIGIN);

    const restoredTitle = getWhiteboardTitleFromCrdt(ydoc);
    const restoredObjectCount = getActiveShapeCount(ydoc);
    const restoredSnapshot = Buffer.from(Y.encodeStateAsUpdate(ydoc));

    if (isLive) {
      await db
        .update(whiteboards)
        .set({
          yjsSnapshot: restoredSnapshot,
          title: restoredTitle,
          objectCount: restoredObjectCount,
          updatedBy: input.userId,
          updatedAt: new Date(),
        })
        .where(eq(whiteboards.id, input.whiteboardId));
    } else {
      await db.transaction(async (tx) => {
        const stats = await tx
          .select({ maxSeq: sql<number | null>`max(${whiteboardYjsUpdates.id})` })
          .from(whiteboardYjsUpdates)
          .where(eq(whiteboardYjsUpdates.whiteboardId, input.whiteboardId));
        const maxSeq = stats[0]?.maxSeq ?? null;

        await tx
          .update(whiteboards)
          .set({
            yjsSnapshot: restoredSnapshot,
            title: restoredTitle,
            objectCount: restoredObjectCount,
            updatedBy: input.userId,
            updatedAt: new Date(),
            ...(maxSeq !== null ? { lastCompactedSeq: maxSeq } : {}),
          })
          .where(eq(whiteboards.id, input.whiteboardId));

        if (maxSeq !== null) {
          await tx
            .delete(whiteboardYjsUpdates)
            .where(
              and(
                eq(whiteboardYjsUpdates.whiteboardId, input.whiteboardId),
                lte(whiteboardYjsUpdates.id, maxSeq),
              ),
            );
        }
      });
    }

    const version = await createWhiteboardVersionSnapshot(db, {
      whiteboardId: input.whiteboardId,
      ydoc,
      createdBy: input.userId,
      createdByName: input.userDisplayName,
      checkpointType: 'restore',
      label: `Restored from v${target.versionNumber}`,
      restoredFromVersionId: target.id,
      fallbackTitle: restoredTitle,
    });

    return {
      version,
      ...(preRestoreVersion ? { preRestoreVersion } : {}),
      title: restoredTitle,
      itemCount: restoredObjectCount,
    };
  } finally {
    if (!isLive) {
      ydoc.destroy();
    }
  }
}
