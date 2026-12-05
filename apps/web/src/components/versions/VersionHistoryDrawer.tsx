import { useEffect, useState } from 'react';
import { ArchiveRestore, BookmarkPlus, Clock, History, X } from 'lucide-react';
import { motion } from 'motion/react';
import type { VersionCheckpointType, VersionSummary } from '@synapse/shared';
import { Button } from '../ui/Button';

export interface VersionHistoryDrawerProps {
  open: boolean;
  resourceKind: 'document' | 'whiteboard';
  versions: VersionSummary[];
  loading: boolean;
  creating: boolean;
  error: string | null;
  selectedVersionId: string | null;
  canManageVersions: boolean;
  onClose: () => void;
  onCreateCheckpoint: (label: string) => Promise<void> | void;
  onSelectVersion: (version: VersionSummary) => void;
}

function formatCheckpointBadge(type: VersionCheckpointType): {
  label: string;
  className: string;
} {
  switch (type) {
    case 'manual':
      return {
        label: 'Manual',
        className: 'bg-cherry-tint text-cherry border border-cherry/20',
      };
    case 'restore':
      return {
        label: 'Restored',
        className: 'bg-status-syncing-bg text-status-syncing-fg border border-status-syncing-fg/20',
      };
    case 'auto':
    default:
      return {
        label: 'Auto checkpoint',
        className: 'bg-stone text-ink-secondary border border-border-subtle',
      };
  }
}

function formatVersionTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function useIsDesktopInspector(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return true;
    }
    return window.matchMedia('(min-width: 900px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(min-width: 900px)');
    const onChange = (event: MediaQueryListEvent) => setIsDesktop(event.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  return isDesktop;
}

