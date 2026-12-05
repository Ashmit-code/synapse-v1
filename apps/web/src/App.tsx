import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import {
  FileText,
  FolderOpen,
  LayoutDashboard,
  LogOut,
  PenTool,
  Settings,
  User,
  Users,
} from 'lucide-react';
import { MotionConfig } from 'motion/react';
import type {
  AuthSessionResponse,
  DocumentSummary,
  SyncStatus,
  UserProfile,
  WhiteboardSummary,
  WorkspaceDetailResponse,
  WorkspaceSummary,
} from '@synapse/shared';
import { AuthScreen } from './components/auth/AuthScreen';
import { DocumentListView } from './components/documents/DocumentListView';
import { FileManagementView } from './components/files/FileManagementView';
import { ProfileSettingsView } from './components/profile/ProfileSettingsView';
import { WhiteboardListView } from './components/whiteboards/WhiteboardListView';

const DocumentEditorView = lazy(() =>
  import('./components/documents/DocumentEditorView').then((mod) => ({
    default: mod.DocumentEditorView,
  })),
);
const WhiteboardEditorView = lazy(() =>
  import('./components/whiteboards/WhiteboardEditorView').then((mod) => ({
    default: mod.WhiteboardEditorView,
  })),
);
import { AppShell, type NavItem } from './components/ui/AppShell';
import { EmptyState } from './components/ui/EmptyState';
import { ErrorBanner } from './components/ui/ErrorBanner';
import { CreateWorkspaceModal } from './components/workspace/CreateWorkspaceModal';
import { JoinInviteModal } from './components/workspace/JoinInviteModal';
import { MemberManagementView } from './components/workspace/MemberManagementView';
import { WorkspaceDashboard } from './components/workspace/WorkspaceDashboard';
import { WorkspaceSettingsView } from './components/workspace/WorkspaceSettingsView';
import {
  ApiClientError,
  fetchHealth,
  fetchSession,
  getWorkspaceDetail,
  listWorkspaces,
  logoutAccount,
} from './lib/api';
import {
  clearUserOfflineMetadata,
  getCachedProfile,
  getCachedWorkspaceDetail,
  getCachedWorkspaces,
  saveCachedProfile,
  saveCachedWorkspaceDetail,
  saveCachedWorkspaces,
} from './lib/offlineStore';

const NAV_ITEMS: NavItem[] = [
  {
    id: 'overview',
    label: 'Overview',
    icon: <LayoutDashboard className="h-4 w-4" strokeWidth={1.5} />,
  },
  { id: 'documents', label: 'Documents', icon: <FileText className="h-4 w-4" strokeWidth={1.5} /> },
  {
    id: 'whiteboards',
    label: 'Whiteboards',
    icon: <PenTool className="h-4 w-4" strokeWidth={1.5} />,
  },
  { id: 'files', label: 'Files', icon: <FolderOpen className="h-4 w-4" strokeWidth={1.5} /> },
  {
    id: 'members',
    label: 'Members & Invites',
    icon: <Users className="h-4 w-4" strokeWidth={1.5} />,
  },
  { id: 'settings', label: 'Settings', icon: <Settings className="h-4 w-4" strokeWidth={1.5} /> },
  { id: 'profile', label: 'Profile', icon: <User className="h-4 w-4" strokeWidth={1.5} /> },
];

function getInitialInviteCode(): string | null {
  if (typeof window === 'undefined') return null;
  const code = new URLSearchParams(window.location.search).get('invite');
  return code ? code.trim() : null;
}

