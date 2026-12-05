import { expect, test } from '@playwright/test';
import JSZip from 'jszip';

// 1x1 valid PNG (red pixel)
const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function buildStage3DocxFixture(): Promise<Buffer> {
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

  const longFlowText =
    'SYNAPSE Stage 3 OOXML importer preserves flowing prose across visual sheets without hardcoding breaks. '.repeat(
      24,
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
      <w:r><w:t>Stage 3 OOXML Report</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>${longFlowText}</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>${longFlowText}</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:br w:type="page"/></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pageBreakBefore/></w:pPr>
      <w:r><w:t>Section After Breaks</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc><w:p><w:r><w:t>Metric</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Result</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Fidelity</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>OOXML Verified</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:p>
      <w:pPr>
        <w:sectPr>
          <w:pgSz w:w="12240" w:h="15840"/>
          <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
        </w:sectPr>
      </w:pPr>
      <w:r>
        <w:drawing>
          <wp:inline>
            <wp:docPr id="1" name="Chart" descr="Embedded Stage 3 PNG"/>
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
      <w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/>
    </w:sectPr>
  </w:body>
</w:document>`,
  );

  zip.file('word/media/chart.png', TINY_PNG_BUFFER);
  return zip.generateAsync({ type: 'nodebuffer' });
}

test.describe('Stage 3 — OOXML DOCX Import & Asset Handling', () => {
  test('imports multi-section DOCX with flowing pagination, breaks, editable table, authenticated PNG asset, and Letter/A4 geometry', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const email = `s3-owner-${unique}@synapse.test`;
    const workspaceName = `Stage3 WS ${unique}`;

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    await page.goto('/');
    await page.getByRole('tab', { name: 'Create account' }).click();
    await page.getByLabel('Display name').fill('Stage3 Tester');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password').fill('CorrectHorse99!');
    await page.getByRole('button', { name: 'Create account' }).click();

    await page.getByRole('button', { name: 'Create workspace' }).click();
    const wsDialog = page.getByRole('dialog');
    await wsDialog.getByLabel('Workspace name').fill(workspaceName);
    await wsDialog.getByRole('button', { name: 'Create workspace' }).click();
    await expect(page.getByRole('heading', { name: workspaceName })).toBeVisible();

    await page.getByRole('button', { name: 'Files', exact: true }).click();
    const docxBuffer = await buildStage3DocxFixture();
    await page.getByTestId('file-import-input').setInputFiles({
      name: 'stage3-ooxml.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: docxBuffer,
    });

    const editorSurface = page.getByLabel('Document page editor');
    await expect(editorSurface).toBeVisible({ timeout: 15_000 });

    // Page 1 is Letter Portrait (816 x 1056 px) and paginates across multiple visual sheets
    const sheet1 = page.getByTestId('page-sheet-1');
    await expect(sheet1).toBeVisible();
    const letterBox = await sheet1.boundingBox();
    expect(letterBox).not.toBeNull();
    expect(letterBox!.width).toBeCloseTo(816, 0);
    expect(letterBox!.height).toBeCloseTo(1056, 0);

    await expect(page.getByTestId('page-sheet-2')).toBeVisible({ timeout: 10_000 });
    await expect(editorSurface).toContainText('Stage 3 OOXML Report');
    await expect(editorSurface).toContainText('Section After Breaks');

    // Editable table preserved
    const table = editorSurface.locator('table.synapse-table');
    await expect(table).toBeVisible();
    await expect(table).toContainText('OOXML Verified');

    // Embedded PNG asset loads cleanly and is served via cached blob: URL
    const img = editorSurface.locator('img.synapse-image');
    await expect(img).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(async () =>
        img.evaluate((el) => {
          const imageEl = el as HTMLImageElement;
          return imageEl.complete && imageEl.naturalWidth > 0 && imageEl.src.startsWith('blob:');
        }),
      )
      .toBe(true);

    // Switch to logical Page 2 (A4 Landscape section: ~1122.5 x 793.7 px)
    await page.getByRole('button', { name: 'Page 2', exact: true }).click();
    await expect(editorSurface).toContainText('Landscape A4 Annex');
    const a4LandscapeBox = await page.getByTestId('page-sheet-1').boundingBox();
    expect(a4LandscapeBox).not.toBeNull();
    expect(a4LandscapeBox!.width).toBeCloseTo(1122.5, 0);
    expect(a4LandscapeBox!.height).toBeCloseTo(793.7, 0);

    // Visit Documents online so the document list is cached in IndexedDB, then go offline and reopen
    await page.getByRole('button', { name: 'Documents' }).first().click();
    await expect(page.getByText('stage3-ooxml')).toBeVisible({ timeout: 10_000 });

    await context.setOffline(true);
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await page.getByRole('button', { name: 'Documents' }).first().click();
    await expect(page.getByText('stage3-ooxml')).toBeVisible({ timeout: 10_000 });
    await page.getByText('stage3-ooxml').click();

    await expect(editorSurface).toBeVisible({ timeout: 10_000 });
    const offlineImg = editorSurface.locator('img.synapse-image');
    await expect(offlineImg).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(async () =>
        offlineImg.evaluate((el) => {
          const imageEl = el as HTMLImageElement;
          return imageEl.complete && imageEl.naturalWidth > 0 && imageEl.src.startsWith('blob:');
        }),
      )
      .toBe(true);

    await context.close();
  });
});
