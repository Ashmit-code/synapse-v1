import { expect, test } from '@playwright/test';

test.describe('Stage 2 — Production Paginated Document Editor', () => {
  test('supports A4/Letter, Page Setup, long prose, lists, headings, breaks, tables, images, undo, read-only preview, and 2-client CollaborationCaret across page boundaries', async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const ownerEmail = `pg-owner-${unique}@synapse.test`;
    const editorEmail = `pg-editor-${unique}@synapse.test`;
    const workspaceName = `Paginated WS ${unique}`;
    const docTitle = `Paginated Spec ${unique}`;

    // 1. Owner registers, creates workspace, generates Editor invite
    const ownerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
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

    await ownerPage.getByRole('button', { name: 'Members & Invites' }).click();
    await ownerPage.getByLabel('Role', { exact: true }).selectOption('editor');
    await ownerPage.getByRole('button', { name: 'Generate invite' }).click();
    await ownerPage.getByRole('button', { name: 'Reveal invite code' }).first().click();
    const inviteCode = (
      await ownerPage.locator('td.font-mono', { hasText: /^syn_/ }).first().innerText()
    ).trim();

    // 2. Create & open Document
    await ownerPage.getByRole('button', { name: 'Documents', exact: true }).click();
    await ownerPage.getByRole('button', { name: 'New Document' }).click();
    await ownerPage.getByLabel('Document title').fill(docTitle);
    await ownerPage.getByRole('button', { name: 'Create & Open' }).click();

    const editorSurface = ownerPage.getByLabel('Document page editor');
    await expect(editorSurface).toBeVisible();

    // Verify default A4 Portrait sheet dimensions (210x297mm -> 793.7x1122.5px) & Page 1 of 1
    const sheet1 = ownerPage.getByTestId('page-sheet-1');
    await expect(sheet1).toBeVisible();
    const a4Box = await sheet1.boundingBox();
    expect(a4Box).not.toBeNull();
    expect(a4Box!.width).toBeCloseTo(793.7, 0);
    expect(a4Box!.height).toBeCloseTo(1122.5, 0);
    await expect(ownerPage.getByTestId('page-footer-1')).toHaveText('Page 1 of 1');

    // 3. Test Page Setup UI -> Switch to A4 Landscape & Narrow margins, then back to A4 Portrait
    await ownerPage.getByTestId('page-setup-btn').click();
    await expect(ownerPage.getByTestId('page-setup-dialog')).toBeVisible();
    await ownerPage.getByTestId('page-setup-landscape').click();
    await ownerPage.getByTestId('margin-preset-narrow').click();
    await ownerPage.getByTestId('page-setup-apply-btn').click();

    await ownerPage.waitForTimeout(200);
    const landscapeBox = await sheet1.boundingBox();
    expect(landscapeBox!.width).toBeCloseTo(1122.5, 0);
    expect(landscapeBox!.height).toBeCloseTo(793.7, 0);

    // Switch to Letter Portrait briefly, then test per-page override & reset, then back to A4 Portrait Default margins
    await ownerPage.getByTestId('page-setup-btn').click();
    await ownerPage.getByLabel('Paper size').selectOption('LETTER');
    await ownerPage.getByTestId('page-setup-portrait').click();
    await ownerPage.getByTestId('page-setup-apply-btn').click();
    await ownerPage.waitForTimeout(200);
    const letterBox = await sheet1.boundingBox();
    expect(letterBox!.width).toBeCloseTo(816, 0);
    expect(letterBox!.height).toBeCloseTo(1056, 0);

    // Per-page override to A4 Landscape, then reset to document default
    await ownerPage.getByTestId('page-setup-btn').click();
    await ownerPage.getByLabel('Paper size').selectOption('A4');
    await ownerPage.getByTestId('page-setup-landscape').click();
    await ownerPage.getByLabel('Apply to').selectOption('page');
    await ownerPage.getByTestId('page-setup-apply-btn').click();
    await ownerPage.waitForTimeout(200);
    const overrideBox = await sheet1.boundingBox();
    expect(overrideBox!.width).toBeCloseTo(1122.5, 0);

    await ownerPage.getByTestId('page-setup-btn').click();
    await ownerPage.getByRole('button', { name: 'Use document default' }).click();
    await ownerPage.waitForTimeout(200);
    const resetLetterBox = await sheet1.boundingBox();
    expect(resetLetterBox!.width).toBeCloseTo(816, 0);

    await ownerPage.getByTestId('page-setup-btn').click();
    await ownerPage.getByLabel('Paper size').selectOption('A4');
    await ownerPage.getByTestId('margin-preset-default').click();
    await ownerPage.getByTestId('page-setup-apply-btn').click();
    await ownerPage.waitForTimeout(200);

    // 4. Long paragraphs, headings, lists, explicit Ctrl+Enter page break, table, and image
    await editorSurface.click();
    await ownerPage.getByRole('button', { name: 'Heading 1' }).click();
    await ownerPage.keyboard.type('Executive Summary');
    await ownerPage.keyboard.press('Enter');

    const longSentence =
      'SYNAPSE renders deterministic physical A4 paper sheets with line-level paragraph splitting and zero Yjs reflow mutations. ';
    await ownerPage.keyboard.type(longSentence.repeat(18));
    await ownerPage.keyboard.press('Enter');

    await ownerPage.getByRole('button', { name: 'Bullet list' }).click();
    await ownerPage.keyboard.type('First bullet item');
    await ownerPage.keyboard.press('Enter');
    await ownerPage.keyboard.type('Second bullet item');
    await ownerPage.keyboard.press('Enter');
    await ownerPage.keyboard.press('Enter');

    // Explicit page break via Ctrl+Enter
    await ownerPage.keyboard.press('Control+Enter');
    await ownerPage.waitForTimeout(300);

    await expect(ownerPage.getByTestId('page-sheet-2')).toBeVisible();
    await ownerPage.keyboard.type('Content on Page 2 after explicit break.');
    await ownerPage.keyboard.press('Enter');

    // Insert editable table & navigate cells with Tab
    await ownerPage.getByTestId('btn-insert-table').click();
    await ownerPage.waitForTimeout(200);
    await ownerPage.keyboard.type('Header 1');
    await ownerPage.keyboard.press('Tab');
    await ownerPage.keyboard.type('Header 2');
    await expect(editorSurface.locator('table.synapse-table tbody tr').first()).toContainText(
      'Header 1',
    );

    // Move cursor out of the 3-row table to the trailing paragraph
    await ownerPage.keyboard.press('ArrowDown');
    await ownerPage.keyboard.press('ArrowDown');
    await ownerPage.keyboard.press('ArrowDown');

    // Insert inline SVG data-URI image (constrained to content box both horizontally and vertically, onload re-measure)
    ownerPage.once('dialog', async (dialog) => {
      await dialog.accept(
        'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1400"><rect width="1200" height="1400" fill="%23890149"/></svg>',
      );
    });
    await ownerPage.getByTestId('btn-insert-image').click();
    await ownerPage.waitForTimeout(300);
    const img = editorSurface.locator('img.synapse-image');
    await expect(img).toBeVisible();
    const imgBox = await img.boundingBox();
    expect(imgBox!.width).toBeLessThanOrEqual(605); // <= A4 contentWidthPx (~601.7px)
    expect(imgBox!.height).toBeLessThanOrEqual(932); // <= A4 contentHeightPx (~930.5px)

    // Test sectionBreak and pageBreakBefore attribute in live browser
    const pagesBeforeSection = await ownerPage.locator('[data-testid^="page-sheet-"]').count();
    await ownerPage.keyboard.press('Enter');
    await ownerPage.getByTestId('btn-insert-section-break').click();
    await expect(editorSurface.locator('[data-section-break="true"]')).toBeVisible();
    await ownerPage.waitForTimeout(300);
    await ownerPage.keyboard.type('After section break.');
    await expect(editorSurface.locator('[data-section-break="true"]')).toBeVisible();
    const pagesAfterSection = await ownerPage.locator('[data-testid^="page-sheet-"]').count();
    expect(pagesAfterSection).toBeGreaterThan(pagesBeforeSection);

    await ownerPage.keyboard.press('Enter');
    await ownerPage.keyboard.type('Block with pageBreakBefore.');
    await ownerPage.getByTestId('btn-page-break-before').click();
    await ownerPage.waitForTimeout(300);
    const pagesAfterPbb = await ownerPage.locator('[data-testid^="page-sheet-"]').count();
    expect(pagesAfterPbb).toBeGreaterThan(pagesAfterSection);

    // Multi-page table-row splitting: insert a table and add enough rows to cross a page boundary
    await ownerPage.keyboard.press('Enter');
    await ownerPage.getByTestId('btn-insert-table').click();
    await ownerPage.waitForTimeout(200);
    for (let r = 0; r < 34; r += 1) {
      await ownerPage.keyboard.type(`Row ${r}`);
      await ownerPage.keyboard.press('Tab');
      await ownerPage.keyboard.type(`Val ${r}`);
      await ownerPage.keyboard.press('Tab');
      await ownerPage.keyboard.type(`Note ${r}`);
      if (r < 33) {
        await ownerPage.keyboard.press('Tab');
      }
    }
    await ownerPage.waitForTimeout(400);
    await expect(editorSurface.locator('[data-pm-row-break="true"]').first()).toBeVisible();
    // Move cursor out of table before typing undoable line
    await ownerPage.keyboard.press('ArrowDown');
    await ownerPage.keyboard.press('ArrowDown');

    // Wait >500ms (Yjs UndoManager captureTimeout) then type an undoable line on Page 2 and undo it
    await ownerPage.waitForTimeout(600);
    await ownerPage.keyboard.press('Enter');
    await ownerPage.keyboard.type('Temporary undoable line on Page 2.');
    await expect(editorSurface).toContainText('Temporary undoable line on Page 2.');
    await ownerPage.keyboard.press('Control+z');
    await ownerPage.waitForTimeout(200);
    await expect(editorSurface).not.toContainText('Temporary undoable line on Page 2.');
    await expect(editorSurface).toContainText('Content on Page 2 after explicit break.');

    // Wait for sync & create a Version Checkpoint to test ReadOnlyTiptapPreview pagination
    await expect(ownerPage.getByRole('status')).toContainText('Synchronized', { timeout: 10_000 });
    await ownerPage.getByTestId('toggle-version-history-btn').click();
    const drawer = ownerPage.getByTestId('version-history-drawer');
    await expect(drawer).toBeVisible();
    await drawer.getByPlaceholder(/Optional label/i).fill('Paginated v2');
    await drawer.getByTestId('create-version-checkpoint-btn').click();
    await expect(drawer.getByTestId('version-item-v2')).toBeVisible();

    // Preview v2 and verify ReadOnlyTiptapPreview renders identical paginated sheets
    await drawer.getByTestId('version-item-v2').click();
    await expect(ownerPage.getByLabel('Read-only version preview')).toBeVisible();
    await expect(ownerPage.getByTestId('page-sheet-2')).toBeVisible();
    const previewSheet1Box = await ownerPage.getByTestId('page-sheet-1').boundingBox();
    expect(previewSheet1Box!.width).toBeCloseTo(793.7, 0);
    await ownerPage.getByTestId('exit-version-preview-btn').click();
    await ownerPage.getByRole('button', { name: 'Close version history' }).click();

    // 5. Second client (Bob) joins & collaborates across page boundaries
    const editorContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const editorPage = await editorContext.newPage();
    await editorPage.goto(`/?invite=${encodeURIComponent(inviteCode)}`);
    await editorPage.getByRole('tab', { name: 'Create account' }).click();
    await editorPage.getByLabel('Display name').fill('Bob Editor');
    await editorPage.getByLabel('Email address').fill(editorEmail);
    await editorPage.getByLabel('Password').fill('CorrectHorse99!');
    await editorPage.getByRole('button', { name: 'Create account' }).click();
    await editorPage
      .getByRole('dialog')
      .getByRole('button', { name: 'Accept & join workspace' })
      .click();
    await expect(editorPage.getByRole('heading', { name: workspaceName })).toBeVisible();

    await editorPage
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Documents' })
      .click();
    await editorPage.getByRole('button', { name: 'Open' }).first().click();

    const bobSurface = editorPage.getByLabel('Document page editor');
    await expect(bobSurface).toContainText('Content on Page 2 after explicit break.', {
      timeout: 10_000,
    });
    await expect(editorPage.getByTestId('page-sheet-2')).toBeVisible();

    // Bob types on Page 2 -> Alice sees Bob's text and CollaborationCaret across page boundary
    const bobPage2Paragraph = bobSurface.locator('p', {
      hasText: 'Content on Page 2 after explicit break.',
    });
    await bobPage2Paragraph.click();
    await editorPage.keyboard.press('End');
    await editorPage.keyboard.type(' Bob verified Page 2.');

    await expect(editorSurface).toContainText('Bob verified Page 2.', { timeout: 10_000 });
    await expect(ownerPage.locator('.collaboration-carets__label')).toContainText('Bob Editor', {
      timeout: 10_000,
    });

    await editorContext.close();
    await ownerContext.close();
  });
});