export function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [bootstrapping, setBootstrapping] = useState(true);
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('syncing');

  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [workspaceDetail, setWorkspaceDetail] = useState<WorkspaceDetailResponse | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  const [activeNavId, setActiveNavId] = useState<string>('overview');
  const [activeDocument, setActiveDocument] = useState<DocumentSummary | null>(null);
  const [activeWhiteboard, setActiveWhiteboard] = useState<WhiteboardSummary | null>(null);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [joinModalOpen, setJoinModalOpen] = useState(false);
  const [pendingInviteCode, setPendingInviteCode] = useState<string | null>(getInitialInviteCode);

  const userId = user?.id ?? null;

  const isEditingDocument =
    (activeNavId === 'documents' && activeDocument !== null) ||
    (activeNavId === 'whiteboards' && activeWhiteboard !== null);

  const refreshHealth = useCallback(
    async (updateSyncStatus = !isEditingDocument) => {
      try {
        const h = await fetchHealth();
        if (updateSyncStatus) {
          if (h.database.status === 'connected') {
            setSyncStatus('synchronized');
          } else {
            setSyncStatus('reconnecting');
          }
        }
      } catch {
        if (updateSyncStatus) {
          setSyncStatus('offline');
        }
      }
    },
    [isEditingDocument],
  );

  const loadWorkspacesAndDetail = useCallback(
    async (preferredId?: string, updateSyncStatus = !isEditingDocument) => {
      setWorkspaceError(null);
      if (updateSyncStatus) {
        setSyncStatus('syncing');
      }
      try {
        const list = await listWorkspaces();
        setWorkspaces(list);
        await saveCachedWorkspaces(list);

        const savedWorkspaceId =
          userId && typeof window !== 'undefined'
            ? window.localStorage.getItem(`synapse:activeWorkspace:${userId}`)
            : null;
        const candidateId = preferredId ?? savedWorkspaceId ?? undefined;
        const targetId =
          candidateId && list.some((w) => w.id === candidateId)
            ? candidateId
            : (list[0]?.id ?? null);
        setActiveWorkspaceId(targetId);

        if (targetId) {
          if (userId && typeof window !== 'undefined') {
            window.localStorage.setItem(`synapse:activeWorkspace:${userId}`, targetId);
          }
          const detail = await getWorkspaceDetail(targetId);
          setWorkspaceDetail(detail);
          await saveCachedWorkspaceDetail(detail);
        } else {
          setWorkspaceDetail(null);
        }
        if (updateSyncStatus) {
          setSyncStatus('synchronized');
        }
      } catch (err) {
        if (err instanceof ApiClientError) {
          setWorkspaceError(err.message);
          if (updateSyncStatus) {
            setSyncStatus(err.status >= 500 ? 'reconnecting' : 'synchronized');
          }
          return;
        }
        // Network error / offline: fall back to IndexedDB workspace & detail cache (DEC-004)
        const cachedList = await getCachedWorkspaces();
        if (cachedList.length > 0) {
          setWorkspaces(cachedList);
          const savedWorkspaceId =
            userId && typeof window !== 'undefined'
              ? window.localStorage.getItem(`synapse:activeWorkspace:${userId}`)
              : null;
          const candidateId = preferredId ?? savedWorkspaceId ?? undefined;
          const targetId =
            candidateId && cachedList.some((w) => w.id === candidateId)
              ? candidateId
              : (cachedList[0]?.id ?? null);
          setActiveWorkspaceId(targetId);
          if (targetId) {
            const cachedDetail = await getCachedWorkspaceDetail(targetId);
            setWorkspaceDetail(cachedDetail);
          }
          setWorkspaceError(null);
        } else {
          setWorkspaceError('Offline and no locally cached workspaces are available yet.');
        }
        if (updateSyncStatus) {
          setSyncStatus('offline');
        }
      }
    },
    [isEditingDocument, userId],
  );

  useEffect(() => {
    const onOnline = () => {
      setIsOffline(false);
      void refreshHealth();
      if (userId) {
        void loadWorkspacesAndDetail(activeWorkspaceId ?? undefined);
      }
    };
    const onOffline = () => {
      setIsOffline(true);
      setSyncStatus('offline');
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [activeWorkspaceId, loadWorkspacesAndDetail, refreshHealth, userId]);

  useEffect(() => {
    const controller = new AbortController();
    Promise.allSettled([fetchHealth(controller.signal), fetchSession(controller.signal)])
      .then(async ([healthRes, sessionRes]) => {
        if (controller.signal.aborted) return;

        if (healthRes.status === 'fulfilled') {
          setSyncStatus(
            healthRes.value.database.status === 'connected' ? 'synchronized' : 'reconnecting',
          );
        } else {
          setSyncStatus('offline');
        }

        if (sessionRes.status === 'fulfilled') {
          setUser(sessionRes.value.user);
          await saveCachedProfile(sessionRes.value.user);
        } else {
          const reason = sessionRes.reason;
          if (reason instanceof ApiClientError && reason.status === 401) {
            setUser(null);
            await clearUserOfflineMetadata();
          } else {
            // Network/offline failure: restore cached profile snapshot from IndexedDB (DEC-004)
            const cachedUser = await getCachedProfile();
            if (!controller.signal.aborted) {
              setUser(cachedUser);
              if (cachedUser) {
                setSyncStatus(navigator.onLine ? 'reconnecting' : 'offline');
              }
            }
          }
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setBootstrapping(false);
        }
      });

    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;

    const loadInitial = async () => {
      const savedWorkspaceId =
        typeof window !== 'undefined'
          ? window.localStorage.getItem(`synapse:activeWorkspace:${userId}`)
          : null;
      try {
        const list = await listWorkspaces();
        if (cancelled) return;
        setWorkspaces(list);
        await saveCachedWorkspaces(list);

        const targetId =
          savedWorkspaceId && list.some((w) => w.id === savedWorkspaceId)
            ? savedWorkspaceId
            : (list[0]?.id ?? null);
        setActiveWorkspaceId(targetId);

        if (targetId) {
          if (typeof window !== 'undefined') {
            window.localStorage.setItem(`synapse:activeWorkspace:${userId}`, targetId);
          }
          const detail = await getWorkspaceDetail(targetId);
          if (!cancelled) {
            setWorkspaceDetail(detail);
            await saveCachedWorkspaceDetail(detail);
          }
        } else {
          setWorkspaceDetail(null);
        }
        if (!cancelled) {
          setWorkspaceError(null);
          setSyncStatus('synchronized');
        }
      } catch (err: unknown) {
        if (cancelled) return;
        if (err instanceof ApiClientError) {
          setWorkspaceError(err.message);
          setSyncStatus(err.status >= 500 ? 'reconnecting' : 'synchronized');
          return;
        }
        const cachedList = await getCachedWorkspaces();
        if (cancelled) return;
        if (cachedList.length > 0) {
          setWorkspaces(cachedList);
          const targetId =
            savedWorkspaceId && cachedList.some((w) => w.id === savedWorkspaceId)
              ? savedWorkspaceId
              : (cachedList[0]?.id ?? null);
          setActiveWorkspaceId(targetId);
          if (targetId) {
            const cachedDetail = await getCachedWorkspaceDetail(targetId);
            if (!cancelled) setWorkspaceDetail(cachedDetail);
          }
          setWorkspaceError(null);
        } else {
          setWorkspaceError('Offline and no locally cached workspaces are available yet.');
        }
        setSyncStatus('offline');
      }
    };

    void loadInitial();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const handleAuthenticated = (session: AuthSessionResponse) => {
    setUser(session.user);
    void saveCachedProfile(session.user);
    setSyncStatus('synchronized');
  };

  const handleSelectWorkspace = async (workspaceId: string) => {
    setActiveWorkspaceId(workspaceId);
    if (user?.id && typeof window !== 'undefined') {
      window.localStorage.setItem(`synapse:activeWorkspace:${user.id}`, workspaceId);
    }
    setActiveDocument(null);
    setActiveWhiteboard(null);
    setSyncStatus('syncing');
    try {
      const detail = await getWorkspaceDetail(workspaceId);
      setWorkspaceDetail(detail);
      await saveCachedWorkspaceDetail(detail);
      setWorkspaceError(null);
      setSyncStatus('synchronized');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setWorkspaceError(err.message);
        setSyncStatus('reconnecting');
        return;
      }
      const cachedDetail = await getCachedWorkspaceDetail(workspaceId);
      if (cachedDetail) {
        setWorkspaceDetail(cachedDetail);
        setWorkspaceError(null);
      } else {
        setWorkspaceError('Offline: workspace details are not cached locally yet.');
      }
      setSyncStatus('offline');
    }
  };

  const handleLogout = async () => {
    try {
      await logoutAccount();
    } catch {
      // Proceed with local logout even if offline
    } finally {
      if (user?.id && typeof window !== 'undefined') {
        window.localStorage.removeItem(`synapse:activeWorkspace:${user.id}`);
      }
      await clearUserOfflineMetadata();
      setUser(null);
      setWorkspaces([]);
      setActiveWorkspaceId(null);
      setActiveDocument(null);
      setActiveWhiteboard(null);
      setWorkspaceDetail(null);
      setActiveNavId('overview');
    }
  };

  if (bootstrapping) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-alabaster text-ink">
        <div className="space-y-3 text-center">
          <div className="mx-auto h-9 w-9 rounded-[6px] bg-cherry font-display text-[20px] font-semibold leading-9 text-white">
            S
          </div>
          <p className="text-[13px] font-medium text-ink-secondary">Loading SYNAPSE...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <MotionConfig reducedMotion="user">
        <AuthScreen
          isOffline={isOffline}
          pendingInviteCode={pendingInviteCode}
          onAuthenticated={handleAuthenticated}
        />
      </MotionConfig>
    );
  }

  const activeWorkspace =
    workspaces.find((w) => w.id === activeWorkspaceId) ?? workspaceDetail?.workspace ?? null;
  const activeNav = NAV_ITEMS.find((item) => item.id === activeNavId) ?? NAV_ITEMS[0]!;
  const roleLabel = activeWorkspace
    ? activeWorkspace.role.charAt(0).toUpperCase() + activeWorkspace.role.slice(1)
    : 'Member';

  return (
    <MotionConfig reducedMotion="user">
      <AppShell
        workspaceName={activeWorkspace?.name ?? 'No Workspace'}
        roleLabel={roleLabel}
        breadcrumb={
          activeNavId === 'documents' && activeDocument
            ? `${activeWorkspace?.name ?? 'SYNAPSE'} / Documents / ${activeDocument.title}`
            : activeNavId === 'whiteboards' && activeWhiteboard
              ? `${activeWorkspace?.name ?? 'SYNAPSE'} / Whiteboards / ${activeWhiteboard.title}`
              : `${activeWorkspace?.name ?? 'SYNAPSE'} / ${activeNav.label}`
        }
        syncStatus={syncStatus}
        navItems={NAV_ITEMS}
        activeNavId={activeNavId}
        onSelectNav={(id) => {
          setActiveNavId(id);
          setActiveDocument(null);
          setActiveWhiteboard(null);
          if (id === 'members' && activeWorkspaceId && !isOffline) {
            void loadWorkspacesAndDetail(activeWorkspaceId, true);
          }
        }}
        railFooter={
          <div className="flex items-center justify-between gap-2 px-2">
            <button
              type="button"
              onClick={() => setActiveNavId('profile')}
              className="min-w-0 text-left cursor-pointer"
            >
              <p className="truncate text-[13px] font-medium text-ink">{user.displayName}</p>
              <p className="truncate font-mono text-[11px] text-ink-muted">{user.email}</p>
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              aria-label="Sign out"
              title="Sign out"
              className="rounded-[6px] p-1.5 text-ink-secondary hover:bg-stone hover:text-ink cursor-pointer"
            >
              <LogOut className="h-4 w-4" strokeWidth={1.5} />
            </button>
          </div>
        }
      >
        {workspaceError ? (
          <div className="mx-auto mb-5 max-w-[960px]">
            <ErrorBanner
              title="Workspace sync error"
              message={workspaceError}
              onRetry={() => void loadWorkspacesAndDetail(activeWorkspaceId ?? undefined)}
            />
          </div>
        ) : null}

        {activeNavId === 'overview' ? (
          <WorkspaceDashboard
            workspaces={workspaces}
            activeWorkspace={activeWorkspace}
            onSelectWorkspace={(id) => void handleSelectWorkspace(id)}
            onOpenCreateWorkspace={() => setCreateModalOpen(true)}
            onOpenJoinInvite={() => setJoinModalOpen(true)}
            onNavigate={setActiveNavId}
          />
        ) : activeNavId === 'documents' ? (
          activeWorkspace ? (
            activeDocument ? (
              <Suspense
                fallback={
                  <div
                    className="mx-auto max-w-[960px] space-y-4"
                    aria-busy="true"
                    aria-label="Loading document editor"
                  >
                    <div className="h-10 w-64 animate-pulse rounded-[6px] bg-stone" />
                    <div className="h-[420px] animate-pulse rounded-[8px] bg-stone" />
                  </div>
                }
              >
                <DocumentEditorView
                  key={activeDocument.id}
                  workspaceId={activeWorkspace.id}
                  document={activeDocument}
                  role={activeWorkspace.role}
                  user={user}
                  onBack={() => setActiveDocument(null)}
                  onDocumentUpdated={setActiveDocument}
                  onSyncState={setSyncStatus}
                />
              </Suspense>
            ) : (
              <DocumentListView
                workspace={activeWorkspace}
                isOffline={isOffline}
                onOpenDocument={(doc) => setActiveDocument(doc)}
                onSyncState={setSyncStatus}
              />
            )
          ) : (
            <EmptyState
              icon={<FileText className="h-6 w-6" strokeWidth={1.5} />}
              title="Select or create a workspace first"
              description="Collaborative documents live inside a shared workspace."
              actionLabel="Create workspace"
              onAction={() => setCreateModalOpen(true)}
            />
          )
        ) : activeNavId === 'whiteboards' ? (
          activeWorkspace ? (
            activeWhiteboard ? (
              <Suspense
                fallback={
                  <div
                    className="mx-auto max-w-[1160px] space-y-4"
                    aria-busy="true"
                    aria-label="Loading whiteboard editor"
                  >
                    <div className="h-10 w-64 animate-pulse rounded-[6px] bg-stone" />
                    <div className="h-[480px] animate-pulse rounded-[8px] bg-stone" />
                  </div>
                }
              >
                <WhiteboardEditorView
                  key={activeWhiteboard.id}
                  workspaceId={activeWorkspace.id}
                  whiteboard={activeWhiteboard}
                  role={activeWorkspace.role}
                  user={user}
                  onBack={() => setActiveWhiteboard(null)}
                  onWhiteboardUpdated={setActiveWhiteboard}
                  onSyncState={setSyncStatus}
                />
              </Suspense>
            ) : (
              <WhiteboardListView
                workspace={activeWorkspace}
                isOffline={isOffline}
                onOpenWhiteboard={(wb) => setActiveWhiteboard(wb)}
                onSyncState={setSyncStatus}
              />
            )
          ) : (
            <EmptyState
              icon={<PenTool className="h-6 w-6" strokeWidth={1.5} />}
              title="Select or create a workspace first"
              description="Collaborative whiteboards live inside a shared workspace."
              actionLabel="Create workspace"
              onAction={() => setCreateModalOpen(true)}
            />
          )
        ) : activeNavId === 'files' ? (
          activeWorkspace ? (
            <FileManagementView
              key={activeWorkspace.id}
              workspace={activeWorkspace}
              isOffline={isOffline}
              onOpenImportedDocument={(doc) => {
                setActiveNavId('documents');
                setActiveDocument(doc);
              }}
              onSyncState={setSyncStatus}
            />
          ) : (
            <EmptyState
              icon={<FolderOpen className="h-6 w-6" strokeWidth={1.5} />}
              title="Select or create a workspace first"
              description="Workspace files, PDFs, and document imports live inside a shared workspace."
              actionLabel="Create workspace"
              onAction={() => setCreateModalOpen(true)}
            />
          )
        ) : activeNavId === 'members' ? (
          activeWorkspace && workspaceDetail ? (
            <MemberManagementView
              workspace={activeWorkspace}
              currentUserId={user.id}
              members={workspaceDetail.members}
              invites={workspaceDetail.invites}
              onRefresh={async () => {
                await loadWorkspacesAndDetail(activeWorkspace.id);
              }}
              onSyncState={setSyncStatus}
            />
          ) : (
            <EmptyState
              icon={<Users className="h-6 w-6" strokeWidth={1.5} />}
              title="Select or create a workspace first"
              description="Workspace members and invite links are managed per workspace."
              actionLabel="Create workspace"
              onAction={() => setCreateModalOpen(true)}
            />
          )
        ) : activeNavId === 'settings' ? (
          activeWorkspace ? (
            <WorkspaceSettingsView
              key={activeWorkspace.id}
              workspace={activeWorkspace}
              onUpdated={() => void loadWorkspacesAndDetail(activeWorkspace.id)}
              onDeleted={() => void loadWorkspacesAndDetail()}
              onSyncState={setSyncStatus}
            />
          ) : (
            <EmptyState
              icon={<Settings className="h-6 w-6" strokeWidth={1.5} />}
              title="No workspace selected"
              description="Create or join a workspace to configure its settings."
              actionLabel="Create workspace"
              onAction={() => setCreateModalOpen(true)}
            />
          )
        ) : activeNavId === 'profile' ? (
          <ProfileSettingsView
            user={user}
            onUserUpdated={(updated) => {
              setUser(updated);
              void saveCachedProfile(updated);
            }}
            onLogout={handleLogout}
            onSyncState={setSyncStatus}
          />
        ) : (
          <EmptyState
            icon={<FileText className="h-6 w-6" strokeWidth={1.5} />}
            title={`${activeNav.label} is not available`}
            description="Return to your workspace overview to continue."
            actionLabel="Return to Overview"
            onAction={() => setActiveNavId('overview')}
          />
        )}
      </AppShell>

      {createModalOpen ? (
        <CreateWorkspaceModal
          onClose={() => setCreateModalOpen(false)}
          onCreated={(ws) => {
            setCreateModalOpen(false);
            void loadWorkspacesAndDetail(ws.id);
          }}
          onSyncState={setSyncStatus}
        />
      ) : null}

      {joinModalOpen || pendingInviteCode ? (
        <JoinInviteModal
          initialCode={pendingInviteCode ?? ''}
          onClose={() => {
            setJoinModalOpen(false);
            setPendingInviteCode(null);
          }}
          onJoined={(workspaceId) => {
            setJoinModalOpen(false);
            setPendingInviteCode(null);
            if (window.location.search.includes('invite=')) {
              window.history.replaceState({}, '', window.location.pathname);
            }
            void loadWorkspacesAndDetail(workspaceId);
          }}
          onSyncState={setSyncStatus}
        />
      ) : null}
    </MotionConfig>
  );
}

export default App;
