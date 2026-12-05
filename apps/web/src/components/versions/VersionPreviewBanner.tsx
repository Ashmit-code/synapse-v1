import { ArchiveRestore, Eye, X } from 'lucide-react';
import type { VersionSummary } from '@synapse/shared';
import { Button } from '../ui/Button';

export interface VersionPreviewBannerProps {
  version: VersionSummary;
  canRestore: boolean;
  restoring: boolean;
  error?: string | null;
  onExitPreview: () => void;
  onRestore: () => void;
}

export function VersionPreviewBanner({
  version,
  canRestore,
  restoring,
  error,
  onExitPreview,
  onRestore,
}: VersionPreviewBannerProps) {
  const formattedTime = new Date(version.createdAt).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <div
      role="status"
      data-testid="version-preview-banner"
      className="flex flex-wrap items-center justify-between gap-3 border-b border-cherry/25 bg-cherry-tint px-4 py-2.5 text-ink"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] bg-cherry text-white">
          <Eye className="h-3.5 w-3.5" strokeWidth={1.5} />
        </span>
        <div className="min-w-0">
          <p className="truncate text-[13px] font-semibold text-ink">
            Previewing snapshot from {formattedTime}{' '}
            <span className="font-mono text-[12px] text-cherry">v{version.versionNumber}</span>
          </p>
          <p className="truncate text-[11px] text-ink-secondary">
            {version.createdByName ?? 'Collaborator'}
            {version.label ? ` · ${version.label}` : ''} ·{' '}
            <span className="font-mono">#{version.id.slice(0, 8)}</span>
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={onExitPreview}
          data-testid="exit-version-preview-btn"
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.5} />
          Exit preview
        </Button>

        {canRestore ? (
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={restoring}
            onClick={onRestore}
            data-testid="restore-version-btn"
          >
            <ArchiveRestore className="h-3.5 w-3.5" strokeWidth={1.5} />
            {restoring ? 'Restoring...' : 'Restore this version'}
          </Button>
        ) : (
          <span className="rounded-[4px] border border-border-subtle bg-paper px-2.5 py-1 text-[11px] font-medium text-ink-secondary">
            Read-only preview
          </span>
        )}
      </div>

      {error ? (
        <p
          role="alert"
          className="w-full rounded-[6px] border border-status-error-fg/20 bg-status-error-bg px-3 py-1.5 text-[12px] text-status-error-fg"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
