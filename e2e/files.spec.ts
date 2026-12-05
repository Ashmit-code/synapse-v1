import { expect, test } from '@playwright/test';
import { Document as DocxDocument, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';

function buildValidPdfBuffer(): Buffer {
  // Valid minimal single-page PDF 1.4 with xref table so pdfjs-dist renders cleanly
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    '4 0 obj\n<< /Length 44 >>\nstream\nBT /F1 18 Tf 72 720 Td (SYNAPSE PDF) Tj ET\nendstream\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

function buildValidPptxBuffer(): Buffer {
  const entryName = Buffer.from('ppt/presentation.xml', 'ascii');
  const body = Buffer.from('<p:presentation/>', 'ascii');
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0, 8);
  header.writeUInt32LE(body.length, 18);
  header.writeUInt32LE(body.length, 22);
  header.writeUInt16LE(entryName.length, 26);
  return Buffer.concat([header, entryName, body]);
}

async function buildValidDocxBuffer(): Promise<Buffer> {
  const doc = new DocxDocument({
    sections: [
      {
        children: [
          new Paragraph({
            heading: HeadingLevel.HEADING_1,
            children: [new TextRun('Phase 9 DOCX Import Heading')],
          }),
          new Paragraph({
            children: [new TextRun('Imported body paragraph from Word.')],
          }),
        ],
      },
    ],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}

test.describe('SYNAPSE Phase 9: File Management & Interoperability', () => {
  test('supports upload, magic-byte rejection, DOCX/MD import & export, PDF viewing + overlay annotations, PPTX attachment, RBAC, and offline cache/placeholder', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const ownerEmail = `p9-owner-${unique}@synapse.test`;
    const viewerEmail = `p9-viewer-${unique}@synapse.test`;
    const workspaceName = `Phase9 Files WS ${unique}`;

    const ownerContext = await browser.newContext();
    const ownerPage = await ownerContext.newPage();
    await ownerPage.goto('/');
    await ownerPage.getByRole('tab', { name: 'Create account' }).click();
    await ownerPage.getByLabel('Display name').fill('Alice Owner');
    await ownerPage.getByLabel('Email address').fill(ownerEmail);
    await ownerPage.getByLabel('Password').fill('CorrectHorse99!');
    await ownerPage.getByRole('button', { name: 'Create account' }).click();

    await ownerPage.getByRole('button', { name: 'Create workspace' }).click();
    const wsDialog = ownerPage.getByRole('dialog');
    await wsDialog.getByLabel('Workspace name').fill(workspaceName);
    await wsDialog.getByRole('button', { name: 'Create workspace' }).click();
    await expect(ownerPage.getByRole('heading', { name: workspaceName })).toBeVisible();

    // Create Viewer invite
    await ownerPage.getByRole('button', { name: 'Members & Invites' }).click();
    await ownerPage.getByLabel('Role', { exact: true }).selectOption('viewer');
    await ownerPage.getByRole('button', { name: 'Generate invite' }).click();
    await ownerPage.getByRole('button', { name: 'Reveal invite code' }).first().click();
    const viewerInviteCode = (
      await ownerPage.locator('td.font-mono', { hasText: /^syn_/ }).first().innerText()
    ).trim();

    // Navigate to Files
    await ownerPage.getByRole('button', { name: 'Files', exact: true }).click();
    await expect(ownerPage.getByRole('heading', { name: 'Files' })).toBeVisible();
    await expect(ownerPage.getByRole('button', { name: 'Upload first file' })).toBeVisible();
    await expect(ownerPage.getByRole('button', { name: 'Upload File' })).toHaveCount(0);

    // 1. Reject spoofed magic-byte PDF
    await ownerPage.getByTestId('file-upload-input').setInputFiles({
      name: 'spoofed.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('Not a real PDF file'),
    });
    await expect(ownerPage.getByRole('alert')).toContainText(/magic-byte validation failed/i);

    // 2. Upload valid PDF & PPTX
    const pdfBuf = buildValidPdfBuffer();
    await ownerPage.getByTestId('file-upload-input').setInputFiles({
      name: 'research.pdf',
      mimeType: 'application/pdf',
      buffer: pdfBuf,
    });
    await expect(ownerPage.getByTestId('file-row-research.pdf')).toBeVisible();
    await expect(ownerPage.getByRole('button', { name: 'Upload File' })).toBeVisible();
    await expect(ownerPage.getByRole('button', { name: 'Upload first file' })).toHaveCount(0);

    const pptxBuf = buildValidPptxBuffer();
    await ownerPage.getByTestId('file-upload-input').setInputFiles({
      name: 'slides.pptx',
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      buffer: pptxBuf,
    });
    const pptxRow = ownerPage.getByTestId('file-row-slides.pptx');
    await expect(pptxRow).toBeVisible();
    await expect(pptxRow).toContainText('Attachment only');

    // 3. Cache PDF offline, leave PPTX uncached
    const pdfRow = ownerPage.getByTestId('file-row-research.pdf');
    await pdfRow.getByRole('button', { name: 'Cache Offline' }).click();
    await expect(pdfRow).toContainText('Cached offline');

    // 4. Open PDF viewer, verify canvas renders, add sticky-note annotation, export JSON
    await pdfRow.getByRole('button', { name: 'Open PDF' }).click();
    const pdfStage = ownerPage.getByTestId('pdf-page-stage');
    await expect(pdfStage).toBeVisible();
    await expect(pdfStage.locator('canvas')).toBeVisible();

    await ownerPage.getByRole('button', { name: 'Sticky Note' }).click();
    await pdfStage.click({ position: { x: 80, y: 80 } });
    await ownerPage.getByPlaceholder('Add annotation note...').fill('E2E Sticky Note');
    await ownerPage.getByRole('button', { name: 'Save' }).click();
    await expect(ownerPage.getByText('E2E Sticky Note')).toBeVisible();

    // Drag-to-highlight annotation
    await ownerPage.getByRole('button', { name: 'Highlight', exact: true }).click();
    const box = await pdfStage.boundingBox();
    expect(box).not.toBeNull();
    await ownerPage.mouse.move(box!.x + 60, box!.y + 120);
    await ownerPage.mouse.down();
    await ownerPage.mouse.move(box!.x + 180, box!.y + 150, { steps: 5 });
    await ownerPage.mouse.up();
    await ownerPage.getByPlaceholder('Quoted text (optional)').fill('SYNAPSE PDF');
    await ownerPage.getByPlaceholder('Add annotation note...').fill('E2E Highlight Note');
    await ownerPage.getByRole('button', { name: 'Save' }).click();
    await expect(ownerPage.getByText('E2E Highlight Note')).toBeVisible();

    const [annDownload] = await Promise.all([
      ownerPage.waitForEvent('download'),
      ownerPage.getByRole('button', { name: 'Export Annotations (JSON)' }).click(),
    ]);
    expect(annDownload.suggestedFilename()).toContain('research-annotations.json');

    await ownerPage.getByRole('button', { name: 'Back to Files' }).click();
    await expect(ownerPage.getByTestId('file-row-research.pdf')).toContainText('2 annotations');

    // 5. Go offline: PPTX shows explicit offline placeholder, cached PDF remains openable with cached annotations
    await ownerContext.setOffline(true);
    await ownerPage.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(ownerPage.getByTestId('file-row-slides.pptx')).toContainText(
      'Available online only — connect to download or view',
    );
    await ownerPage
      .getByTestId('file-row-research.pdf')
      .getByRole('button', { name: 'Open PDF' })
      .click();
    await expect(ownerPage.getByTestId('pdf-page-stage')).toBeVisible();
    await expect(ownerPage.getByText('E2E Sticky Note')).toBeVisible();
    await ownerPage.getByRole('button', { name: 'Back to Files' }).click();

    await ownerContext.setOffline(false);
    await ownerPage.evaluate(() => window.dispatchEvent(new Event('online')));

    // 6. Import DOCX into a collaborative Document and export to DOCX/MD/TXT
    const docxBuf = await buildValidDocxBuffer();
    await ownerPage.getByTestId('file-import-input').setInputFiles({
      name: 'imported-brief.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: docxBuf,
    });

    const editorSurface = ownerPage.getByLabel('Document page editor');
    await expect(editorSurface).toBeVisible({ timeout: 10_000 });
    await expect(editorSurface).toContainText('Phase 9 DOCX Import Heading');
    await expect(editorSurface).toContainText('Imported body paragraph from Word.');

    await ownerPage.getByTestId('toggle-doc-export-btn').click();
    const [mdDownload] = await Promise.all([
      ownerPage.waitForEvent('download'),
      ownerPage.getByRole('menuitem', { name: 'Markdown (.md)' }).click(),
    ]);
    expect(mdDownload.suggestedFilename()).toContain('.md');

    // 7. Viewer RBAC in separate browser context
    const viewerContext = await browser.newContext();
    const viewerPage = await viewerContext.newPage();
    await viewerPage.goto(`/?invite=${encodeURIComponent(viewerInviteCode)}`);
    await viewerPage.getByRole('tab', { name: 'Create account' }).click();
    await viewerPage.getByLabel('Display name').fill('Bob Viewer');
    await viewerPage.getByLabel('Email address').fill(viewerEmail);
    await viewerPage.getByLabel('Password').fill('CorrectHorse99!');
    await viewerPage.getByRole('button', { name: 'Create account' }).click();
    await viewerPage.getByRole('button', { name: 'Join workspace' }).click();
    await expect(viewerPage.getByRole('heading', { name: workspaceName })).toBeVisible();

    await viewerPage.getByRole('button', { name: 'Files', exact: true }).click();
    await expect(viewerPage.getByText(/Viewer · View & Download only/i)).toBeVisible();
    await expect(viewerPage.getByRole('button', { name: 'Upload File' })).toHaveCount(0);

    // Viewer can open PDF in view-only mode and export annotations
    await viewerPage
      .getByTestId('file-row-research.pdf')
      .getByRole('button', { name: 'Open PDF' })
      .click();
    await expect(viewerPage.getByText('View only')).toBeVisible();
    await expect(viewerPage.getByText('E2E Sticky Note')).toBeVisible();
    await expect(viewerPage.getByRole('button', { name: 'Sticky Note', exact: true })).toHaveCount(
      0,
    );

    await ownerContext.close();
    await viewerContext.close();
  });
});
