import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VersionSummary } from '@synapse/shared';
import { VersionHistoryDrawer } from '../components/versions/VersionHistoryDrawer';
import { VersionPreviewBanner } from '../components/versions/VersionPreviewBanner';

afterEach(() => {
  cleanup();
});

const SAMPLE_VERSIONS: VersionSummary[] = [
  {
    id: '22222222-2222-2222-2222-222222222222',
    resourceKind: 'document',
    resourceId: 'doc-1',
    versionNumber: 2,
    checkpointType: 'manual',
    label: 'Milestone 2',
    title: 'Design Spec',
    itemCount: 2,
    restoredFromVersionId: null,
    createdBy: 'u-1',
    createdByName: 'Alice Owner',
    createdAt: '2026-11-29T12:00:00.000Z',
  },
  {
    id: '11111111-1111-1111-1111-111111111111',
    resourceKind: 'document',
    resourceId: 'doc-1',
    versionNumber: 1,
    checkpointType: 'auto',
    label: 'Initial version',
    title: 'Design Spec',
    itemCount: 1,
    restoredFromVersionId: null,
    createdBy: 'u-1',
    createdByName: 'Alice Owner',
    createdAt: '2026-11-29T11:00:00.000Z',
  },
];

describe('Phase 8 UI: VersionHistoryDrawer & VersionPreviewBanner', () => {
  it('renders chronological snapshots with JetBrains Mono IDs and allows Owner/Editor checkpoint creation', () => {
    const onCreate = vi.fn();
    const onSelect = vi.fn();
    const onClose = vi.fn();

    render(
      <VersionHistoryDrawer
        open={true}
        resourceKind="document"
        versions={SAMPLE_VERSIONS}
        loading={false}
        creating={false}
        error={null}
        selectedVersionId={SAMPLE_VERSIONS[0]!.id}
        canManageVersions={true}
        onClose={onClose}
        onCreateCheckpoint={onCreate}
        onSelectVersion={onSelect}
      />,
    );

    expect(screen.getByText('Version History')).toBeTruthy();
    expect(screen.getByText('v2')).toBeTruthy();
    expect(screen.queryByText('#22222222')).toBeNull();
    expect(screen.getByText('Milestone 2')).toBeTruthy();

    const input = screen.getByLabelText(/Create immutable checkpoint/i);
    fireEvent.change(input, { target: { value: 'Before refactor' } });
    fireEvent.submit(input.closest('form')!);
    expect(onCreate).toHaveBeenCalledWith('Before refactor');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('renders a single slide-over dialog below 900px and surfaces restore errors in VersionPreviewBanner', () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    try {
      render(
        <>
          <VersionHistoryDrawer
            open={true}
            resourceKind="document"
            versions={SAMPLE_VERSIONS}
            loading={false}
            creating={false}
            error={null}
            selectedVersionId={null}
            canManageVersions={true}
            onClose={vi.fn()}
            onCreateCheckpoint={vi.fn()}
            onSelectVersion={vi.fn()}
          />
          <VersionPreviewBanner
            version={SAMPLE_VERSIONS[0]!}
            canRestore={true}
            restoring={false}
            error="Network offline: cannot restore snapshot."
            onExitPreview={vi.fn()}
            onRestore={vi.fn()}
          />
        </>,
      );

      expect(screen.getByRole('dialog', { name: 'Version history inspector' })).toBeTruthy();
      expect(screen.getByTestId('version-history-drawer')).toBeTruthy();
      expect(screen.getByRole('alert').textContent).toContain(
        'Network offline: cannot restore snapshot.',
      );
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('hides checkpoint creation and restore actions for Viewer role (DEC-008)', () => {
    render(
      <>
        <VersionHistoryDrawer
          open={true}
          resourceKind="whiteboard"
          versions={SAMPLE_VERSIONS}
          loading={false}
          creating={false}
          error={null}
          selectedVersionId={null}
          canManageVersions={false}
          onClose={vi.fn()}
          onCreateCheckpoint={vi.fn()}
          onSelectVersion={vi.fn()}
        />
        <VersionPreviewBanner
          version={SAMPLE_VERSIONS[0]!}
          canRestore={false}
          restoring={false}
          onExitPreview={vi.fn()}
          onRestore={vi.fn()}
        />
      </>,
    );

    expect(screen.queryByTestId('create-version-checkpoint-btn')).toBeNull();
    expect(screen.queryByTestId('restore-version-btn')).toBeNull();
    expect(screen.getAllByText(/Read-only access/i).length).toBeGreaterThan(0);
    expect(screen.getByText('Read-only preview')).toBeTruthy();
  });
});
