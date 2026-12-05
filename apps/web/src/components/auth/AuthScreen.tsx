import { useState, type FormEvent } from 'react';
import { WifiOff } from 'lucide-react';
import { motion } from 'motion/react';
import type { AuthSessionResponse } from '@synapse/shared';
import { ApiClientError, loginAccount, registerAccount } from '../../lib/api';
import { Button } from '../ui/Button';
import { ErrorBanner } from '../ui/ErrorBanner';
import { Input } from '../ui/Input';

export interface AuthScreenProps {
  isOffline: boolean;
  pendingInviteCode: string | null;
  onAuthenticated: (session: AuthSessionResponse) => void;
}

export function AuthScreen({ isOffline, pendingInviteCode, onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    if (!email.trim()) {
      setError('Email address is required.');
      return;
    }
    if (mode === 'register' && displayName.trim().length < 2) {
      setError('Display name must be at least 2 characters.');
      return;
    }
    if (password.length < 8 && mode === 'register') {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (!password) {
      setError('Password is required.');
      return;
    }

    setSubmitting(true);
    try {
      const session =
        mode === 'login'
          ? await loginAccount({ email: email.trim(), password })
          : await registerAccount({
              email: email.trim(),
              displayName: displayName.trim(),
              password,
            });
      onAuthenticated(session);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Unable to reach server. Please check your connection.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-alabaster text-ink lg:flex-row">
      {/* Left 45% Editorial Brand Panel */}
      <aside className="flex flex-col justify-between border-b border-border-subtle bg-alabaster p-8 lg:w-[45%] lg:border-r lg:border-b-0 lg:p-14">
        <div className="flex items-center gap-3">
          <span
            className="flex h-9 w-9 items-center justify-center rounded-[6px] bg-cherry font-display text-[20px] font-semibold text-white"
            aria-hidden="true"
          >
            S
          </span>
          <div>
            <p className="font-display text-[22px] font-semibold leading-none tracking-[-0.015em] text-ink">
              SYNAPSE
            </p>
            <p className="mt-1 text-[11px] font-bold uppercase tracking-[0.08em] text-ink-muted">
              Collaborative Workspace
            </p>
          </div>
        </div>

        <div className="my-10 max-w-[42ch] lg:my-0">
          <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-cherry">
            Offline-First · Real-Time
          </p>
          <h1 className="mt-3 font-display text-[36px] font-medium leading-[1.15] tracking-[-0.02em] text-ink">
            Calm, durable collaboration for documents and visual thinking.
          </h1>
          <p className="mt-4 text-[15px] leading-relaxed text-ink-secondary">
            Work across shared workspaces with role-based permissions, local resilience, and durable
            persistence.
          </p>
        </div>

        <div className="flex items-center gap-4 text-[12px] text-ink-muted">
          <span className="font-mono">Alabaster · Cherry · Ink</span>
        </div>
      </aside>

      {/* Right 55% Form Surface */}
      <main className="flex flex-1 items-center justify-center p-6 lg:w-[55%] lg:p-14">
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
          className="w-full max-w-[440px] rounded-[8px] border border-border-subtle bg-paper p-7 md:p-9"
        >
          {isOffline ? (
            <div
              role="status"
              className="mb-5 flex items-start gap-2.5 rounded-[6px] border border-status-offline-fg/20 bg-status-offline-bg px-3.5 py-3 text-[13px] text-status-offline-fg"
            >
              <WifiOff className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
              <p>
                You are offline. Sign in requires a network connection unless a local session is
                already cached.
              </p>
            </div>
          ) : null}

          {pendingInviteCode ? (
            <div className="mb-5 rounded-[6px] border border-cherry/25 bg-cherry-tint px-3.5 py-2.5 text-[13px] text-ink">
              Sign in or create an account to accept invite{' '}
              <span className="font-mono font-semibold text-cherry">{pendingInviteCode}</span>.
            </div>
          ) : null}

          {/* Mode Tabs */}
          <div
            role="tablist"
            aria-label="Authentication mode"
            className="mb-6 grid grid-cols-2 rounded-[6px] border border-border-subtle bg-alabaster p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={[
                'h-8 rounded-[4px] text-[13px] font-medium transition-colors duration-[140ms] cursor-pointer',
                mode === 'login'
                  ? 'bg-paper text-cherry shadow-xs'
                  : 'text-ink-secondary hover:text-ink',
              ].join(' ')}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={[
                'h-8 rounded-[4px] text-[13px] font-medium transition-colors duration-[140ms] cursor-pointer',
                mode === 'register'
                  ? 'bg-paper text-cherry shadow-xs'
                  : 'text-ink-secondary hover:text-ink',
              ].join(' ')}
            >
              Create account
            </button>
          </div>

          <h2 className="font-display text-[26px] font-medium leading-tight text-ink">
            {mode === 'login' ? 'Welcome back' : 'Create your account'}
          </h2>
          <p className="mt-1 text-[13px] text-ink-secondary">
            {mode === 'login'
              ? 'Sign in with your SYNAPSE email and password.'
              : 'Register to create workspaces or join a collaborator invite.'}
          </p>

          {error ? (
            <div className="mt-4">
              <ErrorBanner title="Authentication error" message={error} />
            </div>
          ) : null}

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4" noValidate>
            {mode === 'register' ? (
              <Input
                label="Display name"
                name="displayName"
                autoComplete="name"
                placeholder="e.g. Ashmit"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required
              />
            ) : null}

            <Input
              label="Email address"
              name="email"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />

            <Input
              label="Password"
              name="password"
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              placeholder={mode === 'register' ? 'Minimum 8 characters' : 'Enter your password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />

            <Button
              type="submit"
              variant="primary"
              size="lg"
              className="mt-2 w-full"
              disabled={submitting || isOffline}
            >
              {submitting
                ? mode === 'login'
                  ? 'Signing in...'
                  : 'Creating account...'
                : mode === 'login'
                  ? 'Sign in'
                  : 'Create account'}
            </Button>
          </form>
        </motion.div>
      </main>
    </div>
  );
}
