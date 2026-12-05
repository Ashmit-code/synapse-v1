/**
 * Shared types, RBAC constants, sync state definitions, and collaborator tokens
 * for SYNAPSE V1 (DEC-002, DEC-008, DEC-012).
 */

export type SyncStatus =
  'synchronized' | 'saved_locally' | 'syncing' | 'reconnecting' | 'offline' | 'conflict';

export const SYNC_STATUS_LABELS: Record<SyncStatus, string> = {
  synchronized: 'Synchronized',
  saved_locally: 'Saved locally / Persisting to server',
  syncing: 'Syncing',
  reconnecting: 'Reconnecting',
  offline: 'Offline (unsynced local changes)',
  conflict: 'Sync Conflict',
};

export interface ServerPersistedAckPayload {
  type: 'server_persisted';
  documentId: string;
  sequenceId: number;
  stateVector: number[];
  persistedAt: string;
}

export function parseServerPersistedAck(raw: string): ServerPersistedAckPayload | null {
  try {
    const parsed = JSON.parse(raw) as Partial<ServerPersistedAckPayload> | null;
    if (
      !parsed ||
      parsed.type !== 'server_persisted' ||
      typeof parsed.documentId !== 'string' ||
      typeof parsed.sequenceId !== 'number' ||
      !Array.isArray(parsed.stateVector) ||
      typeof parsed.persistedAt !== 'string'
    ) {
      return null;
    }
    return parsed as ServerPersistedAckPayload;
  } catch {
    return null;
  }
}

export interface CheckPersistedPayload {
  type: 'check_persisted';
  documentId: string;
}

export function parseCheckPersisted(raw: string): CheckPersistedPayload | null {
  try {
    const parsed = JSON.parse(raw) as Partial<CheckPersistedPayload> | null;
    if (!parsed || parsed.type !== 'check_persisted' || typeof parsed.documentId !== 'string') {
      return null;
    }
    return parsed as CheckPersistedPayload;
  } catch {
    return null;
  }
}

export type WorkspaceRole = 'owner' | 'editor' | 'viewer';

export interface RoleCapabilities {
  canView: boolean;
  canExport: boolean;
  canEdit: boolean;
  canRestoreVersions: boolean;
  canResolveConflictsAndDelete: boolean;
  canManageWorkspaceAndMembers: boolean;
}

export const ROLE_PERMISSIONS: Record<WorkspaceRole, RoleCapabilities> = {
  owner: {
    canView: true,
    canExport: true,
    canEdit: true,
    canRestoreVersions: true,
    canResolveConflictsAndDelete: true,
    canManageWorkspaceAndMembers: true,
  },
  editor: {
    canView: true,
    canExport: true,
    canEdit: true,
    canRestoreVersions: true,
    canResolveConflictsAndDelete: false,
    canManageWorkspaceAndMembers: false,
  },
  viewer: {
    canView: true,
    canExport: true,
    canEdit: false,
    canRestoreVersions: false,
    canResolveConflictsAndDelete: false,
    canManageWorkspaceAndMembers: false,
  },
};

export interface CollaboratorColorToken {
  slot: number;
  name: string;
  hex: string;
  selectionBg: string;
}

export const COLLABORATOR_COLORS: readonly CollaboratorColorToken[] = [
  { slot: 1, name: 'Cherry', hex: '#890149', selectionBg: 'rgba(137, 1, 73, 0.16)' },
  { slot: 2, name: 'Deep Cobalt', hex: '#1E4E8C', selectionBg: 'rgba(30, 78, 140, 0.16)' },
  { slot: 3, name: 'Forest Teal', hex: '#156158', selectionBg: 'rgba(21, 97, 88, 0.16)' },
  { slot: 4, name: 'Burnt Ochre', hex: '#8F4F00', selectionBg: 'rgba(143, 79, 0, 0.16)' },
  { slot: 5, name: 'Plum Slate', hex: '#5B3A82', selectionBg: 'rgba(91, 58, 130, 0.16)' },
  { slot: 6, name: 'Terracotta', hex: '#9E3A24', selectionBg: 'rgba(158, 58, 36, 0.16)' },
] as const;

export function getCollaboratorColor(seed: string): CollaboratorColorToken {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  const index = hash % COLLABORATOR_COLORS.length;
  return COLLABORATOR_COLORS[index] ?? COLLABORATOR_COLORS[0]!;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  service: string;
  version: string;
  timestamp: string;
  uptimeSeconds: number;
  database: {
    status: 'connected' | 'disconnected' | 'unconfigured';
    latencyMs?: number;
    message?: string;
  };
  collaboration: {
    path: string;
    ready: boolean;
  };
}

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    requestId?: string;
  };
}

export function hasWorkspacePermission(
  role: WorkspaceRole,
  capability: keyof RoleCapabilities,
): boolean {
  return ROLE_PERMISSIONS[role][capability];
}

export interface UserProfile {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
}

export interface AuthSessionResponse {
  user: UserProfile;
  csrfToken: string;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  description: string;
  role: WorkspaceRole;
  memberCount: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceMemberInfo {
  id: string;
  userId: string;
  email: string;
  displayName: string;
  role: WorkspaceRole;
  joinedAt: string;
}

export interface WorkspaceInviteInfo {
  id: string;
  workspaceId: string;
  code: string;
  role: 'editor' | 'viewer';
  expiresAt: string;
  maxUses: number | null;
  useCount: number;
  revokedAt: string | null;
  createdAt: string;
  createdByName?: string;
}

export interface WorkspaceDetailResponse {
  workspace: WorkspaceSummary;
  members: WorkspaceMemberInfo[];
  invites: WorkspaceInviteInfo[];
}

export interface InvitePreviewResponse {
  code: string;
  workspaceId: string;
  workspaceName: string;
  workspaceDescription: string;
  role: 'editor' | 'viewer';
  expiresAt: string;
  alreadyMember: boolean;
}

export interface DocumentSummary {
  id: string;
  workspaceId: string;
  title: string;
  pageCount: number;
  createdBy: string;
  updatedBy: string;
  updatedByName?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentDetailResponse {
  document: DocumentSummary;
  role: WorkspaceRole;
}

export interface WhiteboardSummary {
  id: string;
  workspaceId: string;
  title: string;
  objectCount: number;
  createdBy: string;
  updatedBy: string;
  updatedByName?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WhiteboardDetailResponse {
  whiteboard: WhiteboardSummary;
  role: WorkspaceRole;
}

export type VersionCheckpointType = 'manual' | 'auto' | 'restore';
export type VersionResourceKind = 'document' | 'whiteboard';

export interface VersionSummary {
  id: string;
  resourceKind: VersionResourceKind;
  resourceId: string;
  versionNumber: number;
  checkpointType: VersionCheckpointType;
  label: string | null;
  title: string;
  itemCount: number;
  restoredFromVersionId: string | null;
  createdBy: string;
  createdByName?: string;
  createdAt: string;
}

export interface VersionListResponse {
  versions: VersionSummary[];
}

export interface VersionDetailResponse {
  version: VersionSummary;
  snapshotBase64: string;
}

export interface RestoreVersionResponse {
  version: VersionSummary;
  preRestoreVersion?: VersionSummary;
  title: string;
  itemCount: number;
}

export * from './documentCrdt.js';
export * from './whiteboardCrdt.js';
export * from './files.js';
