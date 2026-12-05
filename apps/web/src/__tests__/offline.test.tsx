import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { ensureInitialPage, getPageFragment } from '@synapse/shared';
import { DocumentListView } from '../components/documents/DocumentListView';
import { ProfileSettingsView } from '../components/profile/ProfileSettingsView';
import {
  getStoragePersistenceStatus,
  hasUnsyncedLocalChanges,
  type DocumentSyncRecord,
} from '../lib/offlineStore';

describe('Phase 5: Offline-First Engine', () => {
  it('detects unsynced local changes via lastAckedStateVector comparison (DEC-002)', () => {
    const ydoc = new Y.Doc();
    ensureInitialPage(ydoc, 'Page 1');

    expect(hasUnsyncedLocalChanges(ydoc, null)).toBe(false);

    const syncedRecord: DocumentSyncRecord = {
      documentId: 'doc-1',
      lastAckedStateVector: Array.from(Y.encodeStateVector(ydoc)),
      pendingLocalChanges: false,
      lastLocalEditAt: null,
      lastSyncedAt: Date.now(),
    };
    expect(hasUnsyncedLocalChanges(ydoc, syncedRecord)).toBe(false);

    // Local offline edit advances Y.Doc clock beyond lastAckedStateVector
    const frag = getPageFragment(ydoc, ydoc.getArray<string>('pageOrder').get(0));
    const el = new Y.XmlElement('paragraph');
    el.insert(0, [new Y.XmlText('Offline edit')]);
    frag.insert(0, [el]);

    expect(hasUnsyncedLocalChanges(ydoc, syncedRecord)).toBe(true);
    expect(
      hasUnsyncedLocalChanges(ydoc, {
        ...syncedRecord,
        lastAckedStateVector: null,
        pendingLocalChanges: true,
      }),
    ).toBe(true);

    ydoc.destroy();
  });

  it('reports navigator.storage.persist() status cleanly', async () => {
    const originalStorage = navigator.storage;
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: {
        persisted: vi.fn().mockResolvedValue(true),
        persist: vi.fn().mockResolvedValue(true),
        estimate: vi.fn().mockResolvedValue({ usage: 2048, quota: 1048576 }),
      },
    });

    const status = await getStoragePersistenceStatus();
    expect(status.supported).toBe(true);
    expect(status.persisted).toBe(true);
    expect(status.usageBytes).toBe(2048);
    expect(status.quotaBytes).toBe(1048576);

    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: originalStorage,
    });
  });

  it('renders Offline Storage section in ProfileSettingsView (DEC-004)', async () => {
    render(
      <ProfileSettingsView
        user={{
          id: 'user-1',
          email: 'offline@synapse.test',
          displayName: 'Offline Tester',
          createdAt: new Date().toISOString(),
        }}
        onUserUpdated={vi.fn()}
        onLogout={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(screen.getByText('Offline Storage')).toBeInTheDocument();
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Keep Offline Data Protected' }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText('navigator.storage.persist()')).not.toBeInTheDocument();
  });

  it('disables New Document and shows offline banner in DocumentListView when offline', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new TypeError('Failed to fetch'));

    render(
      <DocumentListView
        workspace={{
          id: 'ws-1',
          name: 'Offline WS',
          description: '',
          role: 'owner',
          memberCount: 1,
          createdBy: 'user-1',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }}
        isOffline={true}
        onOpenDocument={vi.fn()}
        onSyncState={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'New Document' })).toBeDisabled();
    await waitFor(() => {
      expect(
        screen.getByText(/Offline mode — showing locally cached documents/i),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Create first document' })).not.toBeInTheDocument();

    fetchSpy.mockRestore();
  });
});
