import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Document as DocxDocument, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AuthSessionResponse,
  DocumentSummary,
  PdfAnnotationItem,
  PdfAnnotationsExport,
  WorkspaceFileSummary,
  WorkspaceInviteInfo,
  WorkspaceSummary,
} from '@synapse/shared';
import { env } from '../config/env.js';
import { closeDatabase, getDb } from '../db/index.js';
import { users, workspaces } from '../db/schema.js';
import { createUnifiedServer } from '../server.js';
import { LocalDiskFileStorage, S3CompatibleFileStorage } from '../services/fileStorage.js';
import { validateUploadedFile } from '../services/fileValidation.js';

const hasDatabase = Boolean(env.databaseUrl);

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

function buildMinimalPdfBuffer(text = 'SYNAPSE PDF Test'): Buffer {
  const content = `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj\n%% ${text}\n%%EOF\n`;
  return Buffer.from(content, 'utf-8');
}

function buildMinimalPptxBuffer(): Buffer {
  // Minimal ZIP local file header containing ppt/presentation.xml
  const entryName = Buffer.from('ppt/presentation.xml', 'ascii');
  const body = Buffer.from('<p:presentation/>', 'ascii');
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0); // PK\x03\x04
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0, 8);
  header.writeUInt32LE(body.length, 18);
  header.writeUInt32LE(body.length, 22);
  header.writeUInt16LE(entryName.length, 26);
  return Buffer.concat([header, entryName, body]);
}

