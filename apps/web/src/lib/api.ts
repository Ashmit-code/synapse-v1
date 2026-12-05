import type {
  ApiErrorResponse,
  AuthSessionResponse,
  DocumentDetailResponse,
  DocumentSummary,
  HealthResponse,
  InvitePreviewResponse,
  PdfAnnotationItem,
  PdfAnnotationRect,
  PdfAnnotationType,
  PdfAnnotationsExport,
  RestoreVersionResponse,
  SyncStatus,
  UserProfile,
  VersionDetailResponse,
  VersionListResponse,
  VersionSummary,
  WhiteboardDetailResponse,
  WhiteboardSummary,
  WorkspaceDetailResponse,
  WorkspaceFileSummary,
  WorkspaceInviteInfo,
  WorkspaceRole,
  WorkspaceSummary,
} from '@synapse/shared';

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '/api';

let currentCsrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  currentCsrfToken = token;
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

export function syncStatusFromError(err: unknown): SyncStatus {
  if (err instanceof ApiClientError) {
    return err.status >= 500 ? 'reconnecting' : 'synchronized';
  }
  return 'offline';
}

async function requestJson<T>(
  path: string,
  options: RequestInit & { requireCsrf?: boolean } = {},
): Promise<T> {
  const { requireCsrf = false, headers: customHeaders, ...rest } = options;
  const headers = new Headers(customHeaders);
  headers.set('Accept', 'application/json');

  if (rest.body && !(rest.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (requireCsrf && currentCsrfToken) {
    headers.set('X-CSRF-Token', currentCsrfToken);
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...rest,
    headers,
    credentials: 'include',
  });

  if (!response.ok) {
    let code = `HTTP_${response.status}`;
    let message = `Request failed with HTTP ${response.status}`;
    try {
      const errBody = (await response.json()) as Partial<ApiErrorResponse>;
      if (errBody.error) {
        code = errBody.error.code ?? code;
        message = errBody.error.message ?? message;
      }
    } catch {
      // ignore non-JSON error bodies
    }
    throw new ApiClientError(response.status, code, message);
  }

  return (await response.json()) as T;
}

export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/health', { method: 'GET', signal });
}

export async function fetchSession(signal?: AbortSignal): Promise<AuthSessionResponse> {
  const data = await requestJson<AuthSessionResponse>('/auth/me', { method: 'GET', signal });
  setCsrfToken(data.csrfToken);
  return data;
}

export async function registerAccount(input: {
  email: string;
  displayName: string;
  password: string;
}): Promise<AuthSessionResponse> {
  const data = await requestJson<AuthSessionResponse>('/auth/register', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  setCsrfToken(data.csrfToken);
  return data;
}

export async function loginAccount(input: {
  email: string;
  password: string;
}): Promise<AuthSessionResponse> {
  const data = await requestJson<AuthSessionResponse>('/auth/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  setCsrfToken(data.csrfToken);
  return data;
}

export async function logoutAccount(): Promise<void> {
  await requestJson<{ ok: boolean }>('/auth/logout', {
    method: 'POST',
    requireCsrf: true,
  });
  setCsrfToken(null);
}

export async function updateProfile(input: {
  displayName: string;
}): Promise<{ user: UserProfile }> {
  return requestJson<{ user: UserProfile }>('/auth/profile', {
    method: 'PATCH',
    requireCsrf: true,
    body: JSON.stringify(input),
  });
}

export async function changePassword(input: {
  currentPassword: string;
  newPassword: string;
}): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/auth/password', {
    method: 'POST',
    requireCsrf: true,
    body: JSON.stringify(input),
  });
}

export async function listWorkspaces(signal?: AbortSignal): Promise<WorkspaceSummary[]> {
  const data = await requestJson<{ workspaces: WorkspaceSummary[] }>('/workspaces', {
    method: 'GET',
    signal,
  });
  return data.workspaces;
}

