import * as Y from 'yjs';
import {
  getPageFragment,
  isStateVectorCovered,
  listPagesSnapshot,
  type DocumentSummary,
  type PdfAnnotationItem,
  type UserProfile,
  type WhiteboardSummary,
  type WorkspaceDetailResponse,
  type WorkspaceFileSummary,
  type WorkspaceSummary,
} from '@synapse/shared';

const DB_NAME = 'synapse-offline-v1';
const DB_VERSION = 4;

const STORE_PROFILE = 'profile';
const STORE_WORKSPACES = 'workspaces';
const STORE_WORKSPACE_DETAILS = 'workspaceDetails';
const STORE_DOCUMENTS = 'documents';
const STORE_WHITEBOARDS = 'whiteboards';
const STORE_DOC_SYNC_STATE = 'docSyncState';
const STORE_CONFLICT_COPIES = 'conflictCopies';
const STORE_FILES = 'files';
const STORE_CACHED_FILE_BLOBS = 'cachedFileBlobs';
const STORE_PDF_ANNOTATIONS = 'pdfAnnotations';

export interface DocumentSyncRecord {
  documentId: string;
  lastAckedStateVector: number[] | null;
  lastAckedSequenceId?: number | null;
  pendingLocalChanges: boolean;
  lastLocalEditAt: number | null;
  lastSyncedAt: number | null;
  pendingTitle?: string;
  editedPageIds?: string[];
}

export interface OfflineConflictCopy {
  id: string;
  documentId: string;
  documentTitle: string;
  workspaceId: string;
  reason: string;
  createdAt: string;
  stateUpdateBase64: string;
  pages: Array<{
    id: string;
    title: string;
    status: string;
    textContent: string;
  }>;
}

export interface StoragePersistenceStatus {
  supported: boolean;
  persisted: boolean;
  usageBytes: number | null;
  quotaBytes: number | null;
}

export interface OfflineCacheSummary {
  cachedWorkspaceCount: number;
  cachedDocumentCount: number;
  conflictCopyCount: number;
}

function openOfflineDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_PROFILE)) {
          db.createObjectStore(STORE_PROFILE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_WORKSPACES)) {
          db.createObjectStore(STORE_WORKSPACES, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_WORKSPACE_DETAILS)) {
          db.createObjectStore(STORE_WORKSPACE_DETAILS, { keyPath: 'workspaceId' });
        }
        if (!db.objectStoreNames.contains(STORE_DOCUMENTS)) {
          db.createObjectStore(STORE_DOCUMENTS, { keyPath: 'workspaceId' });
        }
        if (!db.objectStoreNames.contains(STORE_WHITEBOARDS)) {
          db.createObjectStore(STORE_WHITEBOARDS, { keyPath: 'workspaceId' });
        }
        if (!db.objectStoreNames.contains(STORE_DOC_SYNC_STATE)) {
          db.createObjectStore(STORE_DOC_SYNC_STATE, { keyPath: 'documentId' });
        }
        if (!db.objectStoreNames.contains(STORE_CONFLICT_COPIES)) {
          db.createObjectStore(STORE_CONFLICT_COPIES, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_FILES)) {
          db.createObjectStore(STORE_FILES, { keyPath: 'workspaceId' });
        }
        if (!db.objectStoreNames.contains(STORE_CACHED_FILE_BLOBS)) {
          db.createObjectStore(STORE_CACHED_FILE_BLOBS, { keyPath: 'fileId' });
        }
        if (!db.objectStoreNames.contains(STORE_PDF_ANNOTATIONS)) {
          db.createObjectStore(STORE_PDF_ANNOTATIONS, { keyPath: 'fileId' });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet<T>(storeName: string, key: IDBValidKey): Promise<T | null> {
  const db = await openOfflineDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function idbGetAll<T>(storeName: string): Promise<T[]> {
  const db = await openOfflineDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve((req.result as T[]) ?? []);
      req.onerror = () => resolve([]);
      tx.oncomplete = () => db.close();
    } catch {
      db.close();
      resolve([]);
    }
  });
}

