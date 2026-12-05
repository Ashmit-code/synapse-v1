import { useEffect, useState, type FormEvent } from 'react';
import { Download, HardDrive, LogOut, ShieldCheck, Trash2 } from 'lucide-react';
import type { SyncStatus, UserProfile } from '@synapse/shared';
import { changePassword, syncStatusFromError, updateProfile } from '../../lib/api';
import {
  deleteConflictCopy,
  downloadConflictCopy,
  getOfflineCacheSummary,
  getStoragePersistenceStatus,
  listConflictCopies,
  requestStoragePersistence,
  type OfflineCacheSummary,
  type OfflineConflictCopy,
  type StoragePersistenceStatus,
} from '../../lib/offlineStore';
import { Button } from '../ui/Button';
import { ErrorBanner } from '../ui/ErrorBanner';
import { Input } from '../ui/Input';

function formatBytes(bytes: number | null): string {
  if (bytes === null) return 'Unavailable';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export interface ProfileSettingsViewProps {
  user: UserProfile;
  onUserUpdated: (user: UserProfile) => void;
  onLogout: () => Promise<void>;
  onSyncState?: (state: SyncStatus) => void;
}

export function ProfileSettingsView({
  user,
  onUserUpdated,
  onLogout,
  onSyncState,
}: ProfileSettingsViewProps) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordNotice, setPasswordNotice] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const [storageStatus, setStorageStatus] = useState<StoragePersistenceStatus | null>(null);
  const [cacheSummary, setCacheSummary] = useState<OfflineCacheSummary | null>(null);
  const [conflictCopies, setConflictCopies] = useState<OfflineConflictCopy[]>([]);
  const [requestingPersist, setRequestingPersist] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      getStoragePersistenceStatus(),
      getOfflineCacheSummary(),
      listConflictCopies(),
    ]).then(([status, summary, copies]) => {
      if (cancelled) return;
      setStorageStatus(status);
      setCacheSummary(summary);
      setConflictCopies(copies);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleRequestPersistence = async () => {
    setRequestingPersist(true);
    try {
      const updated = await requestStoragePersistence();
      setStorageStatus(updated);
    } finally {
      setRequestingPersist(false);
    }
  };

  const handleDeleteConflictCopy = async (id: string) => {
    await deleteConflictCopy(id);
    setConflictCopies((prev) => prev.filter((c) => c.id !== id));
    const summary = await getOfflineCacheSummary();
    setCacheSummary(summary);
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setProfileError(null);
    setProfileNotice(null);
    setSavingProfile(true);
    onSyncState?.('syncing');
    try {
      const res = await updateProfile({ displayName: displayName.trim() });
      onSyncState?.('synchronized');
      onUserUpdated(res.user);
      setProfileNotice('Profile updated.');
    } catch (err) {
      onSyncState?.(syncStatusFromError(err));
      setProfileError(err instanceof Error ? err.message : 'Failed to update profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    setPasswordNotice(null);
    if (newPassword.length < 8) {
      setPasswordError('New password must be at least 8 characters.');
      return;
    }
    setSavingPassword(true);
    onSyncState?.('syncing');
    try {
      await changePassword({ currentPassword, newPassword });
      onSyncState?.('synchronized');
      setCurrentPassword('');
      setNewPassword('');
      setPasswordNotice('Password updated successfully.');
    } catch (err) {
      onSyncState?.(syncStatusFromError(err));
      setPasswordError(err instanceof Error ? err.message : 'Failed to update password.');
    } finally {
      setSavingPassword(false);
    }
  };

  return (
    <div className="mx-auto max-w-[640px] space-y-6">
      <section className="flex flex-wrap items-end justify-between gap-4 border-b border-border-subtle pb-4">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-cherry">Account</p>
          <h1 className="mt-1 font-display text-[28px] font-medium leading-tight text-ink">
            Profile & Security
          </h1>
          <p className="mt-1 text-[14px] text-ink-secondary">
            Manage your display identity, password, and active session.
          </p>
        </div>

        <Button variant="secondary" onClick={() => void onLogout()}>
          <LogOut className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          <span>Sign out</span>
        </Button>
      </section>

      {/* Profile Form */}
      <form
        onSubmit={(e) => void handleSaveProfile(e)}
        className="space-y-4 rounded-[8px] border border-border-subtle bg-paper p-6"
      >
        <h2 className="text-[16px] font-semibold text-ink">User Identity</h2>

        {profileError ? <ErrorBanner title="Profile error" message={profileError} /> : null}
        {profileNotice ? (
          <div
            role="status"
            className="rounded-[6px] border border-status-online-fg/20 bg-status-online-bg px-3.5 py-2 text-[13px] text-status-online-fg"
          >
            {profileNotice}
          </div>
        ) : null}

        <Input label="Email address" value={user.email} readOnly hint="Account email is fixed." />
        <Input
          label="Display name"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          required
        />

        <div className="flex justify-end pt-1">
          <Button type="submit" variant="primary" disabled={savingProfile}>
            {savingProfile ? 'Saving...' : 'Update profile'}
          </Button>
        </div>
      </form>

      {/* Password Form */}
      <form
        onSubmit={(e) => void handleChangePassword(e)}
        className="space-y-4 rounded-[8px] border border-border-subtle bg-paper p-6"
      >
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-cherry" strokeWidth={1.5} aria-hidden="true" />
          <h2 className="text-[16px] font-semibold text-ink">Change Password</h2>
        </div>

        {passwordError ? <ErrorBanner title="Password error" message={passwordError} /> : null}
        {passwordNotice ? (
          <div
            role="status"
            className="rounded-[6px] border border-status-online-fg/20 bg-status-online-bg px-3.5 py-2 text-[13px] text-status-online-fg"
          >
            {passwordNotice}
          </div>
        ) : null}

        <Input
          label="Current password"
          type="password"
          autoComplete="current-password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          required
        />
        <Input
          label="New password"
          type="password"
          autoComplete="new-password"
          placeholder="Minimum 8 characters"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          required
        />

        <div className="flex justify-end pt-1">
          <Button type="submit" variant="secondary" disabled={savingPassword}>
            {savingPassword ? 'Updating...' : 'Change password'}
          </Button>
        </div>
      </form>

      {/* Offline Storage */}
      <section className="space-y-4 rounded-[8px] border border-border-subtle bg-paper p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-cherry" strokeWidth={1.5} aria-hidden="true" />
            <h2 className="text-[16px] font-semibold text-ink">Offline Storage</h2>
          </div>

          <span
            className={[
              'rounded-[3px] px-2 py-0.5 font-mono text-[11px] font-medium',
              storageStatus?.persisted
                ? 'bg-status-online-bg text-status-online-fg'
                : 'bg-stone text-ink-secondary',
            ].join(' ')}
          >
            {storageStatus === null
              ? 'Checking...'
              : storageStatus.persisted
                ? 'Protected'
                : storageStatus.supported
                  ? 'Standard'
                  : 'Unavailable'}
          </span>
        </div>

        <p className="text-[13px] leading-relaxed text-ink-secondary">
          Your recently opened documents and workspace details are saved on this device so you can
          keep working without an internet connection.
        </p>

        <div className="grid gap-3 rounded-[6px] border border-border-subtle bg-alabaster/60 p-4 text-[13px] sm:grid-cols-3">
          <div>
            <p className="text-ink-muted">Storage Used</p>
            <p className="mt-0.5 font-mono font-medium text-ink">
              {formatBytes(storageStatus?.usageBytes ?? null)}
            </p>
          </div>
          <div>
            <p className="text-ink-muted">Offline Protection</p>
            <p className="mt-0.5 font-mono font-medium text-ink">
              {storageStatus === null
                ? 'Checking...'
                : storageStatus.persisted
                  ? 'Enabled'
                  : storageStatus.supported
                    ? 'Standard'
                    : 'Unavailable'}
            </p>
          </div>
          <div>
            <p className="text-ink-muted">Saved on Device</p>
            <p className="mt-0.5 font-mono font-medium text-ink">
              {cacheSummary
                ? `${cacheSummary.cachedWorkspaceCount} ${cacheSummary.cachedWorkspaceCount === 1 ? 'workspace' : 'workspaces'} · ${cacheSummary.cachedDocumentCount} ${cacheSummary.cachedDocumentCount === 1 ? 'document' : 'documents'}`
                : '—'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-[12px] text-ink-secondary">
            {storageStatus?.persisted
              ? 'Your browser has granted protected storage for offline work.'
              : 'Enable protected storage to help prevent your browser from clearing offline data.'}
          </span>
          <Button
            type="button"
            variant="secondary"
            disabled={requestingPersist || !storageStatus?.supported || storageStatus?.persisted}
            onClick={() => void handleRequestPersistence()}
          >
            {storageStatus?.persisted
              ? 'Protected Storage Enabled'
              : requestingPersist
                ? 'Enabling...'
                : 'Keep Offline Data Protected'}
          </Button>
        </div>

        {conflictCopies.length > 0 ? (
          <div className="space-y-2 border-t border-border-subtle pt-4">
            <p className="text-[12px] font-semibold text-status-warning-fg">
              Saved Offline Conflict Copies ({conflictCopies.length})
            </p>
            <ul className="space-y-2">
              {conflictCopies.map((copy) => (
                <li
                  key={copy.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-status-warning-fg/20 bg-status-warning-bg px-3 py-2 text-[12px]"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-ink">{copy.documentTitle}</p>
                    <p className="font-mono text-[11px] text-ink-muted">
                      {new Date(copy.createdAt).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => downloadConflictCopy(copy)}
                    >
                      <Download className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                      <span>Download</span>
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`Delete conflict copy for ${copy.documentTitle}`}
                      title={`Delete conflict copy for ${copy.documentTitle}`}
                      onClick={() => void handleDeleteConflictCopy(copy.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-status-error-fg" strokeWidth={1.5} />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
    </div>
  );
}
