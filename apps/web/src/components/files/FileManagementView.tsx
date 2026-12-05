import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  Download,
  Eye,
  FileInput,
  FileText,
  FolderOpen,
  HardDriveDownload,
  Info,
  Trash2,
  Upload,
  WifiOff,
} from 'lucide-react';
import {
  CONVERSION_LIMITATIONS,
  formatFileSize,
  hasWorkspacePermission,
  MAX_FILE_UPLOAD_BYTES,
  OFFLINE_BINARY_PLACEHOLDER,
  type DocumentSummary,
  type SyncStatus,
  type WorkspaceFileSummary,
  type WorkspaceSummary,
} from '@synapse/shared';
import {
  ApiClientError,
  deleteWorkspaceFile,
  downloadWorkspaceFileBlob,
  importDocumentFromFile,
  listPdfAnnotations,
  listWorkspaceFiles,
  syncStatusFromError,
  uploadWorkspaceFile,
} from '../../lib/api';
import {
  cacheFileBinaryOffline,
  getCachedFileBinaryOffline,
  getCachedWorkspaceFiles,
  listCachedFileIds,
  removeCachedFileBinaryOffline,
  saveCachedPdfAnnotations,
  saveCachedWorkspaceFiles,
} from '../../lib/offlineStore';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { ErrorBanner } from '../ui/ErrorBanner';
const PdfViewerView = lazy(() =>
  import('./PdfViewerView').then((mod) => ({ default: mod.PdfViewerView })),
);

