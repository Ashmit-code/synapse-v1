import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { FileInput, FileText, MoreHorizontal, Plus, Search, Trash2, WifiOff } from 'lucide-react';
import {
  hasWorkspacePermission,
  type DocumentSummary,
  type SyncStatus,
  type WorkspaceSummary,
} from '@synapse/shared';
import {
  ApiClientError,
  createDocument,
  deleteDocument,
  importDocumentFromFile,
  listDocuments,
  syncStatusFromError,
} from '../../lib/api';
import {
  getCachedDocuments,
  removeCachedDocument,
  saveCachedDocuments,
  upsertCachedDocument,
} from '../../lib/offlineStore';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { ErrorBanner } from '../ui/ErrorBanner';
import { Input } from '../ui/Input';

export interface DocumentListViewProps {
  workspace: WorkspaceSummary;
  isOffline?: boolean;
  onOpenDocument: (document: DocumentSummary) => void;
  onSyncState: (status: SyncStatus) => void;
}

export function DocumentListView({
  workspace,
  isOffline = false,
  onOpenDocument,
  onSyncState,
}: DocumentListViewProps) {
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showingCachedOffline, setShowingCachedOffline] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [submittingCreate, setSubmittingCreate] = useState(false);
  const [importingFile, setImportingFile] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [openMenuDocId, setOpenMenuDocId] = useState<string | null>(null);
  const [confirmDeleteDocId, setConfirmDeleteDocId] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!openMenuDocId) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenMenuDocId(null);
        setConfirmDeleteDocId(null);
      }
    };
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest('[data-doc-actions-menu]')) {
        setOpenMenuDocId(null);
        setConfirmDeleteDocId(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('mousedown', handleClickOutside);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mousedown', handleClickOutside);
    };
  }, [openMenuDocId]);

  const offlineLocked = isOffline || showingCachedOffline;
  const canEdit = hasWorkspacePermission(workspace.role, 'canEdit');
  const canDelete = hasWorkspacePermission(workspace.role, 'canResolveConflictsAndDelete');

  const loadDocuments = useCallback(async () => {
    setLoading(true);
    setError(null);
    onSyncState('syncing');
    try {
      const list = await listDocuments(workspace.id);
      setDocuments(list);
      setShowingCachedOffline(false);
      await saveCachedDocuments(workspace.id, list);
      onSyncState('synchronized');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
        onSyncState(syncStatusFromError(err));
      } else {
        const cached = await getCachedDocuments(workspace.id);
        setDocuments(cached);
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
    listDocuments(workspace.id, controller.signal)
      .then(async (list) => {
        if (controller.signal.aborted) return;
        setDocuments(list);
        setShowingCachedOffline(false);
        setError(null);
        await saveCachedDocuments(workspace.id, list);
        onSyncState('synchronized');
      })
      .catch(async (err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiClientError) {
          setError(err.message);
          onSyncState(syncStatusFromError(err));
        } else {
          const cached = await getCachedDocuments(workspace.id);
          if (controller.signal.aborted) return;
          setDocuments(cached);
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
  }, [workspace.id, onSyncState]);

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (!canEdit || submittingCreate || isOffline) return;
    setSubmittingCreate(true);
    setError(null);
    onSyncState('syncing');
    try {
      const created = await createDocument(workspace.id, {
        title: newTitle.trim() || 'Untitled Document',
      });
      setDocuments((prev) => [created, ...prev]);
      await upsertCachedDocument(workspace.id, created);
      setNewTitle('');
      setCreating(false);
      onSyncState('synchronized');
      onOpenDocument(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create document.');
      onSyncState(syncStatusFromError(err));
    } finally {
      setSubmittingCreate(false);
    }
  };

  const handleImportChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !canEdit || offlineLocked || importingFile) return;

    setImportingFile(true);
    setError(null);
    onSyncState('syncing');
    try {
      const result = await importDocumentFromFile(workspace.id, { file });
      setDocuments((prev) => [result.document, ...prev]);
      await upsertCachedDocument(workspace.id, result.document);
      onSyncState('synchronized');
      onOpenDocument(result.document);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import document.');
      onSyncState(syncStatusFromError(err));
    } finally {
      setImportingFile(false);
    }
  };

  const handleDelete = async (doc: DocumentSummary) => {
    if (!canDelete || deletingId || isOffline) return;
    setDeletingId(doc.id);
    setError(null);
    onSyncState('syncing');
    try {
      await deleteDocument(workspace.id, doc.id);
      setDocuments((prev) => prev.filter((item) => item.id !== doc.id));
      await removeCachedDocument(workspace.id, doc.id);
      onSyncState('synchronized');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete document.');
      onSyncState(syncStatusFromError(err));
    } finally {
      setDeletingId(null);
    }
  };

  const filteredDocs = documents.filter((doc) =>
    doc.title.toLowerCase().includes(searchQuery.trim().toLowerCase()),
  );

  return (
    <div className="mx-auto max-w-[960px] space-y-6">
      {/* Header */}
      <section className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-5 sm:flex-row sm:items-end">
        <div>
          <h1 className="font-display text-[32px] font-medium leading-[1.15] tracking-[-0.02em] text-ink">
            Documents
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canEdit ? (
            <>
              <input
                ref={importInputRef}
                type="file"
                accept=".docx,.md,.markdown,.txt"
                onChange={(e) => void handleImportChange(e)}
                className="hidden"
                data-testid="doc-list-import-input"
              />
              <Button
                variant="secondary"
                disabled={offlineLocked || importingFile}
                title={
                  offlineLocked
                    ? 'Importing a file requires a server connection'
                    : 'Import DOCX, Markdown, or TXT into a new document'
                }
                onClick={() => importInputRef.current?.click()}
              >
                <FileInput className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                <span>{importingFile ? 'Importing…' : 'Import DOCX/MD/TXT'}</span>
              </Button>
              <Button
                variant="primary"
                disabled={offlineLocked}
                title={
                  offlineLocked
                    ? 'Creating a new document requires a server connection'
                    : 'Create a new document'
                }
                onClick={() => setCreating((prev) => !prev)}
              >
                <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                <span>New Document</span>
              </Button>
            </>
          ) : (
            <span className="rounded-[3px] bg-stone px-2.5 py-1 font-mono text-[12px] text-ink-secondary">
              Viewer · Read-only
            </span>
          )}
        </div>
      </section>

      {showingCachedOffline || isOffline ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-status-offline-fg/20 bg-status-offline-bg px-4 py-3 text-[13px] text-status-offline-fg"
        >
          <div className="flex items-center gap-2.5">
            <WifiOff className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
            <span>
              Offline mode — showing locally cached documents. Previously opened documents can be
              edited offline and will sync on reconnect.
            </span>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void loadDocuments()}>
            Retry Sync
          </Button>
        </div>
      ) : null}

      {error ? (
        <ErrorBanner title="Document error" message={error} onRetry={() => void loadDocuments()} />
      ) : null}

      {/* Inline Create Document Bar */}
      {creating && canEdit ? (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="flex flex-col gap-3 rounded-[8px] border border-ink bg-paper p-4 sm:flex-row sm:items-end"
        >
          <div className="flex-1">
            <Input
              label="Document title"
              placeholder="e.g. Q4 Engineering Specification"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              autoFocus
            />
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="secondary" onClick={() => setCreating(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={submittingCreate}>
              {submittingCreate ? 'Creating...' : 'Create & Open'}
            </Button>
          </div>
        </form>
      ) : null}

      {/* Search Filter */}
      {documents.length > 0 ? (
        <div className="relative max-w-[360px]">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-ink-muted"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter documents by title..."
            aria-label="Filter documents"
            className="h-[38px] w-full rounded-[6px] border border-border-subtle bg-paper pr-3 pl-9 text-[14px] text-ink placeholder:text-ink-muted hover:border-ink-secondary focus:border-cherry focus:outline-none"
          />
        </div>
      ) : null}

      {/* Document List */}
      {loading ? (
        <div className="space-y-3" aria-label="Loading documents">
          <div className="h-16 rounded-[8px] bg-stone" />
          <div className="h-16 rounded-[8px] bg-stone" />
          <div className="h-16 rounded-[8px] bg-stone" />
        </div>
      ) : documents.length === 0 ? (
        <EmptyState
          icon={<FileText className="h-6 w-6" strokeWidth={1.5} />}
          title="No documents in this workspace yet"
          description={
            offlineLocked
              ? 'Offline mode — no locally cached documents are available for this workspace.'
              : canEdit
                ? 'Create your first multi-page document to begin writing and collaborating in real time.'
                : 'No documents have been created in this workspace yet.'
          }
          actionLabel={canEdit && !offlineLocked ? 'Create first document' : undefined}
          onAction={canEdit && !offlineLocked ? () => setCreating(true) : undefined}
        />
      ) : filteredDocs.length === 0 ? (
        <div className="rounded-[8px] border border-border-subtle bg-paper p-8 text-center">
          <p className="text-[14px] text-ink-secondary">
            No documents match &ldquo;{searchQuery}&rdquo;.
          </p>
        </div>
      ) : (
        <div className="rounded-[8px] border border-border-subtle bg-paper">
          <div className="divide-y divide-border-subtle">
            {filteredDocs.map((doc) => (
              <div
                key={doc.id}
                className="flex flex-col justify-between gap-3 px-5 py-4 transition-colors hover:bg-alabaster/70 sm:flex-row sm:items-center"
              >
                <button
                  type="button"
                  onClick={() => onOpenDocument(doc)}
                  className="min-w-0 flex-1 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-2.5">
                    <FileText className="h-4 w-4 shrink-0 text-cherry" strokeWidth={1.5} />
                    <span className="truncate font-display text-[19px] font-medium text-ink">
                      {doc.title}
                    </span>
                  </div>
                  <p className="mt-1 pl-6.5 text-[12px] text-ink-muted">
                    <span>
                      {doc.pageCount} {doc.pageCount === 1 ? 'page' : 'pages'}
                    </span>
                    <span className="mx-1.5">·</span>
                    <span>
                      Updated {new Date(doc.updatedAt).toLocaleDateString()}
                      {doc.updatedByName ? ` by ${doc.updatedByName}` : ''}
                    </span>
                  </p>
                </button>

                <div className="flex items-center gap-2 pl-6.5 sm:pl-0">
                  <Button variant="secondary" size="sm" onClick={() => onOpenDocument(doc)}>
                    {canEdit ? 'Open' : 'View'}
                  </Button>
                  {canDelete ? (
                    <div className="relative" data-doc-actions-menu>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={deletingId === doc.id}
                        onClick={() => {
                          setOpenMenuDocId((prev) => (prev === doc.id ? null : doc.id));
                          setConfirmDeleteDocId(null);
                        }}
                        aria-label={`More actions for ${doc.title}`}
                        aria-haspopup="menu"
                        aria-expanded={openMenuDocId === doc.id}
                        title="More actions"
                      >
                        <MoreHorizontal className="h-4 w-4 text-ink-secondary" strokeWidth={1.5} />
                      </Button>

                      {openMenuDocId === doc.id ? (
                        <div
                          role="menu"
                          aria-label={`Actions for ${doc.title}`}
                          className="absolute right-0 top-full z-20 mt-1 w-52 rounded-[6px] border border-border-subtle bg-paper p-1.5 shadow-md"
                        >
                          {confirmDeleteDocId === doc.id ? (
                            <div className="space-y-2 p-1">
                              <p className="text-[12px] font-medium text-ink">
                                Permanently delete this document?
                              </p>
                              <div className="flex items-center justify-end gap-1.5">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => {
                                    setConfirmDeleteDocId(null);
                                    setOpenMenuDocId(null);
                                  }}
                                >
                                  Cancel
                                </Button>
                                <Button
                                  variant="primary"
                                  size="sm"
                                  disabled={offlineLocked || deletingId === doc.id}
                                  onClick={() => {
                                    setOpenMenuDocId(null);
                                    setConfirmDeleteDocId(null);
                                    void handleDelete(doc);
                                  }}
                                >
                                  {deletingId === doc.id ? 'Deleting...' : 'Confirm'}
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              role="menuitem"
                              disabled={offlineLocked || deletingId === doc.id}
                              onClick={() => setConfirmDeleteDocId(doc.id)}
                              title={
                                offlineLocked
                                  ? 'Deleting a document requires a server connection'
                                  : 'Permanently delete document'
                              }
                              className="flex w-full items-center gap-2 rounded-[4px] px-2.5 py-1.5 text-left text-[13px] text-status-error-fg hover:bg-stone disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
                              <span>Delete document</span>
                            </button>
                          )}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
