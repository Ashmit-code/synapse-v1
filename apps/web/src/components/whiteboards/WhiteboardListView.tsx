import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { PenTool, Plus, Search, Trash2, WifiOff } from 'lucide-react';
import {
  hasWorkspacePermission,
  type SyncStatus,
  type WhiteboardSummary,
  type WorkspaceSummary,
} from '@synapse/shared';
import {
  ApiClientError,
  createWhiteboard,
  deleteWhiteboard,
  listWhiteboards,
  syncStatusFromError,
} from '../../lib/api';
import {
  getCachedWhiteboards,
  removeCachedWhiteboard,
  saveCachedWhiteboards,
  upsertCachedWhiteboard,
} from '../../lib/offlineStore';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { ErrorBanner } from '../ui/ErrorBanner';
import { Input } from '../ui/Input';

export interface WhiteboardListViewProps {
  workspace: WorkspaceSummary;
  isOffline?: boolean;
  onOpenWhiteboard: (whiteboard: WhiteboardSummary) => void;
  onSyncState: (status: SyncStatus) => void;
}

export function WhiteboardListView({
  workspace,
  isOffline = false,
  onOpenWhiteboard,
  onSyncState,
}: WhiteboardListViewProps) {
  const [whiteboards, setWhiteboards] = useState<WhiteboardSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showingCachedOffline, setShowingCachedOffline] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [submittingCreate, setSubmittingCreate] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const offlineLocked = isOffline || showingCachedOffline;
  const canEdit = hasWorkspacePermission(workspace.role, 'canEdit');
  const canDelete = hasWorkspacePermission(workspace.role, 'canResolveConflictsAndDelete');

  const loadWhiteboards = useCallback(async () => {
    setLoading(true);
    setError(null);
    onSyncState('syncing');
    try {
      const list = await listWhiteboards(workspace.id);
      setWhiteboards(list);
      setShowingCachedOffline(false);
      await saveCachedWhiteboards(workspace.id, list);
      onSyncState('synchronized');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
        onSyncState(syncStatusFromError(err));
      } else {
        const cached = await getCachedWhiteboards(workspace.id);
        setWhiteboards(cached);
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
    listWhiteboards(workspace.id, controller.signal)
      .then(async (list) => {
        if (controller.signal.aborted) return;
        setWhiteboards(list);
        setShowingCachedOffline(false);
        setError(null);
        await saveCachedWhiteboards(workspace.id, list);
        onSyncState('synchronized');
      })
      .catch(async (err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiClientError) {
          setError(err.message);
          onSyncState(syncStatusFromError(err));
        } else {
          const cached = await getCachedWhiteboards(workspace.id);
          if (controller.signal.aborted) return;
          setWhiteboards(cached);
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
      const created = await createWhiteboard(workspace.id, {
        title: newTitle.trim() || 'Untitled Whiteboard',
      });
      setWhiteboards((prev) => [created, ...prev]);
      await upsertCachedWhiteboard(workspace.id, created);
      setNewTitle('');
      setCreating(false);
      onSyncState('synchronized');
      onOpenWhiteboard(created);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
        onSyncState(syncStatusFromError(err));
      } else {
        setError('Unable to reach server to create whiteboard.');
        onSyncState('offline');
      }
    } finally {
      setSubmittingCreate(false);
    }
  };

  const handleDelete = async (wb: WhiteboardSummary) => {
    if (!canDelete || deletingId || isOffline) return;
    setDeletingId(wb.id);
    setError(null);
    onSyncState('syncing');
    try {
      await deleteWhiteboard(workspace.id, wb.id);
      setWhiteboards((prev) => prev.filter((item) => item.id !== wb.id));
      await removeCachedWhiteboard(workspace.id, wb.id);
      onSyncState('synchronized');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
        onSyncState(syncStatusFromError(err));
      } else {
        setError('Unable to reach server to delete whiteboard.');
        onSyncState('offline');
      }
    } finally {
      setDeletingId(null);
    }
  };

  const filtered = whiteboards.filter((wb) =>
    wb.title.toLowerCase().includes(searchQuery.trim().toLowerCase()),
  );

  return (
    <div className="mx-auto max-w-[960px] space-y-6">
      <section className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-5 sm:flex-row sm:items-end">
        <div>
          <h1 className="font-display text-[32px] font-medium leading-[1.15] tracking-[-0.02em] text-ink">
            Whiteboards
          </h1>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="primary"
            disabled={!canEdit || offlineLocked}
            title={
              offlineLocked
                ? 'Creating new whiteboards requires a network connection'
                : !canEdit
                  ? 'Viewers have read-only access'
                  : 'Create a new collaborative whiteboard'
            }
            onClick={() => setCreating((v) => !v)}
          >
            <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            <span>New Whiteboard</span>
          </Button>
        </div>
      </section>

      {offlineLocked ? (
        <div
          role="status"
          className="flex items-center gap-2.5 rounded-[8px] border border-border-subtle bg-stone px-4 py-3 text-[13px] text-ink-secondary"
        >
          <WifiOff className="h-4 w-4 shrink-0 text-ink-muted" strokeWidth={1.5} />
          <span>
            Showing locally cached whiteboards. Open any cached board to inspect or sketch offline;
            changes sync automatically on reconnect.
          </span>
        </div>
      ) : null}

      {error ? (
        <ErrorBanner
          title="Whiteboards error"
          message={error}
          onRetry={() => void loadWhiteboards()}
        />
      ) : null}

      {creating && canEdit ? (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="flex flex-col gap-3 rounded-[8px] border border-ink bg-paper p-4 sm:flex-row sm:items-end"
        >
          <div className="flex-1">
            <Input
              label="Whiteboard Title"
              placeholder="e.g., System Architecture Sketch"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              autoFocus
            />
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setCreating(false);
                setNewTitle('');
              }}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={submittingCreate}>
              {submittingCreate ? 'Creating…' : 'Create & Open'}
            </Button>
          </div>
        </form>
      ) : null}

      {whiteboards.length > 0 ? (
        <div className="relative max-w-[340px]">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter whiteboards…"
            aria-label="Filter whiteboards"
            className="h-[38px] w-full rounded-[6px] border border-border-subtle bg-paper pl-9 pr-3 text-[14px] text-ink placeholder:text-ink-muted hover:border-ink-secondary focus:border-cherry focus:outline-none"
          />
        </div>
      ) : null}

      {loading ? (
        <div className="space-y-3" aria-busy="true" aria-label="Loading whiteboards">
          <div className="h-[68px] animate-pulse rounded-[8px] bg-stone" />
          <div className="h-[68px] animate-pulse rounded-[8px] bg-stone" />
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<PenTool className="h-6 w-6" strokeWidth={1.5} />}
          title={whiteboards.length === 0 ? 'No whiteboards yet' : 'No matching whiteboards'}
          description={
            whiteboards.length === 0
              ? canEdit
                ? 'Create your first collaborative whiteboard to sketch diagrams, wireframes, and notes together.'
                : 'No whiteboards have been created in this workspace yet.'
              : 'Try a different search term.'
          }
          actionLabel={
            whiteboards.length === 0 && canEdit && !offlineLocked
              ? 'Create first whiteboard'
              : undefined
          }
          onAction={
            whiteboards.length === 0 && canEdit && !offlineLocked
              ? () => setCreating(true)
              : undefined
          }
        />
      ) : (
        <div className="overflow-hidden rounded-[8px] border border-border-subtle bg-paper">
          <div className="divide-y divide-border-subtle">
            {filtered.map((wb) => (
              <div
                key={wb.id}
                className="flex flex-col justify-between gap-3 px-5 py-4 transition-colors hover:bg-alabaster/70 sm:flex-row sm:items-center"
              >
                <button
                  type="button"
                  onClick={() => onOpenWhiteboard(wb)}
                  className="min-w-0 flex-1 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-2.5">
                    <PenTool className="h-4 w-4 shrink-0 text-cherry" strokeWidth={1.5} />
                    <p className="truncate text-[15px] font-semibold text-ink">{wb.title}</p>
                    <span className="rounded-[3px] bg-stone px-1.5 py-0.5 font-mono text-[11px] text-ink-secondary">
                      {wb.objectCount} {wb.objectCount === 1 ? 'object' : 'objects'}
                    </span>
                  </div>
                  <p className="mt-1 pl-6 text-[12px] text-ink-muted">
                    Updated {new Date(wb.updatedAt).toLocaleString()}
                    {wb.updatedByName ? ` · by ${wb.updatedByName}` : ''}
                  </p>
                </button>

                <div className="flex items-center gap-2 pl-6 sm:pl-0">
                  <Button variant="secondary" size="sm" onClick={() => onOpenWhiteboard(wb)}>
                    Open
                  </Button>
                  {canDelete ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={deletingId === wb.id || offlineLocked}
                      title={offlineLocked ? 'Cannot delete while offline' : 'Delete whiteboard'}
                      aria-label={`Delete ${wb.title}`}
                      onClick={() => void handleDelete(wb)}
                    >
                      <Trash2 className="h-4 w-4 text-status-error-fg" strokeWidth={1.5} />
                    </Button>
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
