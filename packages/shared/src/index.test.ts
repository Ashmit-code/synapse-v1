import { describe, expect, it } from 'vitest';
import {
  COLLABORATOR_COLORS,
  getCollaboratorColor,
  ROLE_PERMISSIONS,
  SYNC_STATUS_LABELS,
} from './index.js';

describe('@synapse/shared', () => {
  it('enforces the DEC-008 RBAC permission matrix', () => {
    expect(ROLE_PERMISSIONS.owner.canManageWorkspaceAndMembers).toBe(true);
    expect(ROLE_PERMISSIONS.owner.canResolveConflictsAndDelete).toBe(true);

    expect(ROLE_PERMISSIONS.editor.canEdit).toBe(true);
    expect(ROLE_PERMISSIONS.editor.canRestoreVersions).toBe(true);
    expect(ROLE_PERMISSIONS.editor.canResolveConflictsAndDelete).toBe(false);
    expect(ROLE_PERMISSIONS.editor.canManageWorkspaceAndMembers).toBe(false);

    expect(ROLE_PERMISSIONS.viewer.canView).toBe(true);
    expect(ROLE_PERMISSIONS.viewer.canExport).toBe(true);
    expect(ROLE_PERMISSIONS.viewer.canEdit).toBe(false);
    expect(ROLE_PERMISSIONS.viewer.canRestoreVersions).toBe(false);
  });

  it('provides all DEC-002 sync status labels', () => {
    expect(SYNC_STATUS_LABELS.synchronized).toBe('Synchronized');
    expect(SYNC_STATUS_LABELS.saved_locally).toBe('Saved locally / Persisting to server');
    expect(SYNC_STATUS_LABELS.offline).toBe('Offline (unsynced local changes)');
  });

  it('deterministically assigns collaborator colors from the 6 verified tokens', () => {
    const first = getCollaboratorColor('user-alice');
    const second = getCollaboratorColor('user-alice');
    expect(first).toEqual(second);
    expect(COLLABORATOR_COLORS).toContainEqual(first);
  });
});
