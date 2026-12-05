import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  OFFLINE_BINARY_PLACEHOLDER,
  type WorkspaceFileSummary,
  type WorkspaceSummary,
} from '@synapse/shared';

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn(),
}));

vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({
  default: 'mock-worker-url',
}));

const mockFiles: WorkspaceFileSummary[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    workspaceId: 'ws-1',
    filename: 'architecture.pdf',
    format: 'pdf',
    mimeType: 'application/pdf',
    sizeBytes: 20480,
    sha256: 'abc123',
    uploadedBy: 'u-1',
    uploadedByName: 'Alice Owner',
    annotationCount: 2,
    createdAt: '2026-11-29T12:00:00.000Z',
    updatedAt: '2026-11-29T12:00:00.000Z',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    workspaceId: 'ws-1',
    filename: 'deck.pptx',
    format: 'pptx',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    sizeBytes: 51200,
    sha256: 'def456',
    uploadedBy: 'u-1',
    uploadedByName: 'Alice Owner',
    annotationCount: 0,
    createdAt: '2026-11-29T12:05:00.000Z',
    updatedAt: '2026-11-29T12:05:00.000Z',
  },
];

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    listWorkspaceFiles: vi.fn(async () => mockFiles),
    uploadWorkspaceFile: vi.fn(),
    deleteWorkspaceFile: vi.fn(async () => undefined),
  };
});

vi.mock('../lib/offlineStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/offlineStore')>();
  return {
    ...actual,
    listCachedFileIds: vi.fn(async () => new Set(['11111111-1111-4111-8111-111111111111'])),
    saveCachedWorkspaceFiles: vi.fn(async () => undefined),
    getCachedWorkspaceFiles: vi.fn(async () => mockFiles),
    removeCachedFileBinaryOffline: vi.fn(async () => undefined),
  };
});

import { FileManagementView } from '../components/files/FileManagementView';
import { deleteWorkspaceFile, listWorkspaceFiles, uploadWorkspaceFile } from '../lib/api';

afterEach(() => {
  cleanup();
});

const BASE_WORKSPACE: WorkspaceSummary = {
  id: 'ws-1',
  name: 'Design Workspace',
  description: '',
  role: 'owner',
  memberCount: 2,
  createdBy: 'u-1',
  createdAt: '2026-11-29T10:00:00.000Z',
  updatedAt: '2026-11-29T10:00:00.000Z',
};

describe('Phase 9 UI: FileManagementView', () => {
  it('renders file list, PPTX attachment-only badge, format scope limitations, and RBAC Viewer restrictions', async () => {
    const onOpenImportedDocument = vi.fn();
    const onSyncState = vi.fn();

    const { rerender } = render(
      <FileManagementView
        workspace={BASE_WORKSPACE}
        onOpenImportedDocument={onOpenImportedDocument}
        onSyncState={onSyncState}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('architecture.pdf')).toBeInTheDocument();
    });

    expect(screen.getByText('deck.pptx')).toBeInTheDocument();
    expect(screen.getByText('Attachment only')).toBeInTheDocument();
    expect(screen.getByText('2 annotations')).toBeInTheDocument();
    expect(screen.getByText('Upload File')).toBeInTheDocument();
    expect(screen.getByText('Import into Document')).toBeInTheDocument();

    // Import and Export Support toggle shows user-facing format explanations
    fireEvent.click(screen.getByText('Import and Export Support'));
    expect(screen.getByRole('heading', { name: 'Files' })).toBeInTheDocument();
    expect(screen.getByText(/Slide editing is not supported/i)).toBeInTheDocument();

    // Viewer role hides upload/import/delete controls
    rerender(
      <FileManagementView
        workspace={{ ...BASE_WORKSPACE, role: 'viewer' }}
        onOpenImportedDocument={onOpenImportedDocument}
        onSyncState={onSyncState}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/Viewer · View & Download only/i)).toBeInTheDocument();
    });
    expect(screen.queryByText('Upload File')).not.toBeInTheDocument();
    expect(screen.queryByText('Import into Document')).not.toBeInTheDocument();
  });

  it('shows explicit offline placeholder for uncached binaries while keeping cached files available', async () => {
    render(
      <FileManagementView
        workspace={BASE_WORKSPACE}
        isOffline={true}
        onOpenImportedDocument={vi.fn()}
        onSyncState={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('architecture.pdf')).toBeInTheDocument();
    });

    // architecture.pdf is mocked as cached, deck.pptx is uncached
    expect(screen.getByText('Cached offline')).toBeInTheDocument();
    expect(screen.getByText('Not saved offline')).toBeInTheDocument();
    expect(screen.getAllByText(OFFLINE_BINARY_PLACEHOLDER).length).toBeGreaterThanOrEqual(1);
  });

  it('shows only the EmptyState upload button when there are no files', async () => {
    vi.mocked(listWorkspaceFiles).mockResolvedValueOnce([]);

    render(
      <FileManagementView
        workspace={BASE_WORKSPACE}
        onOpenImportedDocument={vi.fn()}
        onSyncState={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('No files in this workspace yet')).toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: 'Upload first file' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upload File' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import into Document' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import and Export Support' })).toBeInTheDocument();

    const uploadInput = screen.getByTestId('file-upload-input') as HTMLInputElement;
    const clickSpy = vi.spyOn(uploadInput, 'click');
    fireEvent.click(screen.getByRole('button', { name: 'Upload first file' }));
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('disables EmptyState upload button while uploading and toggles header Upload File on upload/delete transitions', async () => {
    vi.mocked(listWorkspaceFiles).mockResolvedValueOnce([]);

    let resolveUpload!: (file: WorkspaceFileSummary) => void;
    vi.mocked(uploadWorkspaceFile).mockImplementationOnce(
      () =>
        new Promise<WorkspaceFileSummary>((resolve) => {
          resolveUpload = resolve;
        }),
    );

    render(
      <FileManagementView
        workspace={BASE_WORKSPACE}
        onOpenImportedDocument={vi.fn()}
        onSyncState={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Upload first file' })).toBeInTheDocument();
    });

    const uploadInput = screen.getByTestId('file-upload-input') as HTMLInputElement;
    const file = new File(['%PDF-1.4\n'], 'new-doc.pdf', { type: 'application/pdf' });
    fireEvent.change(uploadInput, { target: { files: [file] } });

    await waitFor(() => {
      const uploadingBtn = screen.getByRole('button', { name: 'Uploading…' });
      expect(uploadingBtn).toBeDisabled();
    });
    expect(screen.queryByRole('button', { name: 'Upload File' })).not.toBeInTheDocument();

    resolveUpload({
      ...mockFiles[0]!,
      id: '33333333-3333-4333-8333-333333333333',
      filename: 'new-doc.pdf',
    });

    await waitFor(() => {
      expect(screen.getByText('new-doc.pdf')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Upload File' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upload first file' })).not.toBeInTheDocument();

    // Deleting the last file restores EmptyState and hides the header Upload File button
    fireEvent.click(screen.getByRole('button', { name: 'Delete new-doc.pdf' }));

    await waitFor(() => {
      expect(deleteWorkspaceFile).toHaveBeenCalledWith(
        'ws-1',
        '33333333-3333-4333-8333-333333333333',
      );
      expect(screen.getByRole('button', { name: 'Upload first file' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Upload File' })).not.toBeInTheDocument();
  });
});