export function VersionHistoryDrawer({
  open,
  resourceKind,
  versions,
  loading,
  creating,
  error,
  selectedVersionId,
  canManageVersions,
  onClose,
  onCreateCheckpoint,
  onSelectVersion,
}: VersionHistoryDrawerProps) {
  const [labelInput, setLabelInput] = useState('');
  const isDesktop = useIsDesktopInspector();

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageVersions || creating) return;
    const trimmed = labelInput.trim();
    await onCreateCheckpoint(trimmed);
    setLabelInput('');
  };

  const drawerBody = (
    <div className="flex h-full flex-col bg-paper text-ink">
      {/* Header */}
      <div className="flex h-[48px] shrink-0 items-center justify-between border-b border-border-subtle px-4">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-cherry" strokeWidth={1.5} />
          <h2 className="font-display text-[17px] font-semibold leading-none text-ink">
            Version History
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-[6px] p-1.5 text-ink-secondary hover:bg-stone hover:text-ink cursor-pointer"
          aria-label="Close version history"
          title="Close version history (Esc)"
        >
          <X className="h-4 w-4" strokeWidth={1.5} />
        </button>
      </div>

      {/* Create checkpoint controls (Owner/Editor) or read-only note (Viewer) */}
      <div className="shrink-0 border-b border-border-subtle bg-alabaster/60 px-4 py-3">
        {canManageVersions ? (
          <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-2">
            <label
              htmlFor="checkpoint-label-input"
              className="text-[11px] font-bold uppercase tracking-[0.06em] text-ink-muted"
            >
              Create immutable checkpoint
            </label>
            <div className="flex items-center gap-2">
              <input
                id="checkpoint-label-input"
                type="text"
                value={labelInput}
                onChange={(e) => setLabelInput(e.target.value)}
                placeholder="Optional label (e.g. Before review)"
                maxLength={160}
                className="h-[34px] min-w-0 flex-1 rounded-[6px] border border-border-subtle bg-paper px-2.5 text-[13px] text-ink placeholder:text-ink-muted focus:border-cherry focus:outline-none"
              />
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={creating}
                data-testid="create-version-checkpoint-btn"
              >
                <BookmarkPlus className="h-3.5 w-3.5" strokeWidth={1.5} />
                {creating ? 'Saving...' : 'Save'}
              </Button>
            </div>
          </form>
        ) : (
          <p className="text-[12px] text-ink-secondary">
            Read-only access: you can inspect and preview snapshots, but only Owners and Editors can
            save or restore versions.
          </p>
        )}
      </div>

      {/* Error banner */}
      {error ? (
        <div
          role="alert"
          className="mx-4 mt-3 rounded-[6px] border border-status-error-fg/20 bg-status-error-bg px-3 py-2 text-[12px] text-status-error-fg"
        >
          {error}
        </div>
      ) : null}

      {/* Chronological Snapshot List */}
      <div className="flex-1 overflow-y-auto px-3 py-3" data-testid="version-history-list">
        {loading && versions.length === 0 ? (
          <div className="space-y-2.5" aria-label="Loading version history">
            {[1, 2, 3].map((idx) => (
              <div key={idx} className="h-[82px] rounded-[6px] bg-stone" />
            ))}
          </div>
        ) : versions.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
            <Clock className="mb-2 h-6 w-6 text-ink-muted" strokeWidth={1.5} />
            <p className="font-display text-[16px] font-medium text-ink">No snapshots yet</p>
            <p className="mt-1 text-[12px] text-ink-secondary">
              Save a checkpoint to preserve a recoverable snapshot.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {versions.map((ver) => {
              const badge = formatCheckpointBadge(ver.checkpointType);
              const isSelected = ver.id === selectedVersionId;
              const unitLabel =
                resourceKind === 'document'
                  ? `${ver.itemCount} ${ver.itemCount === 1 ? 'page' : 'pages'}`
                  : `${ver.itemCount} ${ver.itemCount === 1 ? 'object' : 'objects'}`;

              return (
                <button
                  key={ver.id}
                  type="button"
                  onClick={() => onSelectVersion(ver)}
                  data-testid={`version-item-v${ver.versionNumber}`}
                  className={[
                    'w-full rounded-[6px] border p-3 text-left transition-colors duration-[140ms] cursor-pointer',
                    isSelected
                      ? 'border-cherry bg-cherry-tint'
                      : 'border-border-subtle bg-paper hover:bg-alabaster',
                  ].join(' ')}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[12px] font-semibold text-ink">
                        v{ver.versionNumber}
                      </span>
                      <span
                        className={`rounded-[3px] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.04em] ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                  </div>

                  {ver.label ? (
                    <p className="mt-1.5 flex items-center gap-1 text-[13px] font-medium text-ink">
                      {ver.checkpointType === 'restore' ? (
                        <ArchiveRestore
                          className="h-3.5 w-3.5 shrink-0 text-cherry"
                          strokeWidth={1.5}
                        />
                      ) : null}
                      <span className="truncate">{ver.label}</span>
                    </p>
                  ) : null}

                  <p className="mt-1 truncate text-[12px] text-ink-secondary">
                    {ver.title} · {unitLabel}
                  </p>

                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-ink-muted">
                    <span className="truncate">{ver.createdByName ?? 'Collaborator'}</span>
                    <span className="shrink-0 font-mono" title={ver.createdAt}>
                      {formatVersionTimestamp(ver.createdAt)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  if (isDesktop) {
    return (
      /* Desktop >= 900px: 340px right inspector drawer */
      <motion.aside
        aria-label="Version history inspector"
        data-testid="version-history-drawer"
        initial={{ opacity: 0, x: 24 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        className="w-[340px] shrink-0 border-l border-border-subtle bg-paper"
      >
        {drawerBody}
      </motion.aside>
    );
  }

  return (
    /* Below 900px: full-height slide-over sheet */
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Version history inspector"
      className="fixed inset-0 z-50 flex justify-end"
    >
      <div className="fixed inset-0 bg-ink/30" onClick={onClose} aria-hidden="true" />
      <motion.aside
        data-testid="version-history-drawer"
        initial={{ opacity: 0, x: 32 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        className="relative z-10 h-full w-full max-w-[340px] border-l border-border-subtle bg-paper shadow-lg"
      >
        {drawerBody}
      </motion.aside>
    </div>
  );
}
