import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AuthScreen } from '../components/auth/AuthScreen';
import { DocumentListView } from '../components/documents/DocumentListView';
import { AppShell } from '../components/ui/AppShell';
import { Button } from '../components/ui/Button';
import { ErrorBanner } from '../components/ui/ErrorBanner';
import { Input } from '../components/ui/Input';
import { SyncStatusPill } from '../components/ui/SyncStatusPill';
import { VersionHistoryDrawer } from '../components/versions/VersionHistoryDrawer';
import { MemberManagementView } from '../components/workspace/MemberManagementView';
import { WorkspaceDashboard } from '../components/workspace/WorkspaceDashboard';
import { WorkspaceSettingsView } from '../components/workspace/WorkspaceSettingsView';

describe('@synapse/web UI foundation', () => {
  it('renders Button with accessible text and disabled state', () => {
    render(<Button disabled>Save Document</Button>);
    const btn = screen.getByRole('button', { name: 'Save Document' });
    expect(btn).toBeDisabled();
  });

  it('renders Input with label and error alert', () => {
    render(<Input label="Workspace Name" error="Workspace name is required" />);
    const input = screen.getByLabelText('Workspace Name');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Workspace name is required');
  });

  it('renders SyncStatusPill with polite live region and exact DEC-002 copy', () => {
    render(<SyncStatusPill status="offline" />);
    const pill = screen.getByRole('status');
    expect(pill).toHaveAttribute('aria-live', 'polite');
    expect(pill).toHaveTextContent('Offline (unsynced local changes)');
  });

  it('opens and closes mobile drawer via Escape in AppShell and handles ErrorBanner retry', () => {
    const onSelectNav = vi.fn();
    const onRetry = vi.fn();

    render(
      <AppShell
        workspaceName="Test Workspace"
        breadcrumb="Test / Overview"
        syncStatus="synchronized"
        navItems={[{ id: 'overview', label: 'Overview', icon: <span>*</span> }]}
        activeNavId="overview"
        onSelectNav={onSelectNav}
      >
        <ErrorBanner message="Server unavailable" onRetry={onRetry} />
      </AppShell>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Open navigation menu' }));
    expect(screen.getByRole('dialog', { name: 'Workspace navigation' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Workspace navigation' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('V1 Workspace')).not.toBeInTheDocument();
  });

  it('omits diagnostics panel and redundant labels from WorkspaceDashboard', () => {
    const ws = {
      id: 'ws-1',
      name: 'Alpha Team',
      description: 'Shared workspace',
      role: 'owner' as const,
      memberCount: 2,
      createdBy: 'u-1',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    render(
      <WorkspaceDashboard
        workspaces={[ws]}
        activeWorkspace={ws}
        onSelectWorkspace={vi.fn()}
        onOpenCreateWorkspace={vi.fn()}
        onOpenJoinInvite={vi.fn()}
        onNavigate={vi.fn()}
      />,
    );

    expect(screen.getByRole('heading', { name: 'Alpha Team' })).toBeInTheDocument();
    expect(screen.queryByText('Server & Database Connectivity')).not.toBeInTheDocument();
    expect(screen.queryByText('/api/health')).not.toBeInTheDocument();
    expect(screen.queryByText('Workspace Overview')).not.toBeInTheDocument();
  });

  it('masks active invite codes by default and hides revoked invite code values', () => {
    const ws = {
      id: 'ws-1',
      name: 'Alpha Team',
      description: '',
      role: 'owner' as const,
      memberCount: 1,
      createdBy: 'u-1',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    render(
      <MemberManagementView
        workspace={ws}
        currentUserId="u-1"
        members={[
          {
            id: 'm-1',
            userId: 'u-1',
            email: 'owner@synapse.test',
            displayName: 'Owner',
            role: 'owner',
            joinedAt: new Date().toISOString(),
          },
        ]}
        invites={[
          {
            id: 'inv-active',
            workspaceId: 'ws-1',
            code: 'syn_active_secret_123',
            role: 'editor',
            expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
            maxUses: null,
            useCount: 0,
            revokedAt: null,
            createdAt: new Date().toISOString(),
          },
          {
            id: 'inv-revoked',
            workspaceId: 'ws-1',
            code: 'syn_revoked_secret_456',
            role: 'viewer',
            expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
            maxUses: 1,
            useCount: 0,
            revokedAt: new Date().toISOString(),
            createdAt: new Date().toISOString(),
          },
        ]}
        onRefresh={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(screen.queryByText('syn_active_secret_123')).not.toBeInTheDocument();
    expect(screen.queryByText('syn_revoked_secret_456')).not.toBeInTheDocument();
    expect(screen.getByText('Hidden')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reveal invite code' }));
    expect(screen.getByText('syn_active_secret_123')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Hide invite code' }));
    expect(screen.queryByText('syn_active_secret_123')).not.toBeInTheDocument();
  });

  it('places document deletion inside a secondary menu with confirmation', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/documents') && (!init?.method || init.method === 'GET')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              documents: [
                {
                  id: 'doc-1',
                  workspaceId: 'ws-1',
                  title: 'Design Spec',
                  pageCount: 1,
                  createdBy: 'u-1',
                  updatedBy: 'u-1',
                  updatedByName: 'Owner',
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ deleted: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });

    render(
      <DocumentListView
        workspace={{
          id: 'ws-1',
          name: 'Alpha Team',
          description: '',
          role: 'owner',
          memberCount: 1,
          createdBy: 'u-1',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }}
        onOpenDocument={vi.fn()}
        onSyncState={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Design Spec')).toBeInTheDocument();
    });

    expect(screen.queryByRole('menuitem', { name: 'Delete document' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Design Spec' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete document' }));
    expect(screen.getByText('Permanently delete this document?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect(screen.queryByText('Design Spec')).not.toBeInTheDocument();
    });
    fetchSpy.mockRestore();
  });

  it('hides raw snapshot IDs in VersionHistoryDrawer', () => {
    render(
      <VersionHistoryDrawer
        open={true}
        resourceKind="document"
        versions={[
          {
            id: '12345678-abcd-efgh-ijkl-1234567890ab',
            resourceId: 'doc-1',
            resourceKind: 'document',
            versionNumber: 1,
            checkpointType: 'manual',
            label: 'Initial draft',
            title: 'Spec',
            itemCount: 1,
            createdBy: 'u-1',
            createdByName: 'Owner',
            restoredFromVersionId: null,
            createdAt: new Date().toISOString(),
          },
        ]}
        loading={false}
        creating={false}
        error={null}
        selectedVersionId={null}
        canManageVersions={true}
        onClose={vi.fn()}
        onCreateCheckpoint={vi.fn()}
        onSelectVersion={vi.fn()}
      />,
    );

    expect(screen.getByText('v1')).toBeInTheDocument();
    expect(screen.queryByText('#12345678')).not.toBeInTheDocument();
  });

  it('omits V1 Workspace and PostgreSQL jargon from AuthScreen', () => {
    render(<AuthScreen isOffline={false} pendingInviteCode={null} onAuthenticated={vi.fn()} />);

    expect(screen.queryByText(/V1 Workspace/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/PostgreSQL/i)).not.toBeInTheDocument();
  });

  it('shows user-facing save notice without PostgreSQL in WorkspaceSettingsView', async () => {
    const ws = {
      id: 'ws-1',
      name: 'Alpha Team',
      description: 'Shared workspace',
      role: 'owner' as const,
      memberCount: 1,
      createdBy: 'u-1',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ workspace: { ...ws, name: 'Alpha Updated' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    render(<WorkspaceSettingsView workspace={ws} onUpdated={vi.fn()} onDeleted={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('Workspace name'), {
      target: { value: 'Alpha Updated' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(screen.getByText('Workspace settings saved.')).toBeInTheDocument();
    });
    expect(screen.queryByText(/PostgreSQL/i)).not.toBeInTheDocument();
    fetchSpy.mockRestore();
  });

  it('closes DocumentListView secondary menu on Escape and disables delete when offline', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          documents: [
            {
              id: 'doc-1',
              workspaceId: 'ws-1',
              title: 'Offline Spec',
              pageCount: 1,
              createdBy: 'u-1',
              updatedBy: 'u-1',
              updatedByName: 'Owner',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    render(
      <DocumentListView
        workspace={{
          id: 'ws-1',
          name: 'Alpha Team',
          description: '',
          role: 'owner',
          memberCount: 1,
          createdBy: 'u-1',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }}
        isOffline={true}
        onOpenDocument={vi.fn()}
        onSyncState={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Offline Spec')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Offline Spec' }));
    const deleteItem = screen.getByRole('menuitem', { name: 'Delete document' });
    expect(deleteItem).toBeDisabled();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menuitem', { name: 'Delete document' })).not.toBeInTheDocument();
    fetchSpy.mockRestore();
  });
});
