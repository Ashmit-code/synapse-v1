import crypto from 'node:crypto';
import path from 'node:path';
import {
  ALLOWED_MIME_BY_FORMAT,
  MAX_FILE_UPLOAD_BYTES,
  type SupportedFileFormat,
} from '@synapse/shared';
import { AppError } from '../middleware/errorHandler.js';

export interface ValidatedUploadFile {
  filename: string;
  format: SupportedFileFormat;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  buffer: Buffer;
}

const CANONICAL_MIME_BY_FORMAT: Record<SupportedFileFormat, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  md: 'text/markdown',
  txt: 'text/plain',
};

export function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName.trim());
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_').trim();
  if (!cleaned) {
    return 'untitled';
  }
  return cleaned.slice(0, 180);
}

export function detectFormatFromFilename(filename: string): SupportedFileFormat | null {
  const ext = path.extname(filename).toLowerCase();
  switch (ext) {
    case '.pdf':
      return 'pdf';
    case '.docx':
      return 'docx';
    case '.pptx':
      return 'pptx';
    case '.md':
    case '.markdown':
      return 'md';
    case '.txt':
      return 'txt';
    default:
      return null;
  }
}

function hasPdfMagicBytes(buffer: Buffer): boolean {
  if (buffer.length < 5) return false;
  const headerSlice = buffer.subarray(0, Math.min(1024, buffer.length)).toString('ascii');
  return headerSlice.includes('%PDF-');
}

function hasZipMagicBytes(buffer: Buffer): boolean {
  if (buffer.length < 4) return false;
  return (
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    ((buffer[2] === 0x03 && buffer[3] === 0x04) || (buffer[2] === 0x05 && buffer[3] === 0x06))
  );
}

function zipContainsPathPrefix(buffer: Buffer, prefix: string): boolean {
  // Search for entry name prefix in ZIP local headers / central directory
  return buffer.includes(Buffer.from(prefix, 'ascii'));
}

function isValidUtf8TextBuffer(buffer: Buffer): boolean {
  if (buffer.length === 0) return false;
  // Reject binary files with null bytes or disallowed control bytes
  for (let i = 0; i < buffer.length; i += 1) {
    const byte = buffer[i]!;
    if (byte === 0x00) {
      return false;
    }
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) {
      return false;
    }
  }
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    decoder.decode(buffer);
    return true;
  } catch {
    return false;
  }
}

export function validateFileMagicBytes(format: SupportedFileFormat, buffer: Buffer): boolean {
  switch (format) {
    case 'pdf':
      return hasPdfMagicBytes(buffer);
    case 'docx':
      return hasZipMagicBytes(buffer) && zipContainsPathPrefix(buffer, 'word/');
    case 'pptx':
      return hasZipMagicBytes(buffer) && zipContainsPathPrefix(buffer, 'ppt/');
    case 'md':
    case 'txt':
      return isValidUtf8TextBuffer(buffer);
  }
}

/**
 * DEC-009: Enforce max file size, allowed extensions, MIME types, and magic-byte validation.
 */