async function buildRealDocxBuffer(): Promise<Buffer> {
  const doc = new DocxDocument({
    sections: [
      {
        children: [
          new Paragraph({
            heading: HeadingLevel.HEADING_1,
            children: [new TextRun('Imported Project Plan')],
          }),
          new Paragraph({
            children: [
              new TextRun('This paragraph has '),
              new TextRun({ text: 'bold text', bold: true }),
              new TextRun(' and '),
              new TextRun({ text: 'italic text', italics: true }),
              new TextRun('.'),
            ],
          }),
        ],
      },
    ],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}

describe('Phase 9: File Validation & Storage Abstraction (Unit)', () => {
  it('enforces magic-byte validation and rejects spoofed extensions, empty files, and oversized files', async () => {
    const pdfBuffer = buildMinimalPdfBuffer();
    const validPdf = validateUploadedFile({
      originalname: 'notes.pdf',
      mimetype: 'application/pdf',
      buffer: pdfBuffer,
    });
    expect(validPdf.format).toBe('pdf');
    expect(validPdf.mimeType).toBe('application/pdf');

    // Spoofed PDF (plain text renamed to .pdf)
    expect(() =>
      validateUploadedFile({
        originalname: 'fake.pdf',
        mimetype: 'application/pdf',
        buffer: Buffer.from('Hello I am not a PDF'),
      }),
    ).toThrow(/magic-byte validation failed/i);

    // Spoofed DOCX (plain text or PPTX renamed to .docx)
    const pptxBuffer = buildMinimalPptxBuffer();
    expect(() =>
      validateUploadedFile({
        originalname: 'spoofed.docx',
        mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        buffer: pptxBuffer,
      }),
    ).toThrow(/magic-byte validation failed/i);

    // Spoofed PPTX (DOCX renamed to .pptx)
    const docxBuffer = await buildRealDocxBuffer();
    expect(() =>
      validateUploadedFile({
        originalname: 'spoofed.pptx',
        mimetype: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        buffer: docxBuffer,
      }),
    ).toThrow(/magic-byte validation failed/i);

    // Binary null bytes disguised as .txt or .md
    expect(() =>
      validateUploadedFile({
        originalname: 'binary.txt',
        mimetype: 'text/plain',
        buffer: Buffer.from([0x00, 0x01, 0x02, 0x03]),
      }),
    ).toThrow(/magic-byte validation failed/i);

    // Unsupported extension
    expect(() =>
      validateUploadedFile({
        originalname: 'script.exe',
        mimetype: 'application/octet-stream',
        buffer: Buffer.from('MZ'),
      }),
    ).toThrow(/Unsupported file extension/i);

    // Empty file
    expect(() =>
      validateUploadedFile({
        originalname: 'empty.txt',
        mimetype: 'text/plain',
        buffer: Buffer.alloc(0),
      }),
    ).toThrow(/cannot be empty/i);

    // Exceeds maxBytes
    expect(() =>
      validateUploadedFile({
        originalname: 'big.txt',
        mimetype: 'text/plain',
        buffer: Buffer.from('a'.repeat(2048)),
        maxBytes: 1024,
      }),
    ).toThrow(/exceeds maximum allowed size/i);
  });

  it('prevents path traversal in LocalDiskFileStorage and validates S3CompatibleFileStorage config', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'synapse-storage-test-'));
    try {
      const local = new LocalDiskFileStorage(tmpDir);
      await local.putObject('ws1/hello.txt', Buffer.from('hello'), 'text/plain');
      expect(await local.exists('ws1/hello.txt')).toBe(true);
      expect((await local.getObject('ws1/hello.txt')).toString('utf-8')).toBe('hello');
      await local.deleteObject('ws1/hello.txt');
      expect(await local.exists('ws1/hello.txt')).toBe(false);

      await expect(
        local.putObject('../escape.txt', Buffer.from('bad'), 'text/plain'),
      ).rejects.toThrow(/Invalid file storage key/i);

      expect(() => new S3CompatibleFileStorage({})).toThrow(
        /required when FILE_STORAGE_BACKEND=s3/i,
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!hasDatabase)(
  'Phase 9: Files API, Interoperability, PDF Annotations & RBAC',
  () => {
    let server: http.Server;
    let baseUrl = '';

    const createdUserIds: string[] = [];
    const createdWorkspaceIds: string[] = [];

    beforeAll(async () => {
      const unified = await createUnifiedServer();
      server = unified.httpServer;
      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve());
      });
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
    });

    afterAll(async () => {
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      const db = getDb();
      if (db && createdWorkspaceIds.length > 0) {
        await db.delete(workspaces).where(inArray(workspaces.id, createdWorkspaceIds));
      }
      if (db && createdUserIds.length > 0) {
        await db.delete(users).where(inArray(users.id, createdUserIds));
      }
      await closeDatabase();
    });

    async function registerUser(label: string): Promise<{
      userId: string;
      cookie: string;
      csrfToken: string;
    }> {
      const email = `phase9-${label}-${crypto.randomUUID()}@synapse.test`;
      const res = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          displayName: `Phase9 ${label}`,
          password: 'TestPassword123!',
        }),
      });
      expect(res.status).toBe(201);
      const cookie = extractCookie(res.headers.get('set-cookie'));
      const body = (await res.json()) as AuthSessionResponse;
      createdUserIds.push(body.user.id);
      return { userId: body.user.id, cookie, csrfToken: body.csrfToken };
    }

    it('supports upload, download, DOCX/MD/TXT import & export, PPTX attachment, PDF overlay annotations, and RBAC', async () => {
      const owner = await registerUser('owner');
      const viewer = await registerUser('viewer');

      // Create workspace
      const wsRes = await fetch(`${baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: owner.cookie,
          'X-CSRF-Token': owner.csrfToken,
        },
        body: JSON.stringify({ name: 'Phase 9 Files Workspace', description: 'Testing files' }),
      });
      expect(wsRes.status).toBe(201);
      const wsBody = (await wsRes.json()) as { workspace: WorkspaceSummary };
      const workspaceId = wsBody.workspace.id;
      createdWorkspaceIds.push(workspaceId);

      // Invite viewer
      const invRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/invites`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: owner.cookie,
          'X-CSRF-Token': owner.csrfToken,
        },
        body: JSON.stringify({ role: 'viewer', expiration: '24h' }),
      });
      expect(invRes.status).toBe(201);
      const invBody = (await invRes.json()) as { invite: WorkspaceInviteInfo };

      const joinRes = await fetch(`${baseUrl}/api/invites/${invBody.invite.code}/accept`, {
        method: 'POST',
        headers: {
          Cookie: viewer.cookie,
          'X-CSRF-Token': viewer.csrfToken,
        },
      });
      expect(joinRes.status).toBe(200);

      // 1. Upload PDF (Owner)
      const pdfBuffer = buildMinimalPdfBuffer('Phase 9 PDF Payload');
      const pdfForm = new FormData();
      pdfForm.append(
        'file',
        new Blob([new Uint8Array(pdfBuffer)], { type: 'application/pdf' }),
        'paper.pdf',
      );
      const uploadPdfRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/files`, {
        method: 'POST',
        headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
        body: pdfForm,
      });
      expect(uploadPdfRes.status).toBe(201);
      const uploadedPdf = ((await uploadPdfRes.json()) as { file: WorkspaceFileSummary }).file;
      expect(uploadedPdf.format).toBe('pdf');

      // 2. Upload PPTX attachment (Owner)
      const pptxBuffer = buildMinimalPptxBuffer();
      const pptxForm = new FormData();
      pptxForm.append(
        'file',
        new Blob([new Uint8Array(pptxBuffer)], {
          type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        }),
        'slides.pptx',
      );
      const uploadPptxRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/files`, {
        method: 'POST',
        headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
        body: pptxForm,
      });
      expect(uploadPptxRes.status).toBe(201);
      const uploadedPptx = ((await uploadPptxRes.json()) as { file: WorkspaceFileSummary }).file;
      expect(uploadedPptx.format).toBe('pptx');

      // 3. Reject spoofed magic-byte file
      const badForm = new FormData();
      badForm.append('file', new Blob(['not a pdf'], { type: 'application/pdf' }), 'spoof.pdf');
      const badUploadRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/files`, {
        method: 'POST',
        headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
        body: badForm,
      });
      expect(badUploadRes.status).toBe(400);

      // 4. Viewer cannot upload or delete
      const viewerForm = new FormData();
      viewerForm.append('file', new Blob(['hello'], { type: 'text/plain' }), 'viewer.txt');
      const viewerUploadRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/files`, {
        method: 'POST',
        headers: { Cookie: viewer.cookie, 'X-CSRF-Token': viewer.csrfToken },
        body: viewerForm,
      });
      expect(viewerUploadRes.status).toBe(403);

      const viewerDeleteRes = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/files/${uploadedPptx.id}`,
        {
          method: 'DELETE',
          headers: { Cookie: viewer.cookie, 'X-CSRF-Token': viewer.csrfToken },
        },
      );
      expect(viewerDeleteRes.status).toBe(403);

      // 5. Viewer CAN list and download files
      const listRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/files`, {
        headers: { Cookie: viewer.cookie },
      });
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as { files: WorkspaceFileSummary[] };
      expect(listBody.files.length).toBe(2);

      const dlRes = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/files/${uploadedPptx.id}/download`,
        { headers: { Cookie: viewer.cookie } },
      );
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers.get('x-content-type-options')).toBe('nosniff');
      const dlBuf = Buffer.from(await dlRes.arrayBuffer());
      expect(dlBuf.equals(pptxBuffer)).toBe(true);

      // 6. PDF non-destructive overlay annotations (Owner creates, Viewer blocked from creating, Viewer can export)
      const annRes = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/files/${uploadedPdf.id}/annotations`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: owner.cookie,
            'X-CSRF-Token': owner.csrfToken,
          },
          body: JSON.stringify({
            pageNumber: 1,
            type: 'sticky_note',
            color: '#890149',
            rect: { x: 0.25, y: 0.3, width: 0.04, height: 0.04 },
            comment: 'Review methodology section',
          }),
        },
      );
      expect(annRes.status).toBe(201);
      const createdAnn = ((await annRes.json()) as { annotation: PdfAnnotationItem }).annotation;
      expect(createdAnn.comment).toBe('Review methodology section');

      // Viewer cannot create annotation
      const viewerAnnRes = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/files/${uploadedPdf.id}/annotations`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: viewer.cookie,
            'X-CSRF-Token': viewer.csrfToken,
          },
          body: JSON.stringify({
            pageNumber: 1,
            type: 'highlight',
            color: '#890149',
            rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.05 },
            comment: 'Unauthorized',
          }),
        },
      );
      expect(viewerAnnRes.status).toBe(403);

      // Viewer CAN export annotations JSON and PDF binary remains unmodified
      const exportAnnRes = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/files/${uploadedPdf.id}/annotations/export`,
        { headers: { Cookie: viewer.cookie } },
      );
      expect(exportAnnRes.status).toBe(200);
      const exportedAnn = (await exportAnnRes.json()) as PdfAnnotationsExport;
      expect(exportedAnn.annotationCount).toBe(1);
      expect(exportedAnn.annotations[0]?.comment).toBe('Review methodology section');

      const pdfAfterRes = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/files/${uploadedPdf.id}/download`,
        { headers: { Cookie: viewer.cookie } },
      );
      const pdfAfterHash = crypto
        .createHash('sha256')
        .update(Buffer.from(await pdfAfterRes.arrayBuffer()))
        .digest('hex');
      expect(pdfAfterHash).toBe(uploadedPdf.sha256);

      // 7. Import DOCX into Document & export to DOCX, MD, TXT
      const docxBuffer = await buildRealDocxBuffer();
      const importForm = new FormData();
      importForm.append(
        'file',
        new Blob([new Uint8Array(docxBuffer)], {
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        }),
        'project-plan.docx',
      );
      const importRes = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/files/import-document`,
        {
          method: 'POST',
          headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
          body: importForm,
        },
      );
      expect(importRes.status).toBe(201);
      const importedDoc = ((await importRes.json()) as { document: DocumentSummary }).document;
      expect(importedDoc.title).toBe('project-plan');

      // Viewer can export imported document as MD, TXT, and DOCX
      const expMdRes = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/documents/${importedDoc.id}/export?format=md`,
        { headers: { Cookie: viewer.cookie } },
      );
      expect(expMdRes.status).toBe(200);
      const mdText = await expMdRes.text();
      expect(mdText).toContain('Imported Project Plan');
      expect(mdText).toContain('**bold text**');
      expect(mdText).toContain('*italic text*');

      const expTxtRes = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/documents/${importedDoc.id}/export?format=txt`,
        { headers: { Cookie: viewer.cookie } },
      );
      expect(expTxtRes.status).toBe(200);
      const txtText = await expTxtRes.text();
      expect(txtText).toContain('Imported Project Plan');
      expect(txtText).toContain('bold text');

      const expDocxRes = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/documents/${importedDoc.id}/export?format=docx`,
        { headers: { Cookie: viewer.cookie } },
      );
      expect(expDocxRes.status).toBe(200);
      const expDocxBuf = Buffer.from(await expDocxRes.arrayBuffer());
      expect(expDocxBuf[0]).toBe(0x50); // 'P'
      expect(expDocxBuf[1]).toBe(0x4b); // 'K'

      // 8. Import Markdown (including H4 clamped to H3) & TXT directly
      const mdForm = new FormData();
      mdForm.append(
        'file',
        new Blob(['# Hello MD\n\n#### Subheading\n\n- Item A\n- Item B\n'], {
          type: 'text/markdown',
        }),
        'readme.md',
      );
      const mdImportRes = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/files/import-document`,
        {
          method: 'POST',
          headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
          body: mdForm,
        },
      );
      expect(mdImportRes.status).toBe(201);
      const mdDoc = ((await mdImportRes.json()) as { document: DocumentSummary }).document;
      const mdExportRes = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/documents/${mdDoc.id}/export?format=md`,
        { headers: { Cookie: viewer.cookie } },
      );
      expect(mdExportRes.status).toBe(200);
      const mdExported = await mdExportRes.text();
      expect(mdExported).toContain('### Subheading');

      const txtForm = new FormData();
      txtForm.append(
        'file',
        new Blob(['First paragraph.\n\nSecond paragraph.'], { type: 'text/plain' }),
        'notes.txt',
      );
      const txtImportRes = await fetch(
        `${baseUrl}/api/workspaces/${workspaceId}/files/import-document`,
        {
          method: 'POST',
          headers: { Cookie: owner.cookie, 'X-CSRF-Token': owner.csrfToken },
          body: txtForm,
        },
      );
      expect(txtImportRes.status).toBe(201);
    });
  },
);