async function idbPut<T>(storeName: string, value: T): Promise<void> {
  const db = await openOfflineDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function idbDelete(storeName: string, key: IDBValidKey): Promise<void> {
  const db = await openOfflineDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function idbClear(storeName: string): Promise<void> {
  const db = await openOfflineDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function saveCachedProfile(user: UserProfile): Promise<void> {
  await idbPut(STORE_PROFILE, { id: 'current', user, updatedAt: Date.now() });
}

export async function getCachedProfile(): Promise<UserProfile | null> {
  const row = await idbGet<{ id: string; user: UserProfile; updatedAt: number }>(
    STORE_PROFILE,
    'current',
  );
  return row?.user ?? null;
}

export async function clearCachedProfile(): Promise<void> {
  await idbDelete(STORE_PROFILE, 'current');
}

export async function saveCachedWorkspaces(workspaces: WorkspaceSummary[]): Promise<void> {
  await idbPut(STORE_WORKSPACES, { id: 'list', workspaces, updatedAt: Date.now() });
}

export async function getCachedWorkspaces(): Promise<WorkspaceSummary[]> {
  const row = await idbGet<{ id: string; workspaces: WorkspaceSummary[]; updatedAt: number }>(
    STORE_WORKSPACES,
    'list',
  );
  return row?.workspaces ?? [];
}

export async function saveCachedWorkspaceDetail(detail: WorkspaceDetailResponse): Promise<void> {
  await idbPut(STORE_WORKSPACE_DETAILS, {
    workspaceId: detail.workspace.id,
    detail,
    updatedAt: Date.now(),
  });
}

export async function getCachedWorkspaceDetail(
  workspaceId: string,
): Promise<WorkspaceDetailResponse | null> {
  const row = await idbGet<{
    workspaceId: string;
    detail: WorkspaceDetailResponse;
    updatedAt: number;
  }>(STORE_WORKSPACE_DETAILS, workspaceId);
  return row?.detail ?? null;
}

export async function saveCachedDocuments(
  workspaceId: string,
  documents: DocumentSummary[],
): Promise<void> {
  await idbPut(STORE_DOCUMENTS, { workspaceId, documents, updatedAt: Date.now() });
}

export async function getCachedDocuments(workspaceId: string): Promise<DocumentSummary[]> {
  const row = await idbGet<{
    workspaceId: string;
    documents: DocumentSummary[];
    updatedAt: number;
  }>(STORE_DOCUMENTS, workspaceId);
  return row?.documents ?? [];
}

export async function upsertCachedDocument(
  workspaceId: string,
  doc: DocumentSummary,
): Promise<void> {
  const current = await getCachedDocuments(workspaceId);
  const idx = current.findIndex((item) => item.id === doc.id);
  const next =
    idx >= 0 ? current.map((item) => (item.id === doc.id ? doc : item)) : [doc, ...current];
  await saveCachedDocuments(workspaceId, next);
}

export async function removeCachedDocument(workspaceId: string, documentId: string): Promise<void> {
  const current = await getCachedDocuments(workspaceId);
  await saveCachedDocuments(
    workspaceId,
    current.filter((item) => item.id !== documentId),
  );
}

export async function saveCachedWhiteboards(
  workspaceId: string,
  whiteboards: WhiteboardSummary[],
): Promise<void> {
  await idbPut(STORE_WHITEBOARDS, { workspaceId, whiteboards, updatedAt: Date.now() });
}

export async function getCachedWhiteboards(workspaceId: string): Promise<WhiteboardSummary[]> {
  const row = await idbGet<{
    workspaceId: string;
    whiteboards: WhiteboardSummary[];
    updatedAt: number;
  }>(STORE_WHITEBOARDS, workspaceId);
  return row?.whiteboards ?? [];
}

export async function upsertCachedWhiteboard(
  workspaceId: string,
  whiteboard: WhiteboardSummary,
): Promise<void> {
  const current = await getCachedWhiteboards(workspaceId);
  const idx = current.findIndex((item) => item.id === whiteboard.id);
  const next =
    idx >= 0
      ? current.map((item) => (item.id === whiteboard.id ? whiteboard : item))
      : [whiteboard, ...current];
  await saveCachedWhiteboards(workspaceId, next);
}

export async function removeCachedWhiteboard(
  workspaceId: string,
  whiteboardId: string,
): Promise<void> {
  const current = await getCachedWhiteboards(workspaceId);
  await saveCachedWhiteboards(
    workspaceId,
    current.filter((item) => item.id !== whiteboardId),
  );
}

export async function clearUserOfflineMetadata(): Promise<void> {
  await Promise.all([
    idbClear(STORE_PROFILE),
    idbClear(STORE_WORKSPACES),
    idbClear(STORE_WORKSPACE_DETAILS),
    idbClear(STORE_DOCUMENTS),
    idbClear(STORE_WHITEBOARDS),
  ]);
}

export async function getDocumentSyncRecord(
  documentId: string,
): Promise<DocumentSyncRecord | null> {
  return idbGet<DocumentSyncRecord>(STORE_DOC_SYNC_STATE, documentId);
}

export async function saveDocumentSyncRecord(record: DocumentSyncRecord): Promise<void> {
  await idbPut(STORE_DOC_SYNC_STATE, record);
}

export function hasUnsyncedLocalChanges(ydoc: Y.Doc, record: DocumentSyncRecord | null): boolean {
  if (!record) return false;
  if (record.pendingLocalChanges) return true;
  if (record.lastAckedStateVector && record.lastAckedStateVector.length > 0) {
    try {
      return !isStateVectorCovered(ydoc, record.lastAckedStateVector);
    } catch {
      return false;
    }
  }
  return false;
}

export async function markDocumentLocalEdit(
  documentId: string,
  pendingTitle?: string,
  editedPageId?: string,
): Promise<DocumentSyncRecord> {
  const existing = await getDocumentSyncRecord(documentId);
  const prevPages = existing?.editedPageIds ?? [];
  const nextPages =
    editedPageId && !prevPages.includes(editedPageId) ? [...prevPages, editedPageId] : prevPages;
  const next: DocumentSyncRecord = {
    documentId,
    lastAckedStateVector: existing?.lastAckedStateVector ?? null,
    lastAckedSequenceId: existing?.lastAckedSequenceId ?? null,
    pendingLocalChanges: true,
    lastLocalEditAt: Date.now(),
    lastSyncedAt: existing?.lastSyncedAt ?? null,
    pendingTitle: pendingTitle ?? existing?.pendingTitle,
    editedPageIds: nextPages,
  };
  await saveDocumentSyncRecord(next);
  return next;
}

export async function updateDocumentAckVector(
  documentId: string,
  stateVector: number[],
  sequenceId?: number | null,
): Promise<DocumentSyncRecord> {
  const existing = await getDocumentSyncRecord(documentId);
  const next: DocumentSyncRecord = {
    documentId,
    lastAckedStateVector: stateVector,
    lastAckedSequenceId: sequenceId ?? existing?.lastAckedSequenceId ?? null,
    pendingLocalChanges: existing?.pendingLocalChanges ?? true,
    lastLocalEditAt: existing?.lastLocalEditAt ?? null,
    lastSyncedAt: Date.now(),
    pendingTitle: existing?.pendingTitle,
    editedPageIds: existing?.editedPageIds ?? [],
  };
  await saveDocumentSyncRecord(next);
  return next;
}

export async function markDocumentSynced(
  documentId: string,
  ydoc: Y.Doc,
  ackedStateVector?: number[],
  sequenceId?: number | null,
): Promise<DocumentSyncRecord> {
  const stateVector = ackedStateVector ?? Array.from(Y.encodeStateVector(ydoc));
  const existing = await getDocumentSyncRecord(documentId);
  const next: DocumentSyncRecord = {
    documentId,
    lastAckedStateVector: stateVector,
    lastAckedSequenceId: sequenceId ?? existing?.lastAckedSequenceId ?? null,
    pendingLocalChanges: false,
    lastLocalEditAt: existing?.lastLocalEditAt ?? null,
    lastSyncedAt: Date.now(),
    pendingTitle: undefined,
    editedPageIds: [],
  };
  await saveDocumentSyncRecord(next);
  return next;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function extractXmlFragmentText(fragment: Y.XmlFragment): string {
  const parts: string[] = [];
  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText) => {
    if (node instanceof Y.XmlText) {
      const text = String(node.toString());
      if (text) parts.push(text);
      return;
    }
    const children = node.toArray();
    for (const child of children) {
      if (child instanceof Y.XmlText || child instanceof Y.XmlElement) {
        walk(child);
      }
    }
    if (node instanceof Y.XmlElement) {
      parts.push('\n');
    }
  };
  walk(fragment);
  return parts
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function createAndSaveConflictCopy(input: {
  documentId: string;
  documentTitle: string;
  workspaceId: string;
  reason: string;
  ydoc: Y.Doc;
}): Promise<OfflineConflictCopy> {
  const pages = listPagesSnapshot(input.ydoc).map((page) => ({
    id: page.id,
    title: page.title,
    status: page.status,
    textContent: extractXmlFragmentText(getPageFragment(input.ydoc, page.id)),
  }));

  const copy: OfflineConflictCopy = {
    id:
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `conflict-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    documentId: input.documentId,
    documentTitle: input.documentTitle,
    workspaceId: input.workspaceId,
    reason: input.reason,
    createdAt: new Date().toISOString(),
    stateUpdateBase64: uint8ToBase64(Y.encodeStateAsUpdate(input.ydoc)),
    pages,
  };

  await idbPut(STORE_CONFLICT_COPIES, copy);
  return copy;
}

export async function listConflictCopies(documentId?: string): Promise<OfflineConflictCopy[]> {
  const all = await idbGetAll<OfflineConflictCopy>(STORE_CONFLICT_COPIES);
  const filtered = documentId ? all.filter((c) => c.documentId === documentId) : all;
  return filtered.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function deleteConflictCopy(id: string): Promise<void> {
  await idbDelete(STORE_CONFLICT_COPIES, id);
}

export function downloadConflictCopy(copy: OfflineConflictCopy): void {
  const safeSlug =
    copy.documentTitle
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'document';
  const filename = `synapse-conflict-copy-${safeSlug}-${copy.createdAt.slice(0, 10)}.json`;
  const blob = new Blob([JSON.stringify(copy, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = window.document.createElement('a');
  a.href = url;
  a.download = filename;
  window.document.body.appendChild(a);
  a.click();
  window.document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function getStoragePersistenceStatus(): Promise<StoragePersistenceStatus> {
  if (typeof navigator === 'undefined' || !navigator.storage) {
    return {
      supported: false,
      persisted: false,
      usageBytes: null,
      quotaBytes: null,
    };
  }

  let persisted = false;
  let usageBytes: number | null = null;
  let quotaBytes: number | null = null;

  try {
    if (typeof navigator.storage.persisted === 'function') {
      persisted = await navigator.storage.persisted();
    }
  } catch {
    persisted = false;
  }

  try {
    if (typeof navigator.storage.estimate === 'function') {
      const estimate = await navigator.storage.estimate();
      usageBytes = typeof estimate.usage === 'number' ? estimate.usage : null;
      quotaBytes = typeof estimate.quota === 'number' ? estimate.quota : null;
    }
  } catch {
    usageBytes = null;
    quotaBytes = null;
  }

  return {
    supported: typeof navigator.storage.persist === 'function',
    persisted,
    usageBytes,
    quotaBytes,
  };
}

export async function requestStoragePersistence(): Promise<StoragePersistenceStatus> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.storage &&
    typeof navigator.storage.persist === 'function'
  ) {
    try {
      await navigator.storage.persist();
    } catch {
      // ignore permission denial
    }
  }
  return getStoragePersistenceStatus();
}

export async function getOfflineCacheSummary(): Promise<OfflineCacheSummary> {
  const [workspaces, docRows, conflicts] = await Promise.all([
    getCachedWorkspaces(),
    idbGetAll<{ workspaceId: string; documents: DocumentSummary[] }>(STORE_DOCUMENTS),
    listConflictCopies(),
  ]);

  const cachedDocumentCount = docRows.reduce(
    (sum, row) => sum + (Array.isArray(row.documents) ? row.documents.length : 0),
    0,
  );

  return {
    cachedWorkspaceCount: workspaces.length,
    cachedDocumentCount,
    conflictCopyCount: conflicts.length,
  };
}

// --- Phase 9: Workspace File Metadata & Selective Binary Offline Caching (DEC-004) ---

export interface CachedFileBinaryRecord {
  fileId: string;
  workspaceId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  data: ArrayBuffer;
  cachedAt: string;
}

export async function saveCachedWorkspaceFiles(
  workspaceId: string,
  files: WorkspaceFileSummary[],
): Promise<void> {
  await idbPut(STORE_FILES, {
    workspaceId,
    files,
    cachedAt: Date.now(),
  });
}

export async function getCachedWorkspaceFiles(
  workspaceId: string,
): Promise<WorkspaceFileSummary[]> {
  const row = await idbGet<{ workspaceId: string; files: WorkspaceFileSummary[] }>(
    STORE_FILES,
    workspaceId,
  );
  return row?.files ?? [];
}

export async function cacheFileBinaryOffline(
  file: WorkspaceFileSummary,
  blob: Blob,
): Promise<void> {
  const data = await blob.arrayBuffer();
  await idbPut<CachedFileBinaryRecord>(STORE_CACHED_FILE_BLOBS, {
    fileId: file.id,
    workspaceId: file.workspaceId,
    filename: file.filename,
    mimeType: file.mimeType,
    sizeBytes: data.byteLength,
    data,
    cachedAt: new Date().toISOString(),
  });
}

export async function getCachedFileBinaryOffline(
  fileId: string,
): Promise<{ blob: Blob; filename: string; mimeType: string } | null> {
  const record = await idbGet<CachedFileBinaryRecord>(STORE_CACHED_FILE_BLOBS, fileId);
  if (!record) return null;
  return {
    blob: new Blob([record.data], { type: record.mimeType }),
    filename: record.filename,
    mimeType: record.mimeType,
  };
}

export async function removeCachedFileBinaryOffline(fileId: string): Promise<void> {
  await idbDelete(STORE_CACHED_FILE_BLOBS, fileId);
}

export async function listCachedFileIds(): Promise<Set<string>> {
  const rows = await idbGetAll<CachedFileBinaryRecord>(STORE_CACHED_FILE_BLOBS);
  return new Set(rows.map((row) => row.fileId));
}

const DOC_ASSET_CACHE_PREFIX = 'doc-asset:';

export async function cacheDocumentAssetBlobOffline(
  assetUrl: string,
  workspaceId: string,
  mimeType: string,
  blob: Blob,
): Promise<void> {
  const data = await blob.arrayBuffer();
  const filename = assetUrl.split('/').pop() ?? 'asset';
  await idbPut<CachedFileBinaryRecord>(STORE_CACHED_FILE_BLOBS, {
    fileId: `${DOC_ASSET_CACHE_PREFIX}${assetUrl}`,
    workspaceId,
    filename,
    mimeType: mimeType || blob.type || 'application/octet-stream',
    sizeBytes: data.byteLength,
    data,
    cachedAt: new Date().toISOString(),
  });
}

export async function getCachedDocumentAssetBlobOffline(assetUrl: string): Promise<Blob | null> {
  const record = await idbGet<CachedFileBinaryRecord>(
    STORE_CACHED_FILE_BLOBS,
    `${DOC_ASSET_CACHE_PREFIX}${assetUrl}`,
  );
  if (!record) return null;
  return new Blob([record.data], { type: record.mimeType });
}

export async function saveCachedPdfAnnotations(
  fileId: string,
  annotations: PdfAnnotationItem[],
): Promise<void> {
  await idbPut(STORE_PDF_ANNOTATIONS, {
    fileId,
    annotations,
    cachedAt: Date.now(),
  });
}

export async function getCachedPdfAnnotations(fileId: string): Promise<PdfAnnotationItem[]> {
  const row = await idbGet<{ fileId: string; annotations: PdfAnnotationItem[] }>(
    STORE_PDF_ANNOTATIONS,
    fileId,
  );
  return row?.annotations ?? [];
}
