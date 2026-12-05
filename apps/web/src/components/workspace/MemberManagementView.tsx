import { useState, type FormEvent } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  Link2,
  Trash2,
  UserPlus,
} from 'lucide-react';
import {
  hasWorkspacePermission,
  ROLE_PERMISSIONS,
  type SyncStatus,
  type WorkspaceInviteInfo,
  type WorkspaceMemberInfo,
  type WorkspaceRole,
  type WorkspaceSummary,
} from '@synapse/shared';
import {
  createInvite,
  removeMember,
  revokeInvite,
  syncStatusFromError,
  updateMemberRole,
} from '../../lib/api';
import { Button } from '../ui/Button';
import { ErrorBanner } from '../ui/ErrorBanner';

export interface MemberManagementViewProps {
  workspace: WorkspaceSummary;
  currentUserId: string;
  members: WorkspaceMemberInfo[];
  invites: WorkspaceInviteInfo[];
  onRefresh: () => Promise<void>;
  onSyncState?: (state: SyncStatus) => void;
}

export function MemberManagementView({
  workspace,
  currentUserId,
  members,
  invites,
  onRefresh,
  onSyncState,
}: MemberManagementViewProps) {
  const isOwner = hasWorkspacePermission(workspace.role, 'canManageWorkspaceAndMembers');

  const [inviteRole, setInviteRole] = useState<'editor' | 'viewer'>('editor');
  const [expiresIn, setExpiresIn] = useState<'24h' | '7d' | 'single_use'>('7d');
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [revealedInviteIds, setRevealedInviteIds] = useState<Set<string>>(new Set());
  const [showRbacMatrix, setShowRbacMatrix] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const handleGenerateInvite = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreatingInvite(true);
    onSyncState?.('syncing');
    try {
      await createInvite(workspace.id, { role: inviteRole, expiresIn });
      setNowMs(Date.now());
      await onRefresh();
      onSyncState?.('synchronized');
    } catch (err) {
      onSyncState?.(syncStatusFromError(err));
      setError(err instanceof Error ? err.message : 'Failed to generate invite.');
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleCopyInvite = async (code: string) => {
    const url = `${window.location.origin}/?invite=${encodeURIComponent(code)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCode(code);
      setTimeout(() => setCopiedCode((prev) => (prev === code ? null : prev)), 2000);
    } catch {
      setError(`Copy failed. Share this code manually: ${code}`);
    }
  };

  const toggleRevealInvite = (inviteId: string) => {
    setRevealedInviteIds((prev) => {
      const next = new Set(prev);
      if (next.has(inviteId)) {
        next.delete(inviteId);
      } else {
        next.add(inviteId);
      }
      return next;
    });
  };

  const handleRevokeInvite = async (inviteId: string) => {
    setError(null);
    setBusyId(inviteId);
    onSyncState?.('syncing');
    try {
      await revokeInvite(workspace.id, inviteId);
      await onRefresh();
      onSyncState?.('synchronized');
    } catch (err) {
      onSyncState?.(syncStatusFromError(err));
      setError(err instanceof Error ? err.message : 'Failed to revoke invite.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRoleChange = async (memberId: string, newRole: WorkspaceRole) => {
    setError(null);
    setBusyId(memberId);
    onSyncState?.('syncing');
    try {
      await updateMemberRole(workspace.id, memberId, newRole);
      await onRefresh();
      onSyncState?.('synchronized');
    } catch (err) {
      onSyncState?.(syncStatusFromError(err));
      setError(err instanceof Error ? err.message : 'Failed to update member role.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveMember = async (memberId: string) => {
    setError(null);
    setBusyId(memberId);
    onSyncState?.('syncing');
    try {
      await removeMember(workspace.id, memberId);
      await onRefresh();
      onSyncState?.('synchronized');
    } catch (err) {
      onSyncState?.(syncStatusFromError(err));
      setError(err instanceof Error ? err.message : 'Failed to remove member.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mx-auto max-w-[900px] space-y-6">
      <section className="border-b border-border-subtle pb-4">
        <h1 className="font-display text-[28px] font-medium leading-tight text-ink">
          Members &amp; Invites
        </h1>
        <p className="mt-1 text-[14px] text-ink-secondary">
          Manage workspace collaborators and invite links.
        </p>
      </section>

      {error ? <ErrorBanner title="Member management error" message={error} /> : null}

      {/* Invite Generator Panel (Owner only) */}
      {isOwner ? (
        <section className="rounded-[8px] border border-border-subtle bg-paper p-5">
          <div className="flex items-center gap-2">
            <UserPlus className="h-4 w-4 text-cherry" strokeWidth={1.5} aria-hidden="true" />
            <h2 className="text-[16px] font-semibold text-ink">Create Invite Link</h2>
          </div>
          <p className="mt-1 text-[13px] text-ink-secondary">
            Create an expiring invite link to share with someone you want to join this workspace.
          </p>

          <form
            onSubmit={(e) => void handleGenerateInvite(e)}
            className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <div className="flex flex-1 flex-col gap-1.5">
              <label htmlFor="invite-role" className="text-[13px] font-medium text-ink">
                Role
              </label>
              <select
                id="invite-role"
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as 'editor' | 'viewer')}
                className="h-[38px] rounded-[6px] border border-border-subtle bg-paper px-3 text-[14px] text-ink focus:border-cherry focus:outline-none"
              >
                <option value="editor">Editor (Edit & restore versions)</option>
                <option value="viewer">Viewer (Read & export only)</option>
              </select>
            </div>

            <div className="flex flex-1 flex-col gap-1.5">
              <label htmlFor="invite-expiry" className="text-[13px] font-medium text-ink">
                Expiration
              </label>
              <select
                id="invite-expiry"
                value={expiresIn}
                onChange={(e) => setExpiresIn(e.target.value as '24h' | '7d' | 'single_use')}
                className="h-[38px] rounded-[6px] border border-border-subtle bg-paper px-3 text-[14px] text-ink focus:border-cherry focus:outline-none"
              >
                <option value="24h">24 hours</option>
                <option value="7d">7 days</option>
                <option value="single_use">Single use (7 days max)</option>
              </select>
            </div>

            <Button type="submit" variant="primary" disabled={creatingInvite}>
              <Link2 className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
              <span>{creatingInvite ? 'Generating...' : 'Generate invite'}</span>
            </Button>
          </form>

          {invites.length > 0 ? (
            <div className="mt-5 overflow-x-auto rounded-[6px] border border-border-subtle">
              <table className="w-full text-left text-[13px]">
                <thead className="bg-stone text-[12px] font-semibold text-ink-secondary">
                  <tr>
                    <th className="px-3.5 py-2.5">Invite Code</th>
                    <th className="px-3.5 py-2.5">Role</th>
                    <th className="px-3.5 py-2.5">Status</th>
                    <th className="px-3.5 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle bg-paper">
                  {invites.map((inv) => {
                    const isRevoked = Boolean(inv.revokedAt);
                    const isExpired = new Date(inv.expiresAt).getTime() <= nowMs;
                    const isExhausted = inv.maxUses !== null && inv.useCount >= inv.maxUses;
                    const active = !isRevoked && !isExpired && !isExhausted;
                    const isRevealed = active && revealedInviteIds.has(inv.id);

                    return (
                      <tr key={inv.id}>
                        <td className="px-3.5 py-2.5 font-mono text-[12px] text-ink">
                          {active ? (
                            isRevealed ? (
                              inv.code
                            ) : (
                              <span aria-label="Masked invite code">••••••••••••</span>
                            )
                          ) : (
                            <span className="text-ink-muted">Hidden</span>
                          )}
                        </td>
                        <td className="px-3.5 py-2.5">
                          <span className="rounded-[3px] bg-cherry-tint px-1.5 py-0.5 font-mono text-[11px] uppercase text-cherry">
                            {inv.role}
                          </span>
                        </td>
                        <td className="px-3.5 py-2.5 text-[12px] text-ink-secondary">
                          {isRevoked
                            ? 'Revoked'
                            : isExpired
                              ? 'Expired'
                              : isExhausted
                                ? 'Used (1/1)'
                                : `Active · ${inv.maxUses === 1 ? 'Single use' : `Expires ${new Date(inv.expiresAt).toLocaleDateString()}`}`}
                        </td>
                        <td className="px-3.5 py-2.5 text-right">
                          <div className="inline-flex items-center gap-2">
                            {active ? (
                              <>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => toggleRevealInvite(inv.id)}
                                  aria-label={
                                    isRevealed ? 'Hide invite code' : 'Reveal invite code'
                                  }
                                >
                                  {isRevealed ? (
                                    <>
                                      <EyeOff className="h-3.5 w-3.5" strokeWidth={1.5} />
                                      <span>Hide</span>
                                    </>
                                  ) : (
                                    <>
                                      <Eye className="h-3.5 w-3.5" strokeWidth={1.5} />
                                      <span>Reveal</span>
                                    </>
                                  )}
                                </Button>
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => void handleCopyInvite(inv.code)}
                                >
                                  {copiedCode === inv.code ? (
                                    <>
                                      <Check className="h-3.5 w-3.5" strokeWidth={1.5} />
                                      <span>Copied</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
                                      <span>Copy Link</span>
                                    </>
                                  )}
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={busyId === inv.id}
                                  onClick={() => void handleRevokeInvite(inv.id)}
                                >
                                  Revoke
                                </Button>
                              </>
                            ) : (
                              <span className="text-[12px] text-ink-muted">Inactive</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      ) : (
        <div className="rounded-[6px] border border-border-subtle bg-stone px-4 py-3 text-[13px] text-ink-secondary">
          Only workspace Owners can generate or revoke invite links and modify member roles.
        </div>
      )}

      {/* Member Directory Table */}
      <section className="rounded-[8px] border border-border-subtle bg-paper">
        <div className="border-b border-border-subtle px-5 py-4">
          <h2 className="text-[16px] font-semibold text-ink">
            Member Directory ({members.length})
          </h2>
        </div>
        <div className="divide-y divide-border-subtle">
          {members.map((member) => {
            const isSelf = member.userId === currentUserId;
            return (
              <div
                key={member.id}
                className="flex flex-col justify-between gap-3 px-5 py-3.5 sm:flex-row sm:items-center"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="truncate text-[14px] font-semibold text-ink">
                      {member.displayName}
                    </p>
                    {isSelf ? (
                      <span className="rounded-[3px] bg-stone px-1.5 py-0.5 font-mono text-[11px] text-ink-secondary">
                        You
                      </span>
                    ) : null}
                  </div>
                  <p className="truncate text-[13px] text-ink-secondary">{member.email}</p>
                </div>

                <div className="flex items-center gap-3">
                  <span className="hidden font-mono text-[11px] text-ink-muted md:inline">
                    Joined {new Date(member.joinedAt).toLocaleDateString()}
                  </span>

                  {isOwner ? (
                    <select
                      aria-label={`Role for ${member.displayName}`}
                      value={member.role}
                      disabled={busyId === member.id}
                      onChange={(e) =>
                        void handleRoleChange(member.id, e.target.value as WorkspaceRole)
                      }
                      className="h-8 rounded-[6px] border border-border-subtle bg-paper px-2.5 text-[13px] text-ink focus:border-cherry focus:outline-none"
                    >
                      <option value="owner">Owner</option>
                      <option value="editor">Editor</option>
                      <option value="viewer">Viewer</option>
                    </select>
                  ) : (
                    <span className="rounded-[3px] bg-cherry-tint px-2 py-0.5 font-mono text-[11px] font-medium uppercase text-cherry">
                      {member.role}
                    </span>
                  )}

                  {isOwner && !isSelf ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busyId === member.id}
                      onClick={() => void handleRemoveMember(member.id)}
                      aria-label={`Remove ${member.displayName}`}
                      title={`Remove ${member.displayName}`}
                    >
                      <Trash2 className="h-4 w-4 text-status-error-fg" strokeWidth={1.5} />
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Collapsible RBAC Reference Matrix */}
      <section className="rounded-[8px] border border-border-subtle bg-paper">
        <button
          type="button"
          onClick={() => setShowRbacMatrix((prev) => !prev)}
          className="flex w-full items-center justify-between px-5 py-3.5 text-left text-[14px] font-semibold text-ink hover:bg-alabaster/60 cursor-pointer"
        >
          <span>Role Permissions</span>
          {showRbacMatrix ? (
            <ChevronUp className="h-4 w-4 text-ink-secondary" strokeWidth={1.5} />
          ) : (
            <ChevronDown className="h-4 w-4 text-ink-secondary" strokeWidth={1.5} />
          )}
        </button>

        {showRbacMatrix ? (
          <div className="overflow-x-auto border-t border-border-subtle">
            <table className="w-full text-left text-[13px]">
              <thead className="bg-stone text-[12px] font-semibold text-ink-secondary">
                <tr>
                  <th className="px-4 py-2.5">Capability</th>
                  <th className="px-4 py-2.5">Owner</th>
                  <th className="px-4 py-2.5">Editor</th>
                  <th className="px-4 py-2.5">Viewer</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {[
                  ['View & export documents/files', 'canView'],
                  ['Create & edit docs, whiteboards, annotations', 'canEdit'],
                  ['Create & restore version snapshots', 'canRestoreVersions'],
                  [
                    'Resolve soft-delete conflicts & permanently delete',
                    'canResolveConflictsAndDelete',
                  ],
                  ['Manage workspace settings, members & invites', 'canManageWorkspaceAndMembers'],
                ].map(([label, key]) => {
                  const capKey = key as keyof typeof ROLE_PERMISSIONS.owner;
                  return (
                    <tr key={key}>
                      <td className="px-4 py-2.5 text-ink">{label}</td>
                      {(['owner', 'editor', 'viewer'] as const).map((r) => (
                        <td key={r} className="px-4 py-2.5 font-mono text-[12px]">
                          {ROLE_PERMISSIONS[r][capKey] ? (
                            <span className="text-status-online-fg">Yes</span>
                          ) : (
                            <span className="text-ink-muted">No</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
    </div>
  );
}
