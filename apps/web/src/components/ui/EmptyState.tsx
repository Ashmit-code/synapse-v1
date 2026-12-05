import type { ReactNode } from 'react';
import { Button } from './Button';

export interface EmptyStateProps {
  icon: ReactNode;
  title: string;
  description: string;
  actionLabel?: string;
  actionDisabled?: boolean;
  onAction?: () => void;
}

export function EmptyState({
  icon,
  title,
  description,
  actionLabel,
  actionDisabled = false,
  onAction,
}: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center rounded-[8px] border border-border-subtle bg-paper px-6 py-12 text-center">
      <div className="mb-3 text-ink-muted" aria-hidden="true">
        {icon}
      </div>
      <h2 className="font-display text-[22px] font-medium tracking-[-0.015em] text-ink">{title}</h2>
      <p className="mt-1.5 max-w-md text-[14px] leading-relaxed text-ink-secondary">
        {description}
      </p>
      {actionLabel && onAction ? (
        <div className="mt-5">
          <Button variant="primary" size="md" disabled={actionDisabled} onClick={onAction}>
            {actionLabel}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