export interface FileManagementViewProps {
  workspace: WorkspaceSummary;
  isOffline?: boolean;
  onOpenImportedDocument: (document: DocumentSummary) => void;
  onSyncState: (status: SyncStatus) => void;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = window.document.createElement('a');
  a.href = url;
  a.download = filename;
  window.document.body.appendChild(a);
  a.click();
  window.document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function FileManagementView({
  workspace,
  isOffline = false,
  onOpenImportedDocument,
  onSyncState,
}: FileManagementViewProps) {
  const [files, setFiles] = useState<WorkspaceFileSummary[]>([]);
  const [cachedIds, setCachedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [showingCachedOffline, setShowingCachedOffline] = useState(false);
  const [prevIsOffline, setPrevIsOffline] = useState(isOffline);
  if (isOffline !== prevIsOffline) {
    setPrevIsOffline(isOffline);
    if (!isOffline) {
      setShowingCachedOffline(false);
    }
  }
  const [error, setError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [showLimitations, setShowLimitations] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [cachingFileId, setCachingFileId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [activePdf, setActivePdf] = useState<WorkspaceFileSummary | null>(null);

  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const canEdit = hasWorkspacePermission(workspace.role, 'canEdit');
  const offlineLocked = isOffline || showingCachedOffline;

  const refreshCachedIds = useCallback(async () => {
    const ids = await listCachedFileIds();
    setCachedIds(ids);
  }, []);

  const loadFiles = useCallback(async () => {
    setLoading(true);
    setError(null);
    onSyncState('syncing');
    try {
      const [list, ids] = await Promise.all([
        listWorkspaceFiles(workspace.id),
        listCachedFileIds(),
      ]);
      setFiles(list);
      setCachedIds(ids);
      setShowingCachedOffline(false);
      await saveCachedWorkspaceFiles(workspace.id, list);
      onSyncState('synchronized');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
        onSyncState(syncStatusFromError(err));
      } else {
        const [cachedList, ids] = await Promise.all([
          getCachedWorkspaceFiles(workspace.id),
          listCachedFileIds(),
        ]);
        setFiles(cachedList);
        setCachedIds(ids);
        setShowingCachedOffline(true);
        setError(null);
        onSyncState('offline');
      }
    } finally {
      setLoading(false);
    }
  }, [workspace.id, onSyncState]);

  useEffect(() => {
    const controller = new AbortController();
    if (isOffline) {
      Promise.all([getCachedWorkspaceFiles(workspace.id), listCachedFileIds()])
        .then(([cachedList, ids]) => {
          if (controller.signal.aborted) return;
          setFiles(cachedList);
          setCachedIds(ids);
          setShowingCachedOffline(true);
          setError(null);
          onSyncState('offline');
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setLoading(false);
          }
        });
      return () => controller.abort();
    }

    Promise.all([listWorkspaceFiles(workspace.id, controller.signal), listCachedFileIds()])
      .then(async ([list, ids]) => {
        if (controller.signal.aborted) return;
        setFiles(list);
        setCachedIds(ids);
        setShowingCachedOffline(false);
        setError(null);
        await saveCachedWorkspaceFiles(workspace.id, list);
        onSyncState('synchronized');
      })
      .catch(async (err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiClientError) {
          setError(err.message);
          onSyncState(syncStatusFromError(err));
        } else {
          const [cachedList, ids] = await Promise.all([
            getCachedWorkspaceFiles(workspace.id),
            listCachedFileIds(),
          ]);
          if (controller.signal.aborted) return;
          setFiles(cachedList);
          setCachedIds(ids);
          setShowingCachedOffline(true);
          setError(null);
          onSyncState('offline');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [workspace.id, isOffline, onSyncState]);

  const handleUploadChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !canEdit || uploading) return;
    if (offlineLocked) {
      setError('Connect to the server to upload files.');
      return;
    }

    setUploading(true);
    setError(null);
    setStatusNotice(null);
    onSyncState('syncing');
    try {
      const created = await uploadWorkspaceFile(workspace.id, file);
      setFiles((prev) => {
        const next = [created, ...prev];
        void saveCachedWorkspaceFiles(workspace.id, next);
        return next;
      });
      setStatusNotice(`Uploaded "${created.filename}" (${formatFileSize(created.sizeBytes)}).`);
      onSyncState('synchronized');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload file.');
      onSyncState(syncStatusFromError(err));
    } finally {
      setUploading(false);
    }
  };

  const handleImportFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !canEdit) return;
    if (offlineLocked) {
      setError('Connect to the server to import files into documents.');
      return;
    }

    setImporting(true);
    setError(null);
    setStatusNotice(null);
    onSyncState('syncing');
    try {
      const result = await importDocumentFromFile(workspace.id, { file });
      onSyncState('synchronized');
      onOpenImportedDocument(result.document);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import file into document.');
      onSyncState(syncStatusFromError(err));
    } finally {
      setImporting(false);
    }
  };

  const handleImportExistingFile = async (file: WorkspaceFileSummary) => {
    if (!canEdit || offlineLocked) return;
    setImporting(true);
    setError(null);
    setStatusNotice(null);
    onSyncState('syncing');
    try {
      const result = await importDocumentFromFile(workspace.id, { fileId: file.id });
      onSyncState('synchronized');
      onOpenImportedDocument(result.document);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import file into document.');
      onSyncState(syncStatusFromError(err));
    } finally {
      setImporting(false);
    }
  };

  const handleDownload = async (file: WorkspaceFileSummary) => {
    setError(null);
    try {
      if (offlineLocked) {
        const cached = await getCachedFileBinaryOffline(file.id);
        if (!cached) {
          setError(OFFLINE_BINARY_PLACEHOLDER);
          return;
        }
        triggerBlobDownload(cached.blob, file.filename);
        return;
      }

      const { blob } = await downloadWorkspaceFileBlob(workspace.id, file.id);
      triggerBlobDownload(blob, file.filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download file.');
    }
  };

  const handleToggleOfflineCache = async (file: WorkspaceFileSummary) => {
    const isCached = cachedIds.has(file.id);
    setError(null);
    setCachingFileId(file.id);
    try {
      if (isCached) {
        await removeCachedFileBinaryOffline(file.id);
        await refreshCachedIds();
        setStatusNotice(`Removed "${file.filename}" from offline cache.`);
      } else {
        if (offlineLocked) {
          setError('Connect to the server to cache this file for offline use.');
          return;
        }
        const { blob } = await downloadWorkspaceFileBlob(workspace.id, file.id);
        await cacheFileBinaryOffline(file, blob);
        if (file.format === 'pdf') {
          await listPdfAnnotations(workspace.id, file.id)
            .then((anns) => saveCachedPdfAnnotations(file.id, anns))
            .catch(() => undefined);
        }
        await refreshCachedIds();
        setStatusNotice(`Cached "${file.filename}" for offline viewing and download.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update offline cache.');
    } finally {
      setCachingFileId(null);
    }
  };

  const handleDelete = async (file: WorkspaceFileSummary) => {
    if (!canEdit || offlineLocked || deletingId) return;
    setDeletingId(file.id);
    setError(null);
    setStatusNotice(null);
    onSyncState('syncing');
    try {
      await deleteWorkspaceFile(workspace.id, file.id);
      await removeCachedFileBinaryOffline(file.id);
      await refreshCachedIds();
      setFiles((prev) => {
        const next = prev.filter((f) => f.id !== file.id);
        void saveCachedWorkspaceFiles(workspace.id, next);
        return next;
      });
      onSyncState('synchronized');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete file.');
      onSyncState(syncStatusFromError(err));
    } finally {
      setDeletingId(null);
    }
  };

  if (activePdf) {
    return (
      <Suspense
        fallback={
          <div
            className="mx-auto max-w-[1160px] space-y-4"
            aria-busy="true"
            aria-label="Loading PDF viewer"
          >
            <div className="h-10 w-64 animate-pulse rounded-[6px] bg-stone" />
            <div className="h-[480px] animate-pulse rounded-[8px] bg-stone" />
          </div>
        }
      >
        <PdfViewerView
          workspaceId={workspace.id}
          file={activePdf}
          role={workspace.role}
          isOffline={offlineLocked}
          onBack={() => {
            setActivePdf(null);
            if (!isOffline) {
              void loadFiles();
            }
          }}
          onSyncState={onSyncState}
        />
      </Suspense>
    );
  }

  return (
    <div className="mx-auto max-w-[1040px] space-y-6">
      {/* Header */}
      <section className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-5 sm:flex-row sm:items-end">
        <div>
          <h1 className="font-display text-[32px] font-medium leading-[1.15] tracking-[-0.02em] text-ink">
            Files
          </h1>
          <p className="mt-1 text-[14px] text-ink-secondary">
            Supported: PDF, DOCX, Markdown (.md), Plain Text (.txt), PPTX · Max size{' '}
            {Math.round(MAX_FILE_UPLOAD_BYTES / (1024 * 1024))} MB.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => setShowLimitations((prev) => !prev)}>
            <Info className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            <span>Import and Export Support</span>
          </Button>

          {canEdit ? (
            <>
              <input
                ref={uploadInputRef}
                type="file"
                accept=".pdf,.docx,.md,.markdown,.txt,.pptx"
                onChange={(e) => void handleUploadChange(e)}
                className="hidden"
                data-testid="file-upload-input"
              />
              <input
                ref={importInputRef}
                type="file"
                accept=".docx,.md,.markdown,.txt"
                onChange={(e) => void handleImportFileChange(e)}
                className="hidden"
                data-testid="file-import-input"
              />
              <Button
                variant="secondary"
                disabled={offlineLocked || importing}
                onClick={() => importInputRef.current?.click()}
              >
                <FileInput className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                <span>{importing ? 'Importing…' : 'Import into Document'}</span>
              </Button>
              {files.length > 0 ? (
                <Button
                  variant="primary"
                  disabled={offlineLocked || uploading}
                  onClick={() => uploadInputRef.current?.click()}
                >
                  <Upload className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                  <span>{uploading ? 'Uploading…' : 'Upload File'}</span>
                </Button>
              ) : null}
            </>
          ) : (
            <span className="rounded-[3px] bg-stone px-2.5 py-1 font-mono text-[12px] text-ink-secondary">
              Viewer · View &amp; Download only
            </span>
          )}
        </div>
      </section>

      {showLimitations ? (
        <div className="rounded-[8px] border border-border-subtle bg-paper p-4 text-[13px] text-ink-secondary">
          <p className="font-semibold text-ink">Import and Export Support</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>
              <strong className="text-ink">DOCX:</strong> {CONVERSION_LIMITATIONS.docx}
            </li>
            <li>
              <strong className="text-ink">Markdown (.md):</strong> {CONVERSION_LIMITATIONS.md}
            </li>
            <li>
              <strong className="text-ink">Plain Text (.txt):</strong> {CONVERSION_LIMITATIONS.txt}
            </li>
            <li>
              <strong className="text-ink">PDF:</strong> {CONVERSION_LIMITATIONS.pdf}
            </li>
            <li>
              <strong className="text-ink">PPTX:</strong> {CONVERSION_LIMITATIONS.pptx}
            </li>
          </ul>
        </div>
      ) : null}

      {offlineLocked ? (
        <div className="flex items-center gap-2.5 rounded-[6px] border border-border-subtle bg-[#E5E5D8] px-3.5 py-2.5 text-[13px] text-[#3F3F38]">
          <WifiOff className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
          <span>
            Offline mode — uncached binary attachments show &ldquo;{OFFLINE_BINARY_PLACEHOLDER}
            &rdquo;. Files marked &ldquo;Cached offline&rdquo; remain accessible.
          </span>
        </div>
      ) : null}

      {statusNotice ? (
        <div className="rounded-[6px] border border-[#1F5E3B]/30 bg-[#E4EFE8] px-3.5 py-2.5 text-[13px] text-[#1F5E3B]">
          {statusNotice}
        </div>
      ) : null}

      {error ? <ErrorBanner message={error} onRetry={() => void loadFiles()} /> : null}

      {loading ? (
        <div className="space-y-2.5">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-[68px] rounded-[6px] bg-stone" />
          ))}
        </div>
      ) : files.length === 0 ? (
        <EmptyState
          icon={<FolderOpen className="h-6 w-6" strokeWidth={1.5} />}
          title="No files in this workspace yet"
          description="Upload PDFs, documents, or presentations to share with your workspace."
          actionLabel={
            canEdit && !offlineLocked ? (uploading ? 'Uploading…' : 'Upload first file') : undefined
          }
          actionDisabled={uploading}
          onAction={canEdit && !offlineLocked ? () => uploadInputRef.current?.click() : undefined}
        />
      ) : (
        <div className="overflow-hidden rounded-[8px] border border-border-subtle bg-paper">
          <div className="divide-y divide-border-subtle">
            {files.map((file) => {
              const isCached = cachedIds.has(file.id);
              const isImportable =
                file.format === 'docx' || file.format === 'md' || file.format === 'txt';
              const isUncachedOffline = offlineLocked && !isCached;

              return (
                <div
                  key={file.id}
                  data-testid={`file-row-${file.filename}`}
                  className="flex flex-col justify-between gap-3 px-4 py-3.5 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <FileText
                        className="h-4 w-4 shrink-0 text-cherry"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                      <span className="truncate text-[14px] font-semibold text-ink">
                        {file.filename}
                      </span>
                      <span className="rounded-[3px] bg-stone px-1.5 py-0.5 font-mono text-[11px] font-medium uppercase text-ink-secondary">
                        {file.format}
                      </span>
                      {file.format === 'pptx' ? (
                        <span className="rounded-[3px] bg-[#F7EEDB] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[#7A4B00]">
                          Attachment only
                        </span>
                      ) : null}
                      {file.format === 'pdf' && file.annotationCount > 0 ? (
                        <span className="rounded-[3px] bg-cherry-tint px-1.5 py-0.5 font-mono text-[11px] font-medium text-cherry">
                          {file.annotationCount} annotation{file.annotationCount === 1 ? '' : 's'}
                        </span>
                      ) : null}
                      {isCached ? (
                        <span className="rounded-[3px] bg-[#E4EFE8] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[#1F5E3B]">
                          Cached offline
                        </span>
                      ) : (
                        <span className="rounded-[3px] bg-[#E5E5D8] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[#3F3F38]">
                          Not saved offline
                        </span>
                      )}
                    </div>

                    <p className="mt-1 font-mono text-[12px] text-ink-muted">
                      {formatFileSize(file.sizeBytes)} · Uploaded by{' '}
                      {file.uploadedByName ?? 'Member'} ·{' '}
                      {new Date(file.createdAt).toLocaleString()}
                    </p>

                    {isUncachedOffline ? (
                      <div className="mt-2 inline-flex items-center gap-1.5 rounded-[4px] bg-[#E5E5D8] px-2.5 py-1 text-[12px] font-medium text-[#3F3F38]">
                        <WifiOff className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                        <span>{OFFLINE_BINARY_PLACEHOLDER}</span>
                      </div>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={cachingFileId === file.id || (offlineLocked && !isCached)}
                      onClick={() => void handleToggleOfflineCache(file)}
                      title={
                        isCached
                          ? 'Remove offline copy from this device'
                          : 'Save a copy on this device for offline access'
                      }
                    >
                      <HardDriveDownload className="h-3.5 w-3.5" strokeWidth={1.5} />
                      <span>{isCached ? 'Uncache' : 'Cache Offline'}</span>
                    </Button>

                    {file.format === 'pdf' ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={isUncachedOffline}
                        onClick={() => setActivePdf(file)}
                      >
                        <Eye className="h-3.5 w-3.5" strokeWidth={1.5} />
                        <span>Open PDF</span>
                      </Button>
                    ) : null}

                    {isImportable && canEdit ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={offlineLocked || importing}
                        onClick={() => void handleImportExistingFile(file)}
                      >
                        <FileInput className="h-3.5 w-3.5" strokeWidth={1.5} />
                        <span>Import to Doc</span>
                      </Button>
                    ) : null}

                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={isUncachedOffline}
                      onClick={() => void handleDownload(file)}
                    >
                      <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
                      <span>Download</span>
                    </Button>

                    {canEdit ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={offlineLocked || deletingId === file.id}
                        aria-label={`Delete ${file.filename}`}
                        title={
                          offlineLocked
                            ? 'Deleting files requires a server connection'
                            : `Delete ${file.filename}`
                        }
                        onClick={() => void handleDelete(file)}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-[#9E1C24]" strokeWidth={1.5} />
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
