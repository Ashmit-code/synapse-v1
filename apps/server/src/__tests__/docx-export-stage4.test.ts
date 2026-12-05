import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import { inArray } from 'drizzle-orm';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  createPage,
  getDocumentPageLayoutFromCrdt,
  getPageFragment,
  getPageLayoutFromCrdt,
  HYDRATION_ORIGIN,
  listPagesSnapshot,
  mmToTwips,
  setDocumentPageLayoutInCrdt,
  setDocumentTitleInCrdt,
  type AuthSessionResponse,
  type DocumentSummary,
  type WorkspaceSummary,
} from '@synapse/shared';
import { env } from '../config/env.js';
import { closeDatabase, getDb } from '../db/index.js';
import { users, workspaces } from '../db/schema.js';
import { createUnifiedServer } from '../server.js';
import {
  exportYDocToDocxBuffer,
  exportYDocToMarkdown,
  exportYDocToPlainText,
  importFileBufferToYDoc,
} from '../services/documentInteroperability.js';
import { LocalDiskFileStorage } from '../services/fileStorage.js';

const hasDatabase = Boolean(env.databaseUrl);

// 1x1 valid PNG (red pixel)
const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function extractCookie(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0] ?? '';
}

function buildInlineText(text: string, attrs: Record<string, unknown> = {}): Y.XmlText {
  const t = new Y.XmlText();
  t.insert(0, text, attrs);
  return t;
}

