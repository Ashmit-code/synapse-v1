import { useEffect, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { motion } from 'motion/react';
import type { SyncStatus, WorkspaceSummary } from '@synapse/shared';
import { createWorkspace, syncStatusFromError } from '../../lib/api';
import { Button } from '../ui/Button';
import { ErrorBanner } from '../ui/ErrorBanner';
import { Input } from '../ui/Input';

export interface CreateWorkspaceModalProps {
  onClose: () => void;
  onCreated: (workspace: WorkspaceSummary) => void;
  onSyncState?: (state: SyncStatus) => void;
}

export function CreateWorkspaceModal({
  onClose,
  onCreated,
  onSyncState,
}: CreateWorkspaceModalProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (name.trim().length < 2) {
      setError('Workspace name must be at least 2 characters.');
      return;
    }

    setSubmitting(true);
    onSyncState?.('syncing');
    try {
      const workspace = await createWorkspace({
        name: name.trim(),
        description: description.trim(),
      });
      onSyncState?.('synchronized');
      onCreated(workspace);
    } catch (err) {
      onSyncState?.(syncStatusFromError(err));
      setError(err instanceof Error ? err.message : 'Failed to create workspace.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-workspace-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div className="fixed inset-0 bg-ink/30" onClick={onClose} aria-hidden="true" />
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 6 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        className="relative z-10 w-full max-w-[480px] rounded-[8px] border border-ink bg-paper p-6 shadow-lg"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="create-workspace-title" className="text-[20px] font-semibold text-ink">
              Create workspace
            </h2>
            <p className="mt-1 text-[13px] text-ink-secondary">
              You will be assigned as the Owner and can invite collaborators anytime.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            title="Close modal"
            className="rounded-[6px] p-1.5 text-ink-secondary hover:bg-stone hover:text-ink cursor-pointer"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        {error ? (
          <div className="mt-4">
            <ErrorBanner title="Could not create workspace" message={error} />
          </div>
        ) : null}

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
          <Input
            label="Workspace name"
            placeholder="e.g. Architecture & Research"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            required
          />
          <Input
            label="Description (optional)"
            placeholder="Short summary of this shared space"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? 'Creating...' : 'Create workspace'}
            </Button>
          </div>
        </form>
      </motion.div>
    </div>
  );
}
