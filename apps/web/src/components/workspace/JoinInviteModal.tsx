import { useEffect, useState, type FormEvent } from 'react';
import { KeyRound, X } from 'lucide-react';
import { motion } from 'motion/react';
import type { InvitePreviewResponse, SyncStatus } from '@synapse/shared';
import { acceptInvite, previewInvite, syncStatusFromError } from '../../lib/api';
import { Button } from '../ui/Button';
import { ErrorBanner } from '../ui/ErrorBanner';
import { Input } from '../ui/Input';

export interface JoinInviteModalProps {
  initialCode?: string;
  onClose: () => void;
  onJoined: (workspaceId: string) => void;
  onSyncState?: (state: SyncStatus) => void;
}

function extractInviteCode(raw: string): string {
  const trimmed = raw.trim();
  try {
    const url = new URL(trimmed);
    const param = url.searchParams.get('invite');
    if (param) return param.trim();
  } catch {
    // not a URL, treat as direct code
  }
  return trimmed;
}

export function JoinInviteModal({
  initialCode = '',
  onClose,
  onJoined,
  onSyncState,
}: JoinInviteModalProps) {
  const [rawCode, setRawCode] = useState(initialCode);
  const [preview, setPreview] = useState<InvitePreviewResponse | null>(null);
  const [loading, setLoading] = useState(() => Boolean(extractInviteCode(initialCode)));
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    const code = extractInviteCode(initialCode);
    if (!code) return;
    let cancelled = false;
    previewInvite(code)
      .then((data) => {
        if (!cancelled) setPreview(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to verify invite code.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialCode]);

  const handleLookup = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setPreview(null);
    const code = extractInviteCode(rawCode);
    if (!code) {
      setError('Please paste an invite code or link.');
      return;
    }

    setLoading(true);
    try {
      const data = await previewInvite(code);
      setPreview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify invite code.');
    } finally {
      setLoading(false);
    }
  };

  const handleAccept = async () => {
    if (!preview) return;
    setError(null);
    setJoining(true);
    onSyncState?.('syncing');
    try {
      const result = await acceptInvite(preview.code);
      onSyncState?.('synchronized');
      onJoined(result.workspaceId);
    } catch (err) {
      onSyncState?.(syncStatusFromError(err));
      setError(err instanceof Error ? err.message : 'Failed to join workspace.');
    } finally {
      setJoining(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="join-invite-title"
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
          <div className="flex items-center gap-2.5">
            <KeyRound className="h-5 w-5 text-cherry" strokeWidth={1.5} aria-hidden="true" />
            <div>
              <h2 id="join-invite-title" className="text-[20px] font-semibold text-ink">
                Join workspace via invite
              </h2>
              <p className="mt-0.5 text-[13px] text-ink-secondary">
                Paste an invite link or code shared by a workspace Owner.
              </p>
            </div>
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
            <ErrorBanner title="Invite error" message={error} />
          </div>
        ) : null}

        <form onSubmit={(e) => void handleLookup(e)} className="mt-5 space-y-4">
          <Input
            label="Invite code or link"
            placeholder="e.g. syn_abc123... or full invite URL"
            value={rawCode}
            onChange={(e) => setRawCode(e.target.value)}
            className="font-mono text-[13px]"
            autoFocus
          />

          {preview ? (
            <div className="rounded-[6px] border border-border-subtle bg-alabaster p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[15px] font-semibold text-ink">{preview.workspaceName}</p>
                <span className="rounded-[3px] bg-cherry-tint px-2 py-0.5 font-mono text-[11px] font-medium uppercase text-cherry">
                  {preview.role}
                </span>
              </div>
              {preview.workspaceDescription ? (
                <p className="mt-1 text-[13px] text-ink-secondary">
                  {preview.workspaceDescription}
                </p>
              ) : null}
              <p className="mt-2 font-mono text-[11px] text-ink-muted">
                Expires {new Date(preview.expiresAt).toLocaleString()}
              </p>
            </div>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={onClose} disabled={loading || joining}>
              Cancel
            </Button>
            {preview ? (
              <Button
                type="button"
                variant="primary"
                onClick={() => void handleAccept()}
                disabled={joining}
              >
                {joining
                  ? 'Joining...'
                  : preview.alreadyMember
                    ? 'Open workspace'
                    : 'Accept & join workspace'}
              </Button>
            ) : (
              <Button type="submit" variant="primary" disabled={loading}>
                {loading ? 'Checking...' : 'Verify invite'}
              </Button>
            )}
          </div>
        </form>
      </motion.div>
    </div>
  );
}
