import { RefreshCw } from 'lucide-react';
import { SYNC_STATUS_LABELS, type SyncStatus } from '@synapse/shared';

export interface SyncStatusPillProps {
  status: SyncStatus;
  className?: string;
}

const STATUS_STYLE: Record<SyncStatus, { container: string; dot: string; spinning: boolean }> = {
  synchronized: {
    container: 'bg-status-online-bg text-status-online-fg border-status-online-fg/20',
    dot: 'bg-status-online-fg',
    spinning: false,
  },
  saved_locally: {
    container: 'bg-status-syncing-bg text-status-syncing-fg border-status-syncing-fg/20',
    dot: 'bg-status-syncing-fg',
    spinning: false,
  },
  syncing: {
    container: 'bg-status-syncing-bg text-status-syncing-fg border-status-syncing-fg/20',
    dot: 'bg-status-syncing-fg',
    spinning: true,
  },
  reconnecting: {
    container: 'bg-status-syncing-bg text-status-syncing-fg border-status-syncing-fg/20',
    dot: 'bg-status-syncing-fg',
    spinning: true,
  },
  offline: {
    container: 'bg-status-offline-bg text-status-offline-fg border-status-offline-fg/20',
    dot: 'bg-status-offline-fg',
    spinning: false,
  },
  conflict: {
    container: 'bg-status-warning-bg text-status-warning-fg border-status-warning-fg/25',
    dot: 'bg-status-warning-fg',
    spinning: false,
  },
};

export function SyncStatusPill({ status, className = '' }: SyncStatusPillProps) {
  const style = STATUS_STYLE[status];
  const label = SYNC_STATUS_LABELS[status];

  return (
    <div
      role="status"
      aria-live="polite"
      title={label}
      className={[
        'inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-3 py-1 text-[12px] font-medium transition-colors duration-[140ms]',
        style.container,
        className,
      ].join(' ')}
    >
      {style.spinning ? (
        <RefreshCw
          className="h-3.5 w-3.5 shrink-0 animate-spin"
          style={{ animationDuration: '1.2s' }}
          strokeWidth={1.75}
          aria-hidden="true"
        />
      ) : (
        <span className={`h-2 w-2 shrink-0 rounded-full ${style.dot}`} aria-hidden="true" />
      )}
      <span className="max-w-[165px] truncate sm:max-w-none">{label}</span>
    </div>
  );
}
