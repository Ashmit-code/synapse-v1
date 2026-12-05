import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { inArray } from 'drizzle-orm';
import express from 'express';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  getDocumentPageLayoutFromCrdt,
  getPageFragment,
  getPageLayoutFromCrdt,
  listPagesSnapshot,
  type AuthSessionResponse,
  type DocumentSummary,
  type WorkspaceInviteInfo,
  type WorkspaceSummary,
} from '@synapse/shared';
import { env } from '../config/env.js';
import { closeDatabase, getDb } from '../db/index.js';
import { users, workspaces } from '../db/schema.js';
import { errorHandler } from '../middleware/errorHandler.js';
import { createFilesRouter } from '../routes/files.js';
import { createUnifiedServer } from '../server.js';
import { importFileBufferToYDoc } from '../services/documentInteroperability.js';
import { LocalDiskFileStorage, type FileStorageAdapter } from '../services/fileStorage.js';
import { MAX_DOCUMENT_ASSET_BYTES, validateImageAsset } from '../services/fileValidation.js';

const hasDatabase = Boolean(env.databaseUrl);

// 1x1 transparent PNG
const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

async function buildCustomDocxBuffer(options: {
  documentXml: string;
  relsXml?: string;
  stylesXml?: string;
  numberingXml?: string;
  media?: Record<string, Buffer>;
}): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/contenttypes">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Default Extension="svg" ContentType="image/svg+xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file('word/document.xml', options.documentXml);
  if (options.relsXml) {
    zip.file('word/_rels/document.xml.rels', options.relsXml);
  }
  if (options.stylesXml) {
    zip.file('word/styles.xml', options.stylesXml);
  }
  if (options.numberingXml) {
    zip.file('word/numbering.xml', options.numberingXml);
  }
  if (options.media) {
    for (const [name, buf] of Object.entries(options.media)) {
      zip.file(`word/media/${name}`, buf);
    }
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('Stage 3: OOXML DOCX Importer & Asset Validation (Unit)', () => {
  it('validates allowed image assets and rejects SVG, spoofed magic bytes, and >10 MB payloads', () => {
    const validPng = validateImageAsset({
      originalname: 'photo.png',
      mimetype: 'image/png',
      buffer: TINY_PNG_BUFFER,
    });
    expect(validPng.ext).toBe('png');
    expect(validPng.mimeType).toBe('image/png');

    // SVG blocked
    expect(() =>
      validateImageAsset({
        originalname: 'vector.svg',
        mimetype: 'image/svg+xml',
        buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      }),
    ).toThrow(/Unsupported image asset type/i);

    // Spoofed PNG magic bytes
    expect(() =>
      validateImageAsset({
        originalname: 'fake.png',
        mimetype: 'image/png',
        buffer: Buffer.from('not-a-png'),
      }),
    ).toThrow(/magic-byte validation failed/i);

    // Oversized (>10 MB)
    expect(() =>
      validateImageAsset({
        originalname: 'huge.png',
        mimetype: 'image/png',
        buffer: Buffer.alloc(MAX_DOCUMENT_ASSET_BYTES + 1, 0),
      }),
    ).toThrow(/exceeds maximum allowed size/i);
  });

  it('deletePrefix safely removes nested asset directories and ignores missing prefixes', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'synapse-stage3-storage-'));
    try {
      const storage = new LocalDiskFileStorage(tmpDir);
      await storage.putObject('doc-assets/ws1/doc1/a.png', TINY_PNG_BUFFER, 'image/png');
      await storage.putObject('doc-assets/ws1/doc1/b.png', TINY_PNG_BUFFER, 'image/png');
      expect(await storage.exists('doc-assets/ws1/doc1/a.png')).toBe(true);

      await storage.deletePrefix('doc-assets/ws1/doc1');
      expect(await storage.exists('doc-assets/ws1/doc1/a.png')).toBe(false);
      expect(await storage.exists('doc-assets/ws1/doc1/b.png')).toBe(false);

      // Should not throw on non-existent prefix
      await expect(storage.deletePrefix('doc-assets/ws1/does-not-exist')).resolves.toBeUndefined();
      // Should reject path traversal
      await expect(storage.deletePrefix('../escape')).rejects.toThrow(/Invalid file storage key/i);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('imports flowing paragraphs, headings, inline marks, links, lists, pageBreak, pageBreakBefore, tables, and images into Yjs', async () => {
    const stylesXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>
</w:styles>`;

    const numberingXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl>
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="2">
    <w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="10"><w:abstractNumId w:val="1"/></w:num>
  <w:num w:numId="20"><w:abstractNumId w:val="2"/></w:num>
</w:numbering>`;

    const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://synapse.example.com" TargetMode="External"/>
  <Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/diagram.png"/>
  <Relationship Id="rIdSvg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/blocked.svg"/>
</Relationships>`;

    const documentXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Architecture Overview</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>Normal </w:t></w:r>
      <w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r>
      <w:r><w:t> and </w:t></w:r>
      <w:r><w:rPr><w:i/></w:rPr><w:t>italic</w:t></w:r>
      <w:r><w:t> </w:t></w:r>
      <w:hyperlink r:id="rIdLink"><w:r><w:t>docs</w:t></w:r></w:hyperlink>
    </w:p>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="10"/></w:numPr></w:pPr>
      <w:r><w:t>Bullet A</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="10"/></w:numPr></w:pPr>
      <w:r><w:t>Bullet B</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="20"/></w:numPr></w:pPr>
      <w:r><w:t>Step 1</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:br w:type="page"/></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pageBreakBefore/></w:pPr>
      <w:r><w:t>Forced Top Paragraph</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc><w:p><w:r><w:t>Col A</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Col B</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Val 1</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Val 2</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p>
      <w:r>
        <w:drawing>
          <wp:inline>
            <wp:docPr id="1" name="Diagram" descr="Architecture Diagram"/>
            <a:graphic><a:graphicData><a:blip r:embed="rIdImg"/></a:graphicData></a:graphic>
          </wp:inline>
        </w:drawing>
      </w:r>
    </w:p>
    <w:p>
      <w:r>
        <w:drawing>
          <wp:inline>
            <a:graphic><a:graphicData><a:blip r:embed="rIdSvg"/></a:graphicData></a:graphic>
          </wp:inline>
        </w:drawing>
      </w:r>
    </w:p>
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/>
    </w:sectPr>
  </w:body>
</w:document>`;

    const docxBuffer = await buildCustomDocxBuffer({
      documentXml,
      relsXml,
      stylesXml,
      numberingXml,
      media: {
        'diagram.png': TINY_PNG_BUFFER,
        'blocked.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      },
    });

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'synapse-stage3-import-'));
    try {
      const storage = new LocalDiskFileStorage(tmpDir);
      const wsId = crypto.randomUUID();
      const docId = crypto.randomUUID();

      const { ydoc, warnings } = await importFileBufferToYDoc({
        format: 'docx',
        buffer: docxBuffer,
        title: 'Stage 3 Test',
        assetContext: { workspaceId: wsId, documentId: docId, storage },
      });

      // SVG image was skipped with warning
      expect(warnings.some((w) => w.includes('blocked.svg'))).toBe(true);

      // Single logical page (same geometry across doc)
      const pages = listPagesSnapshot(ydoc).filter((p) => p.status === 'active');
      expect(pages).toHaveLength(1);

      // Letter Portrait with 0.5in (12.7mm) margins preserved
      const docLayout = getDocumentPageLayoutFromCrdt(ydoc);
      expect(docLayout.paperSize).toBe('LETTER');
      expect(docLayout.orientation).toBe('portrait');
      expect(docLayout.margins.top).toBeCloseTo(12.7, 1);

      const frag = getPageFragment(ydoc, pages[0]!.id);
      const nodes = frag.toArray().filter((n): n is Y.XmlElement => n instanceof Y.XmlElement);
      const nodeNames = nodes.map((n) => n.nodeName);

      expect(nodeNames).toEqual([
        'heading',
        'paragraph',
        'bulletList',
        'orderedList',
        'pageBreak',
        'paragraph',
        'table',
        'image',
      ]);

      // pageBreakBefore preserved
      const forcedPara = nodes[5]!;
      expect(forcedPara.getAttribute('pageBreakBefore')).toBe(true);

      // Table structure preserved (not flattened)
      const tableNode = nodes[6]!;
      const rows = tableNode.toArray() as Y.XmlElement[];
      expect(rows).toHaveLength(2);
      expect((rows[0]!.toArray()[0] as Y.XmlElement).nodeName).toBe('tableHeader');
      expect((rows[1]!.toArray()[0] as Y.XmlElement).nodeName).toBe('tableCell');

      // Image URL stored & persisted on disk
      const imgNode = nodes[7]!;
      const src = String(imgNode.getAttribute('src'));
      expect(src).toMatch(
        new RegExp(`^/api/workspaces/${wsId}/documents/${docId}/assets/[0-9a-f-]+\\.png$`),
      );
      expect(imgNode.getAttribute('alt')).toBe('Architecture Diagram');
      const assetId = src.split('/').pop()!;
      expect(await storage.exists(`doc-assets/${wsId}/${docId}/${assetId}`)).toBe(true);

      ydoc.destroy();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('splits differing-geometry paragraph-level <w:sectPr> sections into separate logical pages', async () => {
    const documentXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr>
        <w:sectPr>
          <w:pgSz w:w="11906" w:h="16838"/>
          <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
        </w:sectPr>
      </w:pPr>
      <w:r><w:t>Section 1: A4 Portrait</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr>
        <w:sectPr>
          <w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>
          <w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/>
        </w:sectPr>
      </w:pPr>
      <w:r><w:t>Section 2: Letter Landscape</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>Section 3: Final A4 Portrait</w:t></w:r>
    </w:p>
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
    </w:sectPr>
  </w:body>
</w:document>`;

    const docxBuffer = await buildCustomDocxBuffer({ documentXml });
    const { ydoc } = await importFileBufferToYDoc({
      format: 'docx',
      buffer: docxBuffer,
      title: 'Multi-Section Geometry',
    });

    const pages = listPagesSnapshot(ydoc).filter((p) => p.status === 'active');
    expect(pages).toHaveLength(3);

    const layout1 = getPageLayoutFromCrdt(ydoc, pages[0]!.id);
    const layout2 = getPageLayoutFromCrdt(ydoc, pages[1]!.id);
    const layout3 = getPageLayoutFromCrdt(ydoc, pages[2]!.id);

    expect(layout1.paperSize).toBe('A4');
    expect(layout1.orientation).toBe('portrait');

    expect(layout2.paperSize).toBe('LETTER');
    expect(layout2.orientation).toBe('landscape');
    expect(layout2.margins.top).toBeCloseTo(12.7, 1);

    expect(layout3.paperSize).toBe('A4');
    expect(layout3.orientation).toBe('portrait');

    ydoc.destroy();
  });

  it('extracts <mc:AlternateContent> wrapped <w:drawing> images', async () => {
    const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdAlt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/alt.png"/>
</Relationships>`;
    const documentXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    <w:p>
      <w:r>
        <mc:AlternateContent>
          <mc:Choice Requires="wps">
            <w:drawing>
              <wp:inline>
                <wp:docPr id="2" name="AltChart" descr="Alternate Content PNG"/>
                <a:graphic><a:graphicData><a:blip r:embed="rIdAlt"/></a:graphicData></a:graphic>
              </wp:inline>
            </w:drawing>
          </mc:Choice>
        </mc:AlternateContent>
      </w:r>
    </w:p>
  </w:body>
</w:document>`;

    const docxBuffer = await buildCustomDocxBuffer({
      documentXml,
      relsXml,
      media: { 'alt.png': TINY_PNG_BUFFER },
    });

    const { ydoc } = await importFileBufferToYDoc({
      format: 'docx',
      buffer: docxBuffer,
      title: 'AlternateContent Test',
    });

    const pages = listPagesSnapshot(ydoc).filter((p) => p.status === 'active');
    const frag = getPageFragment(ydoc, pages[0]!.id);
    const nodes = frag.toArray().filter((n): n is Y.XmlElement => n instanceof Y.XmlElement);
    expect(nodes.map((n) => n.nodeName)).toEqual(['image']);
    expect(String(nodes[0]!.getAttribute('src'))).toMatch(/^data:image\/png;base64,/);
    expect(nodes[0]!.getAttribute('alt')).toBe('Alternate Content PNG');

    ydoc.destroy();
  });
});

describe.skipIf(!hasDatabase)(
  'Stage 3: DOCX Import pageCount & Document Asset API (Integration)',
  () => {
    let server: http.Server;
    let baseUrl = '';
    let storageDir = '';
    const createdUserIds: string[] = [];
    const createdWorkspaceIds: string[] = [];

    beforeAll(async () => {
      storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'synapse-stage3-api-'));
      const unified = await createUnifiedServer({
        storage: new LocalDiskFileStorage(storageDir),
        rateLimit: { authMax: 200, inviteMax: 200, uploadMax: 200 },
      });
      server = unified.httpServer;
      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve());
      });
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (storageDir) {
        await fs.rm(storageDir, { recursive: true, force: true }).catch(() => undefined);
      }
      const db = getDb();
      if (db) {
        if (createdWorkspaceIds.length > 0) {
          await db.delete(workspaces).where(inArray(workspaces.id, createdWorkspaceIds));
        }
        if (createdUserIds.length > 0) {
          await db.delete(users).where(inArray(users.id, createdUserIds));
        }
      }
      await closeDatabase();
    });

    async function registerUser(displayName: string) {
      const email = `stage3-${crypto.randomUUID()}@synapse.test`;
      const res = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'CorrectHorse99!', displayName }),
      });
      expect(res.status).toBe(201);
      const data = (await res.json()) as AuthSessionResponse;
      createdUserIds.push(data.user.id);
      const cookie = extractCookie(res.headers.get('set-cookie'));
      return { user: data.user, cookie, csrfToken: data.csrfToken };
    }

    it('sets dynamic pageCount on multi-section DOCX import, enforces asset RBAC/security, and cleans up assets on DELETE', async () => {
      const owner = await registerUser('Stage3 Owner');
      const viewer = await registerUser('Stage3 Viewer');

      const wsRes = await fetch(`${baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: owner.cookie,
          'x-csrf-token': owner.csrfToken,
        },
        body: JSON.stringify({ name: 'Stage3 Asset WS' }),
      });
      expect(wsRes.status).toBe(201);
      const ws = ((await wsRes.json()) as { workspace: WorkspaceSummary }).workspace;
      createdWorkspaceIds.push(ws.id);

      // Invite viewer
      const invRes = await fetch(`${baseUrl}/api/workspaces/${ws.id}/invites`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: owner.cookie,
          'x-csrf-token': owner.csrfToken,
        },
        body: JSON.stringify({ role: 'viewer' }),
      });
      expect(invRes.status).toBe(201);
      const invite = ((await invRes.json()) as { invite: WorkspaceInviteInfo }).invite;

      const joinRes = await fetch(`${baseUrl}/api/invites/${invite.code}/accept`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: viewer.cookie,
          'x-csrf-token': viewer.csrfToken,
        },
        body: JSON.stringify({}),
      });
      expect(joinRes.status).toBe(200);

      // Build 2-section DOCX with embedded PNG
      const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.png"/>
</Relationships>`;
      const documentXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    <w:p>
      <w:pPr>
        <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
      </w:pPr>
      <w:r>
        <w:drawing>
          <wp:inline><a:graphic><a:graphicData><a:blip r:embed="rIdImg1"/></a:graphicData></a:graphic></wp:inline>
        </w:drawing>
      </w:r>
    </w:p>
    <w:p><w:r><w:t>Second landscape section</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr>
  </w:body>
</w:document>`;

      const docxBuffer = await buildCustomDocxBuffer({
        documentXml,
        relsXml,
        media: { 'logo.png': TINY_PNG_BUFFER },
      });

      const form = new FormData();
      form.append(
        'file',
        new Blob([new Uint8Array(docxBuffer)], {
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        }),
        'multi-section.docx',
      );
      form.append('title', 'Imported Multi-Section');

      const importRes = await fetch(`${baseUrl}/api/workspaces/${ws.id}/files/import-document`, {
        method: 'POST',
        headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
        body: form,
      });
      expect(importRes.status).toBe(201);
      const imported = (await importRes.json()) as {
        document: DocumentSummary;
        warnings: string[];
      };
      expect(imported.document.pageCount).toBe(2);

      // Upload an image asset via POST .../assets (Owner succeeds, Viewer gets 403)
      const assetForm = new FormData();
      assetForm.append('file', new Blob([TINY_PNG_BUFFER], { type: 'image/png' }), 'inline.png');

      const viewerUploadRes = await fetch(
        `${baseUrl}/api/workspaces/${ws.id}/documents/${imported.document.id}/assets`,
        {
          method: 'POST',
          headers: { cookie: viewer.cookie, 'x-csrf-token': viewer.csrfToken },
          body: assetForm,
        },
      );
      expect(viewerUploadRes.status).toBe(403);

      const ownerUploadRes = await fetch(
        `${baseUrl}/api/workspaces/${ws.id}/documents/${imported.document.id}/assets`,
        {
          method: 'POST',
          headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
          body: assetForm,
        },
      );
      expect(ownerUploadRes.status).toBe(201);
      const assetPayload = (await ownerUploadRes.json()) as {
        asset: { assetId: string; url: string; mimeType: string; sizeBytes: number };
      };
      expect(assetPayload.asset.mimeType).toBe('image/png');

      // Viewer can GET the uploaded asset
      const viewerGetRes = await fetch(`${baseUrl}${assetPayload.asset.url}`, {
        headers: { cookie: viewer.cookie },
      });
      expect(viewerGetRes.status).toBe(200);
      expect(viewerGetRes.headers.get('content-type')).toBe('image/png');
      expect(viewerGetRes.headers.get('x-content-type-options')).toBe('nosniff');

      // SVG upload rejected
      const svgForm = new FormData();
      svgForm.append(
        'file',
        new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'], { type: 'image/svg+xml' }),
        'bad.svg',
      );
      const svgRes = await fetch(
        `${baseUrl}/api/workspaces/${ws.id}/documents/${imported.document.id}/assets`,
        {
          method: 'POST',
          headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
          body: svgForm,
        },
      );
      expect(svgRes.status).toBe(400);

      // Permanent DELETE cleans up all document assets via deletePrefix
      const delRes = await fetch(
        `${baseUrl}/api/workspaces/${ws.id}/documents/${imported.document.id}`,
        {
          method: 'DELETE',
          headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
        },
      );
      expect(delRes.status).toBe(200);

      const afterDelGet = await fetch(`${baseUrl}${assetPayload.asset.url}`, {
        headers: { cookie: owner.cookie },
      });
      expect(afterDelGet.status).toBe(404);
    });

    it('rolls back stored document assets via deletePrefix if DB insert fails during DOCX import', async () => {
      const owner = await registerUser('Stage3 Rollback Owner');
      const wsRes = await fetch(`${baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: owner.cookie,
          'x-csrf-token': owner.csrfToken,
        },
        body: JSON.stringify({ name: 'Stage3 Rollback WS' }),
      });
      expect(wsRes.status).toBe(201);
      const ws = ((await wsRes.json()) as { workspace: WorkspaceSummary }).workspace;
      createdWorkspaceIds.push(ws.id);

      const realDb = getDb()!;
      const rollbackTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'synapse-stage3-rollback-'));
      const diskStorage = new LocalDiskFileStorage(rollbackTmpDir);
      const putKeys: string[] = [];
      const deletedPrefixes: string[] = [];

      const spyStorage: FileStorageAdapter = {
        backend: diskStorage.backend,
        async putObject(key, data, contentType) {
          putKeys.push(key);
          return diskStorage.putObject(key, data, contentType);
        },
        getObject: (key) => diskStorage.getObject(key),
        deleteObject: (key) => diskStorage.deleteObject(key),
        async deletePrefix(prefix) {
          deletedPrefixes.push(prefix);
          return diskStorage.deletePrefix(prefix);
        },
        exists: (key) => diskStorage.exists(key),
      };

      const failingDb = new Proxy(realDb, {
        get(target, prop, receiver) {
          if (prop === 'insert') {
            return () => {
              throw new Error('Injected DB insert failure');
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      const faultApp = express();
      faultApp.use((req, _res, next) => {
        req.db = failingDb as typeof realDb;
        next();
      });
      faultApp.use('/api', createFilesRouter({ storage: spyStorage }));
      faultApp.use(errorHandler);

      const faultServer = http.createServer(faultApp);
      await new Promise<void>((resolve) => faultServer.listen(0, '127.0.0.1', () => resolve()));

      try {
        const addr = faultServer.address() as AddressInfo;
        const faultBaseUrl = `http://127.0.0.1:${addr.port}`;

        const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/rollback.png"/>
</Relationships>`;
        const documentXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    <w:p>
      <w:r>
        <w:drawing>
          <wp:inline><a:graphic><a:graphicData><a:blip r:embed="rIdImg1"/></a:graphicData></a:graphic></wp:inline>
        </w:drawing>
      </w:r>
    </w:p>
  </w:body>
</w:document>`;
        const docxBuffer = await buildCustomDocxBuffer({
          documentXml,
          relsXml,
          media: { 'rollback.png': TINY_PNG_BUFFER },
        });

        const form = new FormData();
        form.append(
          'file',
          new Blob([new Uint8Array(docxBuffer)], {
            type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          }),
          'rollback.docx',
        );

        const res = await fetch(`${faultBaseUrl}/api/workspaces/${ws.id}/files/import-document`, {
          method: 'POST',
          headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrfToken },
          body: form,
        });

        expect(res.status).toBe(500);
        expect(putKeys).toHaveLength(1);
        expect(deletedPrefixes).toHaveLength(1);
        expect(putKeys[0]!.startsWith(`${deletedPrefixes[0]!}/`)).toBe(true);
        expect(await diskStorage.exists(putKeys[0]!)).toBe(false);
      } finally {
        await new Promise<void>((resolve) => faultServer.close(() => resolve()));
        await fs.rm(rollbackTmpDir, { recursive: true, force: true });
      }
    });
  },
);