describe('Stage 4: Standard Editable DOCX Export & Round-Trip (Unit)', () => {
  it('exports A4/Letter, orientation, margins, breaks, tables with colspan, images, lists, and no synthetic title/Page 1 headings', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'synapse-stage4-export-'));
    try {
      const storage = new LocalDiskFileStorage(tmpDir);
      const wsId = crypto.randomUUID();
      const docId = crypto.randomUUID();
      const assetId = `${crypto.randomUUID()}.png`;
      await storage.putObject(
        `doc-assets/${wsId}/${docId}/${assetId}`,
        TINY_PNG_BUFFER,
        'image/png',
      );

      // Also put a foreign workspace image that MUST NOT be leaked
      const foreignWsId = crypto.randomUUID();
      const foreignAssetId = `${crypto.randomUUID()}.png`;
      await storage.putObject(
        `doc-assets/${foreignWsId}/${docId}/${foreignAssetId}`,
        TINY_PNG_BUFFER,
        'image/png',
      );

      const ydoc = new Y.Doc();
      setDocumentTitleInCrdt(ydoc, 'Synthetic Title Should Not Appear', HYDRATION_ORIGIN);
      setDocumentPageLayoutInCrdt(
        ydoc,
        {
          paperSize: 'LETTER',
          orientation: 'portrait',
          margins: { top: 12.7, right: 12.7, bottom: 12.7, left: 12.7 },
        },
        HYDRATION_ORIGIN,
      );

      const page1Id = createPage(ydoc, 'Page 1', HYDRATION_ORIGIN);
      const frag1 = getPageFragment(ydoc, page1Id);

      ydoc.transact(() => {
        const h1 = new Y.XmlElement('heading');
        h1.setAttribute('level', 1 as unknown as string);
        h1.insert(0, [buildInlineText('Project Charter')]);

        const p = new Y.XmlElement('paragraph');
        p.insert(0, [
          buildInlineText('Normal '),
          buildInlineText('bold', { bold: {} }),
          buildInlineText(' '),
          buildInlineText('link', { link: { href: 'https://synapse.example.com' } }),
        ]);

        const ul = new Y.XmlElement('bulletList');
        const uli = new Y.XmlElement('listItem');
        const ulp = new Y.XmlElement('paragraph');
        ulp.insert(0, [buildInlineText('Bullet item')]);
        uli.insert(0, [ulp]);
        ul.insert(0, [uli]);

        const ol = new Y.XmlElement('orderedList');
        const oli = new Y.XmlElement('listItem');
        const olp = new Y.XmlElement('paragraph');
        olp.insert(0, [buildInlineText('Ordered item')]);
        oli.insert(0, [olp]);
        ol.insert(0, [oli]);

        const tl = new Y.XmlElement('taskList');
        const tli = new Y.XmlElement('taskItem');
        tli.setAttribute('checked', true as unknown as string);
        const tlp = new Y.XmlElement('paragraph');
        tlp.insert(0, [buildInlineText('Verified task')]);
        tli.insert(0, [tlp]);
        tl.insert(0, [tli]);

        const pb = new Y.XmlElement('pageBreak');

        const pbbPara = new Y.XmlElement('paragraph');
        pbbPara.setAttribute('pageBreakBefore', true as unknown as string);
        pbbPara.insert(0, [buildInlineText('Forced Top Paragraph')]);

        const table = new Y.XmlElement('table');
        const row1 = new Y.XmlElement('tableRow');
        const th1 = new Y.XmlElement('tableHeader');
        th1.setAttribute('colspan', 2 as unknown as string);
        const thp = new Y.XmlElement('paragraph');
        thp.insert(0, [buildInlineText('Merged Header')]);
        th1.insert(0, [thp]);
        row1.insert(0, [th1]);

        const row2 = new Y.XmlElement('tableRow');
        const td1 = new Y.XmlElement('tableCell');
        const tdp1 = new Y.XmlElement('paragraph');
        tdp1.insert(0, [buildInlineText('Cell A')]);
        td1.insert(0, [tdp1]);
        const td2 = new Y.XmlElement('tableCell');
        const tdp2 = new Y.XmlElement('paragraph');
        tdp2.insert(0, [buildInlineText('Cell B')]);
        td2.insert(0, [tdp2]);
        row2.insert(0, [td1, td2]);
        table.insert(0, [row1, row2]);

        const img = new Y.XmlElement('image');
        img.setAttribute('src', `/api/workspaces/${wsId}/documents/${docId}/assets/${assetId}`);
        img.setAttribute('alt', 'Valid Diagram');

        const foreignImg = new Y.XmlElement('image');
        foreignImg.setAttribute(
          'src',
          `/api/workspaces/${foreignWsId}/documents/${docId}/assets/${foreignAssetId}`,
        );
        foreignImg.setAttribute('alt', 'Blocked Cross-Workspace');

        const sb = new Y.XmlElement('sectionBreak');

        const afterSb = new Y.XmlElement('paragraph');
        afterSb.insert(0, [buildInlineText('Second section same layout')]);

        frag1.insert(0, [h1, p, ul, ol, tl, pb, pbbPara, table, img, foreignImg, sb, afterSb]);
      }, HYDRATION_ORIGIN);

      // Add a second logical page with A4 Landscape
      const page2Id = createPage(ydoc, 'Page 2', HYDRATION_ORIGIN, {
        layout: {
          paperSize: 'A4',
          orientation: 'landscape',
          margins: { top: 20, right: 20, bottom: 20, left: 20 },
        },
      });
      const frag2 = getPageFragment(ydoc, page2Id);
      ydoc.transact(() => {
        const p2 = new Y.XmlElement('paragraph');
        p2.insert(0, [buildInlineText('Landscape A4 Annex')]);
        frag2.insert(0, [p2]);
      }, HYDRATION_ORIGIN);

      const docxBuffer = await exportYDocToDocxBuffer(ydoc, 'Fallback Title', {
        workspaceId: wsId,
        documentId: docId,
        storage,
      });

      // Inspect generated OOXML directly
      const zip = await JSZip.loadAsync(docxBuffer);
      const docXml = await zip.file('word/document.xml')!.async('string');

      // No synthetic title or Page 1 / Page 2 headings injected
      expect(docXml).not.toContain('Synthetic Title Should Not Appear');
      expect(docXml).not.toContain('Fallback Title');
      expect(docXml).not.toContain('>Page 1<');
      expect(docXml).not.toContain('>Page 2<');

      // Only 1 embedded media image (the valid workspace/document one, NOT the cross-workspace one)
      const mediaEntries = Object.keys(zip.files).filter((k) => k.startsWith('word/media/'));
      expect(mediaEntries).toHaveLength(1);
      expect(docXml).toContain('Blocked Cross-Workspace');

      // Verify XML nodes: tbl, gridSpan, tblHeader, br type="page", pageBreakBefore, sectPr
      const parsedXml = new DOMParser().parseFromString(docXml, 'application/xml');
      const sectPrs = parsedXml.getElementsByTagName('w:sectPr');
      expect(sectPrs.length).toBe(3); // Section 1 (before sectionBreak), Section 2 (after sectionBreak), Section 3 (A4 Landscape)

      const pgSzs = parsedXml.getElementsByTagName('w:pgSz');
      expect(pgSzs.item(0)?.getAttribute('w:w')).toBe(String(mmToTwips(215.9)));
      expect(pgSzs.item(0)?.getAttribute('w:h')).toBe(String(mmToTwips(279.4)));
      expect(pgSzs.item(2)?.getAttribute('w:orient')).toBe('landscape');
      expect(pgSzs.item(2)?.getAttribute('w:w')).toBe(String(mmToTwips(297)));
      expect(pgSzs.item(2)?.getAttribute('w:h')).toBe(String(mmToTwips(210)));

      expect(parsedXml.getElementsByTagName('w:tbl').length).toBe(1);
      expect(parsedXml.getElementsByTagName('w:tblHeader').length).toBe(1);
      expect(parsedXml.getElementsByTagName('w:gridSpan').item(0)?.getAttribute('w:val')).toBe('2');
      expect(parsedXml.getElementsByTagName('w:pageBreakBefore').length).toBeGreaterThanOrEqual(1);
      expect(docXml).toContain('w:type="page"');

      // Markdown & TXT exports handle table, image, pageBreak, sectionBreak, taskList
      const md = exportYDocToMarkdown(ydoc, 'Fallback');
      expect(md).toContain('| Merged Header |');
      expect(md).toContain('![Valid Diagram]');
      expect(md).toContain('---');
      expect(md).toContain('- [x] Verified task');

      const txt = exportYDocToPlainText(ydoc, 'Fallback');
      expect(txt).toContain('Merged Header');
      expect(txt).toContain('[Image: Valid Diagram]');
      expect(txt).toContain('[x] Verified task');
      expect(txt).toContain('---');

      // Re-import exported DOCX and verify round-trip fidelity
      const reimportWsId = crypto.randomUUID();
      const reimportDocId = crypto.randomUUID();
      const { ydoc: reimported } = await importFileBufferToYDoc({
        format: 'docx',
        buffer: docxBuffer,
        title: 'Reimported',
        assetContext: { workspaceId: reimportWsId, documentId: reimportDocId, storage },
      });

      const rePages = listPagesSnapshot(reimported).filter((p) => p.status === 'active');
      // Section 1 & Section 2 share Letter Portrait (sectionBreak node between them); Section 3 is A4 Landscape (new logical page)
      expect(rePages).toHaveLength(2);

      const layout1 = getPageLayoutFromCrdt(reimported, rePages[0]!.id);
      const layout2 = getPageLayoutFromCrdt(reimported, rePages[1]!.id);
      expect(layout1.paperSize).toBe('LETTER');
      expect(layout1.orientation).toBe('portrait');
      expect(layout1.margins.top).toBeCloseTo(12.7, 1);

      expect(layout2.paperSize).toBe('A4');
      expect(layout2.orientation).toBe('landscape');
      expect(layout2.margins.top).toBeCloseTo(20, 1);

      const reNodes1 = getPageFragment(reimported, rePages[0]!.id)
        .toArray()
        .filter((n): n is Y.XmlElement => n instanceof Y.XmlElement);
      const names1 = reNodes1.map((n) => n.nodeName);
      expect(names1).toContain('heading');
      expect(names1).toContain('paragraph');
      expect(names1).toContain('bulletList');
      expect(names1).toContain('orderedList');
      expect(names1).toContain('pageBreak');
      expect(names1).toContain('table');
      expect(names1).toContain('image');
      expect(names1).toContain('sectionBreak');

      const reTable = reNodes1.find((n) => n.nodeName === 'table')!;
      const reRow1 = reTable.toArray()[0] as Y.XmlElement;
      const reTh1 = reRow1.toArray()[0] as Y.XmlElement;
      expect(reTh1.nodeName).toBe('tableHeader');
      expect(Number(reTh1.getAttribute('colspan'))).toBe(2);

      ydoc.destroy();
      reimported.destroy();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('benchmarks DOCX export and re-import across 1-page, 5-page, 10-page, and 30-page stress-test documents', async () => {
    const pageCounts = [1, 5, 10, 30];
    const results: Array<{ pages: number; exportMs: number; importMs: number; bytes: number }> = [];

    for (const count of pageCounts) {
      const ydoc = new Y.Doc();
      setDocumentTitleInCrdt(ydoc, `Benchmark ${count}p`, HYDRATION_ORIGIN);
      setDocumentPageLayoutInCrdt(
        ydoc,
        {
          paperSize: 'A4',
          orientation: 'portrait',
          margins: { top: 25.4, right: 25.4, bottom: 25.4, left: 25.4 },
        },
        HYDRATION_ORIGIN,
      );

      const pageId = createPage(ydoc, 'Page 1', HYDRATION_ORIGIN);
      const frag = getPageFragment(ydoc, pageId);
      ydoc.transact(() => {
        const nodes: Y.XmlElement[] = [];
        for (let p = 0; p < count; p += 1) {
          const h = new Y.XmlElement('heading');
          h.setAttribute('level', 2 as unknown as string);
          h.insert(0, [buildInlineText(`Section ${p + 1}`)]);
          nodes.push(h);

          for (let j = 0; j < 6; j += 1) {
            const para = new Y.XmlElement('paragraph');
            para.insert(0, [
              buildInlineText(
                `Page ${p + 1} paragraph ${j + 1}: SYNAPSE V1 deterministic pagination and OOXML round-trip benchmark payload. `.repeat(
                  3,
                ),
              ),
            ]);
            nodes.push(para);
          }
          if (p < count - 1) {
            nodes.push(new Y.XmlElement('pageBreak'));
          }
        }
        frag.insert(0, nodes);
      }, HYDRATION_ORIGIN);

      const t0 = performance.now();
      const buf = await exportYDocToDocxBuffer(ydoc, `Benchmark ${count}p`);
      const exportMs = Math.round((performance.now() - t0) * 100) / 100;

      const t1 = performance.now();
      const { ydoc: reimported } = await importFileBufferToYDoc({
        format: 'docx',
        buffer: buf,
        title: `Benchmark ${count}p`,
      });
      const importMs = Math.round((performance.now() - t1) * 100) / 100;

      expect(buf.byteLength).toBeGreaterThan(1000);
      expect(getDocumentPageLayoutFromCrdt(reimported).paperSize).toBe('A4');

      results.push({ pages: count, exportMs, importMs, bytes: buf.byteLength });
      ydoc.destroy();
      reimported.destroy();
    }

    console.info('[Stage4 Benchmark]', JSON.stringify(results));
    for (const r of results) {
      expect(r.exportMs).toBeLessThan(5000);
      expect(r.importMs).toBeLessThan(5000);
    }
  });
});

