import { useEffect, useState, type ReactNode } from 'react';
import { Menu, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { motion } from 'motion/react';
import type { SyncStatus } from '@synapse/shared';
import { SyncStatusPill } from './SyncStatusPill';

export interface NavItem {
  id: string;
  label: string;
  icon: ReactNode;
}

export interface AppShellProps {
  workspaceName: string;
  roleLabel?: string;
  breadcrumb: string;
  syncStatus: SyncStatus;
  navItems: NavItem[];
  activeNavId: string;
  onSelectNav: (id: string) => void;
  railFooter?: ReactNode;
  topActions?: ReactNode;
  children: ReactNode;
}

export function AppShell({
  workspaceName,
  roleLabel = 'Owner',
  breadcrumb,
  syncStatus,
  navItems,
  activeNavId,
  onSelectNav,
  railFooter,
  topActions,
  children,
}: AppShellProps) {
  const [desktopRailOpen, setDesktopRailOpen] = useState(true);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileDrawerOpen]);

  const renderRailContent = (variant: 'desktop' | 'mobile') => (
    <div className="flex h-full flex-col justify-between bg-alabaster px-3 py-4">
      <div>
        {/* Brand & Workspace Header */}
        <div className="mb-5 flex items-center justify-between px-2">
          <div className="flex items-center gap-2.5">
            <span
              className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-cherry font-display text-[16px] font-semibold text-white"
              aria-hidden="true"
            >
              S
            </span>
            <div>
              <p className="font-display text-[17px] font-semibold leading-none tracking-[-0.01em] text-ink">
                SYNAPSE
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileDrawerOpen(false)}
            className="rounded-[6px] p-1.5 text-ink-secondary hover:bg-stone hover:text-ink md:hidden"
            aria-label="Close navigation menu"
            title="Close navigation menu"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Workspace Badge */}
        <div className="mb-4 rounded-[6px] border border-border-subtle bg-paper px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px] font-semibold text-ink">{workspaceName}</span>
            <span className="rounded-[3px] bg-cherry-tint px-1.5 py-0.5 font-mono text-[11px] font-medium text-cherry">
              {roleLabel}
            </span>
          </div>
        </div>

        {/* Primary Navigation */}
        <p className="mb-1.5 px-2 text-[11px] font-bold uppercase tracking-[0.08em] text-ink-muted">
          Workspace
        </p>
        <nav aria-label="Workspace navigation" className="flex flex-col gap-0.5">
          {navItems.map((item) => {
            const isActive = item.id === activeNavId;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelectNav(item.id);
                  setMobileDrawerOpen(false);
                }}
                className={[
                  'relative flex h-[34px] w-full items-center gap-2.5 rounded-[6px] px-2.5 text-left text-[14px] font-medium transition-colors duration-[140ms] cursor-pointer',
                  isActive
                    ? 'bg-cherry-tint text-cherry'
                    : 'text-ink-secondary hover:bg-stone hover:text-ink',
                ].join(' ')}
                aria-current={isActive ? 'page' : undefined}
              >
                {isActive ? (
                  <motion.span
                    layoutId={`nav-active-bar-${variant}`}
                    transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                    className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-cherry"
                    aria-hidden="true"
                  />
                ) : null}
                <span className="shrink-0" aria-hidden="true">
                  {item.icon}
                </span>
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {railFooter ? <div className="border-t border-border-subtle pt-3">{railFooter}</div> : null}
    </div>
  );

  return (
    <div className="flex min-h-screen bg-alabaster text-ink">
      {/* Desktop Left Rail */}
      {desktopRailOpen ? (
        <aside className="hidden w-[260px] shrink-0 border-r border-border-subtle md:block">
          {renderRailContent('desktop')}
        </aside>
      ) : null}

      {/* Mobile Slide-Over Rail */}
      {mobileDrawerOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Workspace navigation"
          className="fixed inset-0 z-40 flex md:hidden"
        >
          <div
            className="fixed inset-0 bg-ink/30"
            onClick={() => setMobileDrawerOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-50 w-[260px] border-r border-border-subtle bg-alabaster">
            {renderRailContent('mobile')}
          </aside>
        </div>
      ) : null}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Context Bar (52px) */}
        <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-border-subtle bg-alabaster px-4">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              className="rounded-[6px] p-1.5 text-ink-secondary hover:bg-stone hover:text-ink md:hidden"
              aria-label="Open navigation menu"
              title="Open navigation menu"
            >
              <Menu className="h-5 w-5" strokeWidth={1.5} />
            </button>

            <button
              type="button"
              onClick={() => setDesktopRailOpen((prev) => !prev)}
              className="hidden rounded-[6px] p-1.5 text-ink-secondary hover:bg-stone hover:text-ink md:inline-flex cursor-pointer"
              aria-label={desktopRailOpen ? 'Collapse sidebar' : 'Expand sidebar'}
              title={desktopRailOpen ? 'Collapse sidebar' : 'Expand sidebar'}
            >
              {desktopRailOpen ? (
                <PanelLeftClose className="h-4 w-4" strokeWidth={1.5} />
              ) : (
                <PanelLeftOpen className="h-4 w-4" strokeWidth={1.5} />
              )}
            </button>

            <span className="truncate text-[13px] font-medium text-ink-secondary">
              {breadcrumb}
            </span>
          </div>

          <div className="flex items-center gap-3">
            <SyncStatusPill status={syncStatus} />
            {topActions}
          </div>
        </header>

        {/* Main Stage */}
        <main className="flex-1 p-4 md:p-8">{children}</main>
      </div>
    </div>
  );
}
