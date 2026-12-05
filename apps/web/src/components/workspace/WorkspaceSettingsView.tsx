import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { motion } from 'motion/react';
import { hasWorkspacePermission, type SyncStatus, type WorkspaceSummary } from '@synapse/shared';
import { deleteWorkspace, syncStatusFromError, updateWorkspace } from '../../lib/api';
import { Button } from '../ui/Button';
import { ErrorBanner } from '../ui/ErrorBanner';
import { Input } from '../ui/Input';

export interface WorkspaceSettingsViewProps {
  workspace: WorkspaceSummary;
  onUpdated: (workspace: WorkspaceSummary) => void;
  onDeleted: (workspaceId: string) => void;
  onSyncState?: (state: SyncStatus) => void;
}

export function WorkspaceSettingsView({
  workspace,
  onUpdated,
  onDeleted,
  onSyncState,
}: WorkspaceSettingsViewProps) {
  const isOwner = hasWorkspacePermission(workspace.role, 'canManageWorkspaceAndMembers');

  const [name, setName] = useState(workspace.name);
  const [description, setDescription] = useState(workspace.description);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    if (!deleteModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDeleteModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [deleteModalOpen]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!isOwner) return;
    setError(null);
    setSavedNotice(false);
    setSaving(true);
    onSyncState?.('syncing');
    try {
      const updated = await updateWorkspace(workspace.id, {
        name: name.trim(),
        description: description.trim(),
      });
      onSyncState?.('synchronized');
      setSavedNotice(true);
      onUpdated(updated);
    } catch (err) {
      onSyncState?.(syncStatusFromError(err));
      setError(err instanceof Error ? err.message : 'Failed to save workspace settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (e: FormEvent) => {
    e.preventDefault();
    if (!isOwner) return;
    setDeleteError(null);
    setDeleting(true);
    onSyncState?.('syncing');
    try {
      await deleteWorkspace(workspace.id, confirmName.trim());
      onSyncState?.('synchronized');
      setDeleteModalOpen(false);
      onDeleted(workspace.id);
    } catch (err) {
      onSyncState?.(syncStatusFromError(err));
      setDeleteError(err instanceof Error ? err.message : 'Failed to delete workspace.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="mx-auto max-w-[640px] space-y-6">
      <section className="border-b border-border-subtle pb-4">
        <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-cherry">
          Configuration
        </p>
        <h1 className="mt-1 font-display text-[28px] font-medium leading-tight text-ink">
          Workspace Settings
        </h1>
        <p className="mt-1 text-[14px] text-ink-secondary">
          {isOwner
            ? 'Update workspace identity or permanently delete this workspace.'
            : 'Read-only workspace configuration. Only Owners can modify settings.'}
        </p>
      </section>

      {error ? <ErrorBanner title="Save failed" message={error} /> : null}

      {savedNotice ? (
        <div
          role="status"
          className="rounded-[6px] border border-status-online-fg/20 bg-status-online-bg px-4 py-2.5 text-[13px] font-medium text-status-online-fg"
        >
          Workspace settings saved.
        </div>
      ) : null}

      <form
        onSubmit={(e) => void handleSave(e)}
        className="space-y-4 rounded-[8px] border border-border-subtle bg-paper p-6"
      >
        <Input
          label="Workspace name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          readOnly={!isOwner}
          required
        />
        <Input
          label="Description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          readOnly={!isOwner}
          placeholder="Optional description"
        />

        {isOwner ? (
          <div className="flex justify-end pt-2">
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? 'Saving...' : 'Save changes'}
            </Button>
          </div>
        ) : null}
      </form>

      {isOwner ? (
        <section className="rounded-[8px] border border-status-error-fg/30 bg-status-error-bg/40 p-6">
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="mt-0.5 h-5 w-5 shrink-0 text-status-error-fg"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <div className="flex-1">
              <h2 className="text-[15px] font-semibold text-status-error-fg">Danger Zone</h2>
              <p className="mt-1 text-[13px] text-ink-secondary">
                Permanently deleting{' '}
                <span className="font-semibold text-ink">{workspace.name}</span> removes all
                members, invites, and workspace records. This action cannot be undone.
              </p>
              <div className="mt-4">
                <Button
                  variant="destructive"
                  onClick={() => {
                    setConfirmName('');
                    setDeleteError(null);
                    setDeleteModalOpen(true);
                  }}
                >
                  Delete workspace
                </Button>
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {/* Destructive Confirmation Modal */}
      {deleteModalOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-workspace-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            className="fixed inset-0 bg-ink/30"
            onClick={() => setDeleteModalOpen(false)}
            aria-hidden="true"
          />
          <motion.div
            initial={{ opacity: 0, scale: 0.97, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="relative z-10 w-full max-w-[460px] rounded-[8px] border border-status-error-fg bg-paper p-6 shadow-lg"
          >
            <div className="flex items-start justify-between gap-4">
              <h2
                id="delete-workspace-title"
                className="text-[18px] font-semibold text-status-error-fg"
              >
                Confirm permanent deletion
              </h2>
              <button
                type="button"
                onClick={() => setDeleteModalOpen(false)}
                aria-label="Close modal"
                title="Close modal"
                className="rounded-[6px] p-1 text-ink-secondary hover:bg-stone hover:text-ink cursor-pointer"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>

            <p className="mt-2 text-[13px] text-ink-secondary">
              Type <span className="font-mono font-semibold text-ink">{workspace.name}</span> below
              to permanently delete this workspace.
            </p>

            {deleteError ? (
              <div className="mt-3">
                <ErrorBanner title="Deletion error" message={deleteError} />
              </div>
            ) : null}

            <form onSubmit={(e) => void handleDelete(e)} className="mt-4 space-y-4">
              <Input
                label="Workspace name confirmation"
                value={confirmName}
                onChange={(e) => setConfirmName(e.target.value)}
                placeholder={workspace.name}
                autoFocus
                required
              />
              <div className="flex justify-end gap-2">
                <Button
                  variant="secondary"
                  onClick={() => setDeleteModalOpen(false)}
                  disabled={deleting}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="destructive"
                  disabled={deleting || confirmName.trim() !== workspace.name}
                >
                  {deleting ? 'Deleting...' : 'Permanently delete'}
                </Button>
              </div>
            </form>
          </motion.div>
        </div>
      ) : null}
    </div>
  );
}