export function validateUploadedFile(input: {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
  maxBytes?: number;
}): ValidatedUploadFile {
  const maxBytes = input.maxBytes ?? MAX_FILE_UPLOAD_BYTES;
  const filename = sanitizeFilename(input.originalname);
  const format = detectFormatFromFilename(filename);

  if (!format) {
    throw new AppError(
      400,
      'UNSUPPORTED_FILE_TYPE',
      'Unsupported file extension. Allowed types: .pdf, .docx, .md, .txt, .pptx.',
    );
  }

  if (input.buffer.length === 0) {
    throw new AppError(400, 'EMPTY_FILE', 'Uploaded file cannot be empty.');
  }

  if (input.buffer.length > maxBytes) {
    throw new AppError(
      413,
      'FILE_TOO_LARGE',
      `File exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
    );
  }

  const normalizedMime = input.mimetype.split(';')[0]?.trim().toLowerCase() ?? '';
  const allowedMimes = ALLOWED_MIME_BY_FORMAT[format];
  if (normalizedMime && !allowedMimes.includes(normalizedMime)) {
    throw new AppError(
      400,
      'INVALID_MIME_TYPE',
      `MIME type "${normalizedMime}" is not allowed for .${format} files.`,
    );
  }

  if (!validateFileMagicBytes(format, input.buffer)) {
    throw new AppError(
      400,
      'INVALID_FILE_MAGIC_BYTES',
      `File contents do not match the expected .${format} signature (magic-byte validation failed).`,
    );
  }

  const sha256 = crypto.createHash('sha256').update(input.buffer).digest('hex');

  return {
    filename,
    format,
    mimeType: CANONICAL_MIME_BY_FORMAT[format],
    sizeBytes: input.buffer.length,
    sha256,
    buffer: input.buffer,
  };
}

export type AllowedImageAssetExt = 'png' | 'jpg' | 'jpeg' | 'webp' | 'gif';

export const MAX_DOCUMENT_ASSET_BYTES = 10 * 1024 * 1024; // 10 MB cap

const CANONICAL_IMAGE_MIME_BY_EXT: Record<AllowedImageAssetExt, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

const ALLOWED_IMAGE_MIMES_BY_EXT: Record<AllowedImageAssetExt, readonly string[]> = {
  png: ['image/png'],
  jpg: ['image/jpeg', 'image/jpg'],
  jpeg: ['image/jpeg', 'image/jpg'],
  webp: ['image/webp'],
  gif: ['image/gif'],
};

export function detectImageAssetExt(filename: string): AllowedImageAssetExt | null {
  const ext = path.extname(filename).toLowerCase();
  switch (ext) {
    case '.png':
      return 'png';
    case '.jpg':
      return 'jpg';
    case '.jpeg':
      return 'jpeg';
    case '.webp':
      return 'webp';
    case '.gif':
      return 'gif';
    default:
      return null;
  }
}

export function getImageMimeTypeForExt(ext: AllowedImageAssetExt): string {
  return CANONICAL_IMAGE_MIME_BY_EXT[ext];
}

export function validateImageMagicBytes(ext: AllowedImageAssetExt, buffer: Buffer): boolean {
  switch (ext) {
    case 'png':
      return (
        buffer.length >= 8 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
      );
    case 'jpg':
    case 'jpeg':
      return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case 'gif':
      return (
        buffer.length >= 6 &&
        (buffer.subarray(0, 6).toString('ascii') === 'GIF87a' ||
          buffer.subarray(0, 6).toString('ascii') === 'GIF89a')
      );
    case 'webp':
      return (
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
      );
  }
}

export interface ValidatedImageAsset {
  filename: string;
  ext: AllowedImageAssetExt;
  mimeType: string;
  sizeBytes: number;
  buffer: Buffer;
}

export function validateImageAsset(input: {
  originalname: string;
  mimetype?: string;
  buffer: Buffer;
  maxBytes?: number;
}): ValidatedImageAsset {
  const maxBytes = input.maxBytes ?? MAX_DOCUMENT_ASSET_BYTES;
  const filename = sanitizeFilename(input.originalname);
  const ext = detectImageAssetExt(filename);

  if (!ext) {
    throw new AppError(
      400,
      'UNSUPPORTED_ASSET_TYPE',
      'Unsupported image asset type. Allowed types: .png, .jpg, .jpeg, .webp, .gif.',
    );
  }

  if (input.buffer.length === 0) {
    throw new AppError(400, 'EMPTY_FILE', 'Uploaded image asset cannot be empty.');
  }

  if (input.buffer.length > maxBytes) {
    throw new AppError(
      413,
      'FILE_TOO_LARGE',
      `Image asset exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
    );
  }

  const normalizedMime = (input.mimetype ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (normalizedMime && !ALLOWED_IMAGE_MIMES_BY_EXT[ext].includes(normalizedMime)) {
    throw new AppError(
      400,
      'INVALID_MIME_TYPE',
      `MIME type "${normalizedMime}" is not allowed for .${ext} image assets.`,
    );
  }

  if (!validateImageMagicBytes(ext, input.buffer)) {
    throw new AppError(
      400,
      'INVALID_FILE_MAGIC_BYTES',
      `Image contents do not match the expected .${ext} signature (magic-byte validation failed).`,
    );
  }

  return {
    filename,
    ext,
    mimeType: CANONICAL_IMAGE_MIME_BY_EXT[ext],
    sizeBytes: input.buffer.length,
    buffer: input.buffer,
  };
}
