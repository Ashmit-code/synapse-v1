import { FileText, KeyRound, PenTool, Plus, Users } from 'lucide-react';
import { hasWorkspacePermission, type WorkspaceSummary } from '@synapse/shared';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';

export interface WorkspaceDashboardProps {
  workspaces: WorkspaceSummary[];
  activeWorkspace: WorkspaceSummary | null;
  onSelectWorkspace: (workspaceId: string) => void;
  onOpenCreateWorkspace: () => void;
  onOpenJoinInvite: () => void;
  onNavigate: (navId: string) => void;
}

export function WorkspaceDashboard({
  workspaces,
  activeWorkspace,
  onSelectWorkspace,
  onOpenCreateWorkspace,
  onOpenJoinInvite,
  onNavigate,
}: WorkspaceDashboardProps) {
  if (!activeWorkspace) {
    return (
      <div className="mx-auto max-w-[880px] space-y-6">
        <section className="border-b border-border-subtle pb-5">
          <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-cherry">
            Workspace Directory
          </p>
          <h1 className="mt-1 font-display text-[32px] font-medium leading-[1.15] tracking-[-0.02em] text-ink">
            Welcome to SYNAPSE
          </h1>
          <p className="mt-2 max-w-[68ch] text-[15px] leading-relaxed text-ink-secondary">
            Create a shared workspace or accept an expiring invite link to begin collaborating.
          </p>
        </section>

        <EmptyState
          icon={<Users className="h-6 w-6" strokeWidth={1.5} />}
          title="No workspaces yet"
          description="Create your first workspace as Owner, or join an existing workspace using an invite code."
          actionLabel="Create workspace"
          onAction={onOpenCreateWorkspace}
        />

        <div className="flex justify-center">
          <Button variant="secondary" onClick={onOpenJoinInvite}>
            <KeyRound className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            <span>Join via invite code</span>
          </Button>
        </div>
      </div>
    );
  }

  const canManage = hasWorkspacePermission(activeWorkspace.role, 'canManageWorkspaceAndMembers');

  return (
    <div className="mx-auto max-w-[960px] space-y-7">
      {/* Header */}
      <section className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-5 sm:flex-row sm:items-end">
        <div>
          <h1 className="font-display text-[32px] font-medium leading-[1.15] tracking-[-0.02em] text-ink">
            {activeWorkspace.name}
          </h1>
          {activeWorkspace.description ? (
            <p className="mt-1.5 max-w-[68ch] text-[14px] text-ink-secondary">
              {activeWorkspace.description}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" title="Open Documents" onClick={() => onNavigate('documents')}>
            <FileText className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            <span>Documents</span>
          </Button>
          <Button
            variant="secondary"
            title="Open Whiteboards"
            onClick={() => onNavigate('whiteboards')}
          >
            <PenTool className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            <span>Whiteboards</span>
          </Button>
        </div>
      </section>

      {/* Workspaces Directory Table */}
      <section aria-label="Your workspaces" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[16px] font-semibold text-ink">Your Workspaces</h2>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={onOpenJoinInvite}>
              <KeyRound className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
              <span>Join Invite</span>
            </Button>
            <Button variant="primary" size="sm" onClick={onOpenCreateWorkspace}>
              <Plus className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
              <span>New Workspace</span>
            </Button>
          </div>
        </div>

        <div className="overflow-hidden rounded-[8px] border border-border-subtle bg-paper">
          <div className="divide-y divide-border-subtle">
            {workspaces.map((ws) => {
              const isCurrent = ws.id === activeWorkspace.id;
              return (
                <div
                  key={ws.id}
                  className={[
                    'flex flex-col justify-between gap-3 px-5 py-4 sm:flex-row sm:items-center',
                    isCurrent ? 'bg-cherry-tint/45' : 'hover:bg-alabaster/70',
                  ].join(' ')}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2.5">
                      <p className="truncate text-[15px] font-semibold text-ink">{ws.name}</p>
                      <span className="rounded-[3px] bg-cherry-tint px-1.5 py-0.5 font-mono text-[11px] font-medium uppercase text-cherry">
                        {ws.role}
                      </span>
                      {isCurrent ? (
                        <span className="font-mono text-[11px] text-ink-muted">Active</span>
                      ) : null}
                    </div>
                    {ws.description ? (
                      <p className="mt-0.5 truncate text-[13px] text-ink-secondary">
                        {ws.description}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-4">
                    <span className="font-mono text-[12px] text-ink-muted">
                      {ws.memberCount} {ws.memberCount === 1 ? 'member' : 'members'}
                    </span>
                    {!isCurrent ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => onSelectWorkspace(ws.id)}
                      >
                        Switch
                      </Button>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => onNavigate(canManage ? 'members' : 'settings')}
                      >
                        {canManage ? 'Manage' : 'Details'}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}
