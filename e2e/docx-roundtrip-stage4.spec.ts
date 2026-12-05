import fs from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import JSZip from 'jszip';

// 1x1 valid PNG (red pixel)
const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function buildStage4DocxFixture(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/contenttypes">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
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
  zip.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/chart.png"/>
</Relationships>`,
  );
  zip.file(
    'word/styles.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
</w:styles>`,
  );
  zip.file(
    'word/numbering.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="10"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`,
  );

  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Stage 4 Roundtrip Charter</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="10"/></w:numPr></w:pPr>
      <w:r><w:t>Roundtrip Bullet</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:br w:type="page"/></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Merged Table Header</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Alpha</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Beta</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p>
      <w:pPr>
        <w:sectPr>
          <w:pgSz w:w="12240" w:h="15840"/>
          <w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/>
        </w:sectPr>
      </w:pPr>
      <w:r>
        <w:drawing>
          <wp:inline>
            <wp:docPr id="1" name="Chart" descr="Stage 4 PNG"/>
            <a:graphic><a:graphicData><a:blip r:embed="rIdImg1"/></a:graphicData></a:graphic>
          </wp:inline>
        </w:drawing>
      </w:r>
    </w:p>
    <w:p>
      <w:r><w:t>Landscape A4 Annex</w:t></w:r>
    </w:p>
    <w:sectPr>
      <w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
    </w:sectPr>
  </w:body>
</w:document>`,
  );

  zip.file('word/media/chart.png', TINY_PNG_BUFFER);
  return zip.generateAsync({ type: 'nodebuffer' });
}

test.describe('Stage 4 — Standard Editable DOCX Export, Round-Trip & Offline Image Consistency', () => {
  test('supports import -> edit -> export DOCX -> re-import round-trip and offline image + edit availability', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const email = `s4-owner-${unique}@synapse.test`;
    const workspaceName = `Stage4 WS ${unique}`;

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    // 1. Register & create workspace
    await page.goto('/');
    await page.getByRole('tab', { name: 'Create account' }).click();
    await page.getByLabel('Display name').fill('Stage4 Tester');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password').fill('CorrectHorse99!');
    await page.getByRole('button', { name: 'Create account' }).click();

    await page.getByRole('button', { name: 'Create workspace' }).click();
    const wsDialog = page.getByRole('dialog');
    await wsDialog.getByLabel('Workspace name').fill(workspaceName);
    await wsDialog.getByRole('button', { name: 'Create workspace' }).click();
    await expect(page.getByRole('heading', { name: workspaceName })).toBeVisible();

    // 2. Import multi-section DOCX
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    const seedDocx = await buildStage4DocxFixture();
    await page.getByTestId('file-import-input').setInputFiles({
      name: 'stage4-seed.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: seedDocx,
    });

    const editorSurface = page.getByLabel('Document page editor');
    await expect(editorSurface).toBeVisible({ timeout: 15_000 });
    await expect(editorSurface).toContainText('Stage 4 Roundtrip Charter');

    // Wait for image on Page 1 to load and cache offline
    const img1 = editorSurface.locator('img.synapse-image');
    await expect(img1).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(async () => img1.evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);

    // 3. Switch to logical Page 2, edit the document & wait for Synchronized
    await page.getByRole('button', { name: 'Page 2', exact: true }).click();
    await expect(editorSurface).toContainText('Landscape A4 Annex');
    await editorSurface.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Edited in SYNAPSE before DOCX export.');
    await expect(page.getByRole('status')).toContainText('Synchronized', { timeout: 10_000 });

    // 4. Export DOCX via UI menu
    await page.getByTestId('toggle-doc-export-btn').click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('menuitem', { name: 'Word (.docx)' }).click(),
    ]);
    expect(download.suggestedFilename()).toContain('.docx');
    const downloadPath = await download.path();
    expect(downloadPath).not.toBeNull();
    const exportedDocxBuffer = await fs.readFile(downloadPath!);

    // 5. Re-import exported DOCX via Files -> Import Document
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await page.getByTestId('file-import-input').setInputFiles({
      name: 'stage4-reimported.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: exportedDocxBuffer,
    });

    await expect(editorSurface).toBeVisible({ timeout: 15_000 });

    // Verify no synthetic title or Page 1 heading injected, and content + geometry round-tripped on Page 1
    await expect(editorSurface).toContainText('Stage 4 Roundtrip Charter');
    await expect(editorSurface).toContainText('Roundtrip Bullet');
    await expect(editorSurface.locator('table.synapse-table')).toContainText('Merged Table Header');
    const sheet1 = page.getByTestId('page-sheet-1');
    const box1 = await sheet1.boundingBox();
    expect(box1!.width).toBeCloseTo(816, 0);

    // Wait for re-imported image on Page 1 to load & cache offline
    const reImg = editorSurface.locator('img.synapse-image');
    await expect(reImg).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(async () => reImg.evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);

    // Verify logical Page 2 (A4 Landscape ~1122.5px wide) + edited text
    await page.getByRole('button', { name: 'Page 2', exact: true }).click();
    await expect(editorSurface).toContainText('Landscape A4 Annex');
    await expect(editorSurface).toContainText('Edited in SYNAPSE before DOCX export.');
    const box2 = await page.getByTestId('page-sheet-1').boundingBox();
    expect(box2!.width).toBeCloseTo(1122.5, 0);

    // 6. Visit Documents online so the document list is cached in IndexedDB, then reopen, edit offline, and verify offline image + edit availability
    await expect(page.getByRole('status')).toContainText('Synchronized', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Documents' }).first().click();
    await expect(page.getByText('stage4-reimported')).toBeVisible({ timeout: 10_000 });
    await page.getByText('stage4-reimported').click();
    await expect(editorSurface).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('status')).toContainText('Synchronized', { timeout: 10_000 });

    await context.setOffline(true);

    await page.getByRole('button', { name: 'Page 2', exact: true }).click();
    await editorSurface.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Offline edit on reimported doc.');
    await expect(page.getByRole('status')).toContainText('Offline (unsynced local changes)', {
      timeout: 5_000,
    });

    // Navigate to Documents and reopen while offline -> verify edit & image still load
    await page.getByRole('button', { name: 'Documents' }).first().click();
    await expect(page.getByText(/Offline mode — showing locally cached documents/i)).toBeVisible();
    await page.getByText('stage4-reimported').click();

    await expect(editorSurface).toBeVisible({ timeout: 10_000 });
    const offlineImg = editorSurface.locator('img.synapse-image');
    await expect(offlineImg).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(async () =>
        offlineImg.evaluate(
          (el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0,
        ),
      )
      .toBe(true);

    await page.getByRole('button', { name: 'Page 2', exact: true }).click();
    await expect(editorSurface).toContainText('Offline edit on reimported doc.', {
      timeout: 10_000,
    });

    // Reconnect and verify sync
    await context.setOffline(false);
    await expect(page.getByRole('status')).toContainText('Synchronized', { timeout: 15_000 });

    await context.close();
  });
});