export async function createWorkspace(input: {
  name: string;
  description: string;
}): Promise<WorkspaceSummary> {
  const data = await requestJson<{ workspace: WorkspaceSummary }>('/workspaces', {
    method: 'POST',
    requireCsrf: true,
    body: JSON.stringify(input),
  });
  return data.workspace;
}

export async function getWorkspaceDetail(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<WorkspaceDetailResponse> {
  return requestJson<WorkspaceDetailResponse>(`/workspaces/${workspaceId}`, {
    method: 'GET',
    signal,
  });
}

export async function updateWorkspace(
  workspaceId: string,
  input: { name?: string; description?: string },
): Promise<WorkspaceSummary> {
  const data = await requestJson<{ workspace: WorkspaceSummary }>(`/workspaces/${workspaceId}`, {
    method: 'PATCH',
    requireCsrf: true,
    body: JSON.stringify(input),
  });
  return data.workspace;
}

export async function deleteWorkspace(workspaceId: string, confirmName: string): Promise<void> {
  await requestJson<{ deleted: boolean }>(`/workspaces/${workspaceId}`, {
    method: 'DELETE',
    requireCsrf: true,
    body: JSON.stringify({ confirmName }),
  });
}

export async function updateMemberRole(
  workspaceId: string,
  memberId: string,
  role: WorkspaceRole,
): Promise<void> {
  await requestJson(`/workspaces/${workspaceId}/members/${memberId}`, {
    method: 'PATCH',
    requireCsrf: true,
    body: JSON.stringify({ role }),
  });
}

export async function removeMember(workspaceId: string, memberId: string): Promise<void> {
  await requestJson(`/workspaces/${workspaceId}/members/${memberId}`, {
    method: 'DELETE',
    requireCsrf: true,
  });
}

export async function createInvite(
  workspaceId: string,
  input: { role: 'editor' | 'viewer'; expiresIn: '24h' | '7d' | 'single_use' },
): Promise<WorkspaceInviteInfo> {
  const data = await requestJson<{ invite: WorkspaceInviteInfo }>(
    `/workspaces/${workspaceId}/invites`,
    {
      method: 'POST',
      requireCsrf: true,
      body: JSON.stringify(input),
    },
  );
  return data.invite;
}

export async function revokeInvite(workspaceId: string, inviteId: string): Promise<void> {
  await requestJson(`/workspaces/${workspaceId}/invites/${inviteId}`, {
    method: 'DELETE',
    requireCsrf: true,
  });
}

export async function previewInvite(code: string): Promise<InvitePreviewResponse> {
  return requestJson<InvitePreviewResponse>(`/invites/${encodeURIComponent(code)}`, {
    method: 'GET',
  });
}

export async function acceptInvite(
  code: string,
): Promise<{ workspaceId: string; role: WorkspaceRole; alreadyMember: boolean }> {
  return requestJson<{ workspaceId: string; role: WorkspaceRole; alreadyMember: boolean }>(
    `/invites/${encodeURIComponent(code)}/accept`,
    {
      method: 'POST',
      requireCsrf: true,
    },
  );
}

export async function listDocuments(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<DocumentSummary[]> {
  const data = await requestJson<{ documents: DocumentSummary[] }>(
    `/workspaces/${workspaceId}/documents`,
    { method: 'GET', signal },
  );
  return data.documents;
}

export async function createDocument(
  workspaceId: string,
  input: { title?: string; initialPageTitle?: string } = {},
): Promise<DocumentSummary> {
  const data = await requestJson<{ document: DocumentSummary }>(
    `/workspaces/${workspaceId}/documents`,
    {
      method: 'POST',
      requireCsrf: true,
      body: JSON.stringify(input),
    },
  );
  return data.document;
}

export async function getDocumentDetail(
  workspaceId: string,
  documentId: string,
  signal?: AbortSignal,
): Promise<DocumentDetailResponse> {
  return requestJson<DocumentDetailResponse>(`/workspaces/${workspaceId}/documents/${documentId}`, {
    method: 'GET',
    signal,
  });
}

export async function updateDocument(
  workspaceId: string,
  documentId: string,
  input: { title?: string; pageCount?: number },
): Promise<DocumentSummary> {
  const data = await requestJson<{ document: DocumentSummary }>(
    `/workspaces/${workspaceId}/documents/${documentId}`,
    {
      method: 'PATCH',
      requireCsrf: true,
      body: JSON.stringify(input),
    },
  );
  return data.document;
}

export async function deleteDocument(workspaceId: string, documentId: string): Promise<void> {
  await requestJson<{ deleted: boolean }>(`/workspaces/${workspaceId}/documents/${documentId}`, {
    method: 'DELETE',
    requireCsrf: true,
  });
}

export async function listWhiteboards(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<WhiteboardSummary[]> {
  const data = await requestJson<{ whiteboards: WhiteboardSummary[] }>(
    `/workspaces/${workspaceId}/whiteboards`,
    { method: 'GET', signal },
  );
  return data.whiteboards;
}

export async function createWhiteboard(
  workspaceId: string,
  input: { title?: string } = {},
): Promise<WhiteboardSummary> {
  const data = await requestJson<{ whiteboard: WhiteboardSummary }>(
    `/workspaces/${workspaceId}/whiteboards`,
    {
      method: 'POST',
      requireCsrf: true,
      body: JSON.stringify(input),
    },
  );
  return data.whiteboard;
}

export async function getWhiteboardDetail(
  workspaceId: string,
  whiteboardId: string,
  signal?: AbortSignal,
): Promise<WhiteboardDetailResponse> {
  return requestJson<WhiteboardDetailResponse>(
    `/workspaces/${workspaceId}/whiteboards/${whiteboardId}`,
    { method: 'GET', signal },
  );
}

export async function updateWhiteboard(
  workspaceId: string,
  whiteboardId: string,
  input: { title?: string; objectCount?: number },
): Promise<WhiteboardSummary> {
  const data = await requestJson<{ whiteboard: WhiteboardSummary }>(
    `/workspaces/${workspaceId}/whiteboards/${whiteboardId}`,
    {
      method: 'PATCH',
      requireCsrf: true,
      body: JSON.stringify(input),
    },
  );
  return data.whiteboard;
}

export async function deleteWhiteboard(workspaceId: string, whiteboardId: string): Promise<void> {
  await requestJson<{ deleted: boolean }>(
    `/workspaces/${workspaceId}/whiteboards/${whiteboardId}`,
    {
      method: 'DELETE',
      requireCsrf: true,
    },
  );
}

export function decodeBase64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function listDocumentVersions(
  workspaceId: string,
  documentId: string,
  signal?: AbortSignal,
): Promise<VersionSummary[]> {
  const data = await requestJson<VersionListResponse>(
    `/workspaces/${workspaceId}/documents/${documentId}/versions`,
    { method: 'GET', signal },
  );
  return data.versions;
}

export async function createDocumentVersion(
  workspaceId: string,
  documentId: string,
  input: { label?: string; checkpointType?: 'manual' | 'auto' } = {},
): Promise<VersionSummary> {
  const data = await requestJson<{ version: VersionSummary }>(
    `/workspaces/${workspaceId}/documents/${documentId}/versions`,
    {
      method: 'POST',
      requireCsrf: true,
      body: JSON.stringify(input),
    },
  );
  return data.version;
}

export async function getDocumentVersionDetail(
  workspaceId: string,
  documentId: string,
  versionId: string,
  signal?: AbortSignal,
): Promise<VersionDetailResponse> {
  return requestJson<VersionDetailResponse>(
    `/workspaces/${workspaceId}/documents/${documentId}/versions/${versionId}`,
    { method: 'GET', signal },
  );
}

export async function restoreDocumentVersion(
  workspaceId: string,
  documentId: string,
  versionId: string,
): Promise<RestoreVersionResponse> {
  return requestJson<RestoreVersionResponse>(
    `/workspaces/${workspaceId}/documents/${documentId}/versions/${versionId}/restore`,
    {
      method: 'POST',
      requireCsrf: true,
    },
  );
}

export async function listWhiteboardVersions(
  workspaceId: string,
  whiteboardId: string,
  signal?: AbortSignal,
): Promise<VersionSummary[]> {
  const data = await requestJson<VersionListResponse>(
    `/workspaces/${workspaceId}/whiteboards/${whiteboardId}/versions`,
    { method: 'GET', signal },
  );
  return data.versions;
}

export async function createWhiteboardVersion(
  workspaceId: string,
  whiteboardId: string,
  input: { label?: string; checkpointType?: 'manual' | 'auto' } = {},
): Promise<VersionSummary> {
  const data = await requestJson<{ version: VersionSummary }>(
    `/workspaces/${workspaceId}/whiteboards/${whiteboardId}/versions`,
    {
      method: 'POST',
      requireCsrf: true,
      body: JSON.stringify(input),
    },
  );
  return data.version;
}

export async function getWhiteboardVersionDetail(
  workspaceId: string,
  whiteboardId: string,
  versionId: string,
  signal?: AbortSignal,
): Promise<VersionDetailResponse> {
  return requestJson<VersionDetailResponse>(
    `/workspaces/${workspaceId}/whiteboards/${whiteboardId}/versions/${versionId}`,
    { method: 'GET', signal },
  );
}

export async function restoreWhiteboardVersion(
  workspaceId: string,
  whiteboardId: string,
  versionId: string,
): Promise<RestoreVersionResponse> {
  return requestJson<RestoreVersionResponse>(
    `/workspaces/${workspaceId}/whiteboards/${whiteboardId}/versions/${versionId}/restore`,
    {
      method: 'POST',
      requireCsrf: true,
    },
  );
}

// --- Phase 9: File management, interoperability & PDF annotations ---

export async function listWorkspaceFiles(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<WorkspaceFileSummary[]> {
  const data = await requestJson<{ files: WorkspaceFileSummary[] }>(
    `/workspaces/${workspaceId}/files`,
    { method: 'GET', signal },
  );
  return data.files;
}

export async function uploadWorkspaceFile(
  workspaceId: string,
  file: File,
): Promise<WorkspaceFileSummary> {
  const form = new FormData();
  form.append('file', file);
  const data = await requestJson<{ file: WorkspaceFileSummary }>(
    `/workspaces/${workspaceId}/files`,
    {
      method: 'POST',
      requireCsrf: true,
      body: form,
    },
  );
  return data.file;
}

export async function deleteWorkspaceFile(workspaceId: string, fileId: string): Promise<void> {
  await requestJson<{ deleted: boolean }>(`/workspaces/${workspaceId}/files/${fileId}`, {
    method: 'DELETE',
    requireCsrf: true,
  });
}

export async function downloadWorkspaceFileBlob(
  workspaceId: string,
  fileId: string,
  options: { inline?: boolean; signal?: AbortSignal } = {},
): Promise<{ blob: Blob; mimeType: string }> {
  const query = options.inline ? '?inline=1' : '';
  const response = await fetch(
    `${API_BASE}/workspaces/${workspaceId}/files/${fileId}/download${query}`,
    {
      method: 'GET',
      credentials: 'include',
      signal: options.signal,
    },
  );
  if (!response.ok) {
    let code = `HTTP_${response.status}`;
    let message = `Download failed with HTTP ${response.status}`;
    try {
      const errBody = (await response.json()) as Partial<ApiErrorResponse>;
      if (errBody.error) {
        code = errBody.error.code ?? code;
        message = errBody.error.message ?? message;
      }
    } catch {
      // ignore non-JSON body
    }
    throw new ApiClientError(response.status, code, message);
  }
  const blob = await response.blob();
  return {
    blob,
    mimeType: response.headers.get('Content-Type') ?? blob.type ?? 'application/octet-stream',
  };
}

export async function importDocumentFromFile(
  workspaceId: string,
  input: { file: File; title?: string } | { fileId: string; title?: string },
): Promise<{ document: DocumentSummary; warnings: string[] }> {
  if ('file' in input) {
    const form = new FormData();
    form.append('file', input.file);
    if (input.title) form.append('title', input.title);
    return requestJson<{ document: DocumentSummary; warnings: string[] }>(
      `/workspaces/${workspaceId}/files/import-document`,
      {
        method: 'POST',
        requireCsrf: true,
        body: form,
      },
    );
  }

  return requestJson<{ document: DocumentSummary; warnings: string[] }>(
    `/workspaces/${workspaceId}/files/import-document`,
    {
      method: 'POST',
      requireCsrf: true,
      body: JSON.stringify(input),
    },
  );
}

export async function exportDocumentBlob(
  workspaceId: string,
  documentId: string,
  format: 'docx' | 'md' | 'txt',
): Promise<Blob> {
  const response = await fetch(
    `${API_BASE}/workspaces/${workspaceId}/documents/${documentId}/export?format=${format}`,
    {
      method: 'GET',
      credentials: 'include',
    },
  );
  if (!response.ok) {
    let code = `HTTP_${response.status}`;
    let message = `Export failed with HTTP ${response.status}`;
    try {
      const errBody = (await response.json()) as Partial<ApiErrorResponse>;
      if (errBody.error) {
        code = errBody.error.code ?? code;
        message = errBody.error.message ?? message;
      }
    } catch {
      // ignore
    }
    throw new ApiClientError(response.status, code, message);
  }
  return response.blob();
}

export async function listPdfAnnotations(
  workspaceId: string,
  fileId: string,
  signal?: AbortSignal,
): Promise<PdfAnnotationItem[]> {
  const data = await requestJson<{ annotations: PdfAnnotationItem[] }>(
    `/workspaces/${workspaceId}/files/${fileId}/annotations`,
    { method: 'GET', signal },
  );
  return data.annotations;
}

export async function createPdfAnnotation(
  workspaceId: string,
  fileId: string,
  input: {
    pageNumber: number;
    type: PdfAnnotationType;
    color?: string;
    rect: PdfAnnotationRect;
    quoteText?: string | null;
    comment?: string;
  },
): Promise<PdfAnnotationItem> {
  const data = await requestJson<{ annotation: PdfAnnotationItem }>(
    `/workspaces/${workspaceId}/files/${fileId}/annotations`,
    {
      method: 'POST',
      requireCsrf: true,
      body: JSON.stringify(input),
    },
  );
  return data.annotation;
}

export async function updatePdfAnnotation(
  workspaceId: string,
  fileId: string,
  annotationId: string,
  input: { color?: string; comment?: string },
): Promise<PdfAnnotationItem> {
  const data = await requestJson<{ annotation: PdfAnnotationItem }>(
    `/workspaces/${workspaceId}/files/${fileId}/annotations/${annotationId}`,
    {
      method: 'PATCH',
      requireCsrf: true,
      body: JSON.stringify(input),
    },
  );
  return data.annotation;
}

export async function deletePdfAnnotation(
  workspaceId: string,
  fileId: string,
  annotationId: string,
): Promise<void> {
  await requestJson<{ deleted: boolean }>(
    `/workspaces/${workspaceId}/files/${fileId}/annotations/${annotationId}`,
    {
      method: 'DELETE',
      requireCsrf: true,
    },
  );
}

export async function exportPdfAnnotationsJson(
  workspaceId: string,
  fileId: string,
): Promise<PdfAnnotationsExport> {
  return requestJson<PdfAnnotationsExport>(
    `/workspaces/${workspaceId}/files/${fileId}/annotations/export`,
    { method: 'GET' },
  );
}