describe.skipIf(!hasDatabase)('Stage 4: DOCX Export & Round-Trip HTTP API (PostgreSQL)', () => {
  let server: http.Server;
  let baseUrl = '';
  const createdUserIds: string[] = [];
  const createdWorkspaceIds: string[] = [];

  beforeAll(async () => {
    const unified = await createUnifiedServer();
    server = unified.httpServer;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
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

  it('completes import -> export DOCX -> re-import HTTP round-trip preserving assets and layout without ?mode=exact', async () => {
    const email = `stage4-api-${crypto.randomUUID()}@synapse.test`;
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        displayName: 'Stage 4 Tester',
        password: 'TestPassword123!',
      }),
    });
    expect(regRes.status).toBe(201);
    const cookie = extractCookie(regRes.headers.get('set-cookie'));
    const regBody = (await regRes.json()) as AuthSessionResponse;
    createdUserIds.push(regBody.user.id);

    const wsRes = await fetch(`${baseUrl}/api/workspaces`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'X-CSRF-Token': regBody.csrfToken,
      },
      body: JSON.stringify({ name: 'Stage 4 Roundtrip WS', description: 'Roundtrip' }),
    });
    expect(wsRes.status).toBe(201);
    const workspaceId = ((await wsRes.json()) as { workspace: WorkspaceSummary }).workspace.id;
    createdWorkspaceIds.push(workspaceId);

    // Build initial DOCX with Letter Landscape, table, and image
    const seedDoc = new Y.Doc();
    setDocumentPageLayoutInCrdt(
      seedDoc,
      {
        paperSize: 'LETTER',
        orientation: 'landscape',
        margins: { top: 15, right: 15, bottom: 15, left: 15 },
      },
      HYDRATION_ORIGIN,
    );
    const pId = createPage(seedDoc, 'Page 1', HYDRATION_ORIGIN);
    seedDoc.transact(() => {
      const frag = getPageFragment(seedDoc, pId);
      const h = new Y.XmlElement('heading');
      h.setAttribute('level', 1 as unknown as string);
      h.insert(0, [buildInlineText('API Roundtrip Heading')]);

      const img = new Y.XmlElement('image');
      img.setAttribute('src', `data:image/png;base64,${TINY_PNG_BUFFER.toString('base64')}`);
      img.setAttribute('alt', 'Roundtrip Pixel');
      frag.insert(0, [h, img]);
    }, HYDRATION_ORIGIN);
    const initialDocx = await exportYDocToDocxBuffer(seedDoc, 'Seed');
    seedDoc.destroy();

    const importForm = new FormData();
    importForm.append(
      'file',
      new Blob([new Uint8Array(initialDocx)], {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
      'roundtrip-seed.docx',
    );

    const impRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/files/import-document`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-CSRF-Token': regBody.csrfToken },
      body: importForm,
    });
    expect(impRes.status).toBe(201);
    const doc1 = ((await impRes.json()) as { document: DocumentSummary }).document;

    // Export back as DOCX
    const expRes = await fetch(
      `${baseUrl}/api/workspaces/${workspaceId}/documents/${doc1.id}/export?format=docx`,
      { headers: { Cookie: cookie } },
    );
    expect(expRes.status).toBe(200);
    const exportedBuf = Buffer.from(await expRes.arrayBuffer());

    // Re-import exported DOCX
    const reimportForm = new FormData();
    reimportForm.append(
      'file',
      new Blob([new Uint8Array(exportedBuf)], {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
      'roundtrip-reimport.docx',
    );
    const reimpRes = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/files/import-document`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-CSRF-Token': regBody.csrfToken },
      body: reimportForm,
    });
    expect(reimpRes.status).toBe(201);
    const doc2 = ((await reimpRes.json()) as { document: DocumentSummary }).document;

    const mdRes = await fetch(
      `${baseUrl}/api/workspaces/${workspaceId}/documents/${doc2.id}/export?format=md`,
      { headers: { Cookie: cookie } },
    );
    expect(mdRes.status).toBe(200);
    const mdText = await mdRes.text();
    expect(mdText).toContain('# API Roundtrip Heading');
    expect(mdText).toContain('![Roundtrip Pixel](/api/workspaces/');
  });
});
