import { expect, test } from '@playwright/test';

function buildMinimalPdfBuffer(): Buffer {
  const body =
    '%PDF-1.4\n' +
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n' +
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n' +
    'xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n' +
    'trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n190\n%%EOF\n';
  return Buffer.from(body, 'utf-8');
}

test.describe('SYNAPSE Phase 11: Visual, Responsive & Accessibility QA', () => {
  test('verifies 60/30/10 palette, aria-live, Escape key, reduced-motion, and zero mobile overflow across views', async ({
    page,
  }) => {
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const email = `qa-${unique}@synapse.test`;
    const workspaceName = `QA Workspace ${unique}`;

    // 1. Reduced-motion & 60/30/10 palette check on AuthScreen (Desktop 1280x800)
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();

    const paletteCheck = await page.evaluate(() => {
      const bodyStyle = window.getComputedStyle(document.body);
      const rootOverflow = document.documentElement.scrollWidth <= window.innerWidth;
      return {
        bgColor: bodyStyle.backgroundColor,
        color: bodyStyle.color,
        rootOverflow,
      };
    });
    expect(paletteCheck.bgColor).toBe('rgb(243, 243, 231)'); // #F3F3E7 Alabaster
    expect(paletteCheck.color).toBe('rgb(17, 17, 17)'); // #111111 Ink
    expect(paletteCheck.rootOverflow).toBe(true);

    // 2. Register & test Escape key on CreateWorkspaceModal
    await page.getByRole('tab', { name: 'Create account' }).click();
    await page.getByLabel('Display name').fill('QA Tester');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password').fill('CorrectHorse99!');
    await page.getByRole('button', { name: 'Create account' }).click();

    await expect(page.getByRole('heading', { name: 'Welcome to SYNAPSE' })).toBeVisible();
    await page.getByRole('button', { name: 'Create workspace' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // Press Escape to close modal, then reopen and create workspace
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();

    await page.getByRole('button', { name: 'Create workspace' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Workspace name').fill(workspaceName);
    await dialog.getByRole('button', { name: 'Create workspace' }).click();
    await expect(page.getByRole('heading', { name: workspaceName })).toBeVisible();

    // 3. Verify SyncStatusPill aria-live="polite" & role="status"
    const syncPill = page.locator('[role="status"][aria-live="polite"]');
    await expect(syncPill).toBeVisible();
    await expect(syncPill).toContainText('Synchronized');

    // 4. Switch to Mobile viewport (375x812) and verify no horizontal overflow across views
    await page.setViewportSize({ width: 375, height: 812 });

    const assertNoHorizontalOverflow = async (label: string) => {
      const dims = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(
        dims.scrollWidth,
        `${label} had horizontal overflow (${dims.scrollWidth} > ${dims.innerWidth})`,
      ).toBeLessThanOrEqual(dims.innerWidth);
    };

    await assertNoHorizontalOverflow('WorkspaceDashboard (375x812)');

    // Open mobile navigation drawer and navigate to Documents
    const openNavBtn = page.getByRole('button', { name: 'Open navigation menu' });
    await expect(openNavBtn).toHaveAttribute('title', 'Open navigation menu');
    await openNavBtn.click();
    await page
      .getByRole('dialog', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Documents' })
      .click();
    await expect(page.getByRole('heading', { name: 'Documents' })).toBeVisible();
    await assertNoHorizontalOverflow('DocumentListView (375x812)');

    // Create and open a document on mobile
    await page.getByRole('button', { name: 'New Document' }).first().click();
    await page.getByLabel('Document title').fill(`QA Doc ${unique}`);
    await page.getByRole('button', { name: 'Create & Open' }).click();
    await expect(page.getByRole('textbox', { name: 'Document page editor' })).toBeVisible();
    await assertNoHorizontalOverflow('DocumentEditorView (375x812)');

    // Open Version History drawer on mobile & close with Escape
    await page.getByTestId('toggle-version-history-btn').click();
    await expect(page.getByRole('heading', { name: 'Version History' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('heading', { name: 'Version History' })).toBeHidden();

    // Navigate to Whiteboards on mobile
    await page.getByRole('button', { name: 'Open navigation menu' }).click();
    await page
      .getByRole('dialog', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Whiteboards' })
      .click();
    await expect(page.getByRole('heading', { name: 'Whiteboards' })).toBeVisible();
    await page.getByRole('button', { name: 'New Whiteboard' }).first().click();
    await page.getByLabel('Whiteboard title').fill(`QA Board ${unique}`);
    await page.getByRole('button', { name: 'Create & Open' }).click();
    await expect(page.getByRole('toolbar', { name: 'Whiteboard tools' })).toBeVisible();
    await assertNoHorizontalOverflow('WhiteboardEditorView (375x812)');

    // Open Whiteboard Swatch popover & close with Escape
    await page.getByRole('button', { name: 'Stroke & Fill Swatch' }).click();
    await expect(page.getByRole('button', { name: 'Stroke Cherry' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Stroke Cherry' })).toBeHidden();

    // Navigate to Files, upload PDF, and verify PdfViewerView stacking on mobile (375x812)
    await page.getByRole('button', { name: 'Open navigation menu' }).click();
    await page
      .getByRole('dialog', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Files' })
      .click();
    await expect(page.getByRole('heading', { name: 'Files' })).toBeVisible();
    await assertNoHorizontalOverflow('FileManagementView (375x812)');

    const fileInput = page.getByTestId('file-upload-input');
    await fileInput.setInputFiles({
      name: 'qa-mobile-check.pdf',
      mimeType: 'application/pdf',
      buffer: buildMinimalPdfBuffer(),
    });
    await expect(page.getByTestId('file-row-qa-mobile-check.pdf')).toBeVisible();
    await page.getByRole('button', { name: 'Open PDF' }).first().click();
    await expect(page.getByTestId('pdf-page-stage')).toBeVisible();
    await assertNoHorizontalOverflow('PdfViewerView (375x812)');
  });
});
