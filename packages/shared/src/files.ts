/**
 * Shared File Management, Interoperability & PDF Annotation types and constants
 * for SYNAPSE V1 (DEC-004, DEC-008, DEC-009).
 */

export type SupportedFileFormat = 'pdf' | 'docx' | 'md' | 'txt' | 'pptx';

export const MAX_FILE_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB default limit

export const ALLOWED_FILE_EXTENSIONS: readonly string[] = [
  '.pdf',
  '.docx',
  '.md',
  '.txt',
  '.pptx',
] as const;

export const ALLOWED_MIME_BY_FORMAT: Record<SupportedFileFormat, readonly string[]> = {
  pdf: ['application/pdf'],
  docx: [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/zip',
    'application/x-zip-compressed',
    'application/octet-stream',
  ],
  pptx: [
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/zip',
    'application/x-zip-compressed',
    'application/octet-stream',
  ],
  md: ['text/markdown', 'text/x-markdown', 'text/plain', 'application/octet-stream'],
  txt: ['text/plain', 'application/octet-stream'],
};

export interface WorkspaceFileSummary {
  id: string;
  workspaceId: string;
  filename: string;
  format: SupportedFileFormat;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  uploadedBy: string;
  uploadedByName?: string;
  annotationCount: number;
  createdAt: string;
  updatedAt: string;
}

export type PdfAnnotationType = 'highlight' | 'sticky_note';

/**
 * Normalized coordinates (0..1 relative to page viewport) so overlay annotations
 * render accurately at any zoom level without rewriting the PDF binary (DEC-009).
 */
export interface PdfAnnotationRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PdfAnnotationItem {
  id: string;
  fileId: string;
  workspaceId: string;
  pageNumber: number;
  type: PdfAnnotationType;
  color: string;
  rect: PdfAnnotationRect;
  quoteText: string | null;
  comment: string;
  createdBy: string;
  createdByName?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PdfAnnotationsExport {
  fileId: string;
  filename: string;
  workspaceId: string;
  exportedAt: string;
  annotationCount: number;
  annotations: PdfAnnotationItem[];
}

export const OFFLINE_BINARY_PLACEHOLDER = 'Available online only — connect to download or view';

export const CONVERSION_LIMITATIONS: Record<SupportedFileFormat, string> = {
  docx: 'Imports and exports headings, paragraphs, lists, quotes, code blocks, links, and basic text formatting (bold, italic, strikethrough, inline code). Complex tables, floating images, headers/footers, macros, and custom page layouts may not carry over.',
  md: 'Imports and exports headings, paragraphs, lists, checklists, quotes, code blocks, and inline formatting. Raw HTML blocks may be simplified.',
  txt: 'Imports and exports plain text with paragraph breaks and no rich formatting.',
  pdf: 'View PDFs and add highlight or sticky-note comments without altering the original file.',
  pptx: 'Store and download PowerPoint files as attachments, or save them for offline viewing. Slide editing is not supported.',
};

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
