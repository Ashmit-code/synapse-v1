import { expect, test } from '@playwright/test';

test.describe('SYNAPSE Phase 8: Version History & Restoration', () => {
  test('supports Document version checkpoints, read-only preview, forward restoration with live sync, and Viewer RBAC', async ({
    browser,
  }) => {
    test.setTimeout(60_000);
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const ownerEmail = `ver-doc-owner-${unique}@synapse.test`;
    const editorEmail = `ver-doc-editor-${unique}@synapse.test`;
    const viewerEmail = `ver-doc-viewer-${unique}@synapse.test`;
    const workspaceName = `Version Doc WS ${unique}`;
    const docTitle = `Spec Memo ${unique}`;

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

    await ownerPage.getByRole('button', { name: 'Members & Invites' }).click();
    await ownerPage.getByLabel('Role', { exact: true }).selectOption('editor');
    await ownerPage.getByRole('button', { name: 'Generate invite' }).click();
    await ownerPage.getByRole('button', { name: 'Reveal invite code' }).first().click();
    const editorInviteCode = (
      await ownerPage.locator('td.font-mono', { hasText: /^syn_/ }).first().innerText()
    ).trim();

    await ownerPage.getByLabel('Role', { exact: true }).selectOption('viewer');
    await ownerPage.getByRole('button', { name: 'Generate invite' }).click();
    const viewerInviteRow = ownerPage.locator('tr', { hasText: /viewer/i }).first();
    await expect(viewerInviteRow).toBeVisible();
    await viewerInviteRow.getByRole('button', { name: 'Reveal invite code' }).click();
    const viewerInviteCode = (
      await viewerInviteRow.locator('td.font-mono', { hasText: /^syn_/ }).innerText()
    ).trim();

    // Create Document and write v2 content
    await ownerPage.getByRole('button', { name: 'Documents', exact: true }).click();
    await ownerPage.getByRole('button', { name: 'New Document' }).click();
    await ownerPage.getByLabel('Document title').fill(docTitle);
    await ownerPage.getByRole('button', { name: 'Create & Open' }).click();

    const editorSurface = ownerPage.getByLabel('Document page editor');
    await expect(editorSurface).toBeVisible();
    await editorSurface.click();
    await editorSurface.type('Milestone v2 baseline text.');
    await expect(editorSurface).toContainText('Milestone v2 baseline text.');
    await expect(ownerPage.getByRole('status')).toContainText('Synchronized', { timeout: 10_000 });

    // Open History drawer & save manual checkpoint v2
    await ownerPage.getByTestId('toggle-version-history-btn').click();
    const drawer = ownerPage.getByTestId('version-history-drawer');
    await expect(drawer).toBeVisible();
    await drawer.getByPlaceholder(/Optional label/i).fill('Milestone 2');
    await drawer.getByTestId('create-version-checkpoint-btn').click();
    await expect(drawer.getByTestId('version-item-v2')).toBeVisible();
    await expect(drawer.getByTestId('version-item-v2')).toContainText('Milestone 2');

    // Previewing v2 locks Document title & page mutations until Exit preview
    await drawer.getByTestId('version-item-v2').click();
    await expect(ownerPage.getByLabel('Document title')).toBeDisabled();
    await expect(ownerPage.getByRole('button', { name: 'New Page' })).toHaveCount(0);
    await ownerPage.getByTestId('exit-version-preview-btn').click();
    await expect(ownerPage.getByLabel('Document title')).toBeEnabled();
    await expect(ownerPage.getByRole('button', { name: 'New Page' })).toBeVisible();

    // Mutate document after checkpoint (add text + Page 2)
    await editorSurface.click();
    await ownerPage.keyboard.press('Enter');
    await editorSurface.type('Temporary v3 draft.');
    await ownerPage.getByRole('button', { name: 'New Page' }).click();
    await expect(ownerPage.getByText('Pages (2)', { exact: true })).toBeVisible();
    await ownerPage.getByRole('button', { name: 'Page 1', exact: true }).click();
    await expect(ownerPage.getByRole('status')).toContainText('Synchronized', { timeout: 10_000 });

    // Editor joins, opens document, previews v2, and restores it
    const editorContext = await browser.newContext();
    const editorPage = await editorContext.newPage();
    await editorPage.goto(`/?invite=${encodeURIComponent(editorInviteCode)}`);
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
    await expect(editorPage.getByLabel('Document page editor')).toContainText(
      'Temporary v3 draft.',
      {
        timeout: 10_000,
      },
    );

    await editorPage.getByTestId('toggle-version-history-btn').click();
    const bobDrawer = editorPage.getByTestId('version-history-drawer');
    await expect(bobDrawer.getByTestId('version-item-v2')).toBeVisible();
    await bobDrawer.getByTestId('version-item-v2').click();

    const previewBanner = editorPage.getByTestId('version-preview-banner');
    await expect(previewBanner).toBeVisible();
    await expect(previewBanner).toContainText('Previewing snapshot from');
    await expect(editorPage.getByLabel('Read-only version preview')).toContainText(
      'Milestone v2 baseline text.',
    );
    await expect(editorPage.getByLabel('Read-only version preview')).not.toContainText(
      'Temporary v3 draft.',
    );

    await previewBanner.getByTestId('restore-version-btn').click();
    await expect(previewBanner).not.toBeVisible();

    // Both Editor and Owner live editors converge on restored v2 state, and history is preserved
    await expect(editorPage.getByLabel('Document page editor')).not.toContainText(
      'Temporary v3 draft.',
      { timeout: 10_000 },
    );
    await expect(ownerPage.getByLabel('Document page editor')).not.toContainText(
      'Temporary v3 draft.',
      { timeout: 10_000 },
    );
    await expect(ownerPage.getByText('Pages (1)', { exact: true })).toBeVisible();
    await expect(bobDrawer.getByText('Restored from v2')).toBeVisible();

    // Viewer can inspect/preview read-only, cannot create or restore
    const viewerContext = await browser.newContext();
    const viewerPage = await viewerContext.newPage();
    await viewerPage.goto(`/?invite=${encodeURIComponent(viewerInviteCode)}`);
    await viewerPage.getByRole('tab', { name: 'Create account' }).click();
    await viewerPage.getByLabel('Display name').fill('Cara Viewer');
    await viewerPage.getByLabel('Email address').fill(viewerEmail);
    await viewerPage.getByLabel('Password').fill('CorrectHorse99!');
    await viewerPage.getByRole('button', { name: 'Create account' }).click();
    await viewerPage
      .getByRole('dialog')
      .getByRole('button', { name: 'Accept & join workspace' })
      .click();
    await expect(viewerPage.getByRole('heading', { name: workspaceName })).toBeVisible();
    await viewerPage
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Documents' })
      .click();
    await viewerPage.getByRole('button', { name: 'View', exact: true }).first().click();

    await viewerPage.getByTestId('toggle-version-history-btn').click();
    const viewerDrawer = viewerPage.getByTestId('version-history-drawer');
    await expect(viewerDrawer.getByTestId('create-version-checkpoint-btn')).toHaveCount(0);
    await viewerDrawer.getByTestId('version-item-v2').click();
    await expect(viewerPage.getByTestId('version-preview-banner')).toBeVisible();
    await expect(viewerPage.getByTestId('restore-version-btn')).toHaveCount(0);
    await expect(viewerPage.getByText('Read-only preview')).toBeVisible();

    await ownerContext.close();
    await editorContext.close();
    await viewerContext.close();
  });

  test('supports Whiteboard version checkpoints, preview, and forward restoration with live canvas sync', async ({
    browser,
  }) => {
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const ownerEmail = `ver-wb-owner-${unique}@synapse.test`;
    const editorEmail = `ver-wb-editor-${unique}@synapse.test`;
    const workspaceName = `Version WB WS ${unique}`;
    const wbTitle = `Canvas ${unique}`;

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

    await ownerPage.getByRole('button', { name: 'Members & Invites' }).click();
    await ownerPage.getByLabel('Role', { exact: true }).selectOption('editor');
    await ownerPage.getByRole('button', { name: 'Generate invite' }).click();
    await ownerPage.getByRole('button', { name: 'Reveal invite code' }).first().click();
    const editorInviteCode = (
      await ownerPage.locator('td.font-mono', { hasText: /^syn_/ }).first().innerText()
    ).trim();

    await ownerPage
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Whiteboards' })
      .click();
    await ownerPage.getByRole('button', { name: 'New Whiteboard' }).click();
    await ownerPage.getByLabel('Whiteboard title').fill(wbTitle);
    await ownerPage.getByRole('button', { name: 'Create & Open' }).click();

    const canvasContainer = ownerPage.getByTestId('whiteboard-canvas-container');
    await expect(canvasContainer).toBeVisible();
    const box = await canvasContainer.boundingBox();
    const cx = box!.x + box!.width / 2;
    const cy = box!.y + box!.height / 2;

    // Draw 1st shape and save manual checkpoint v2
    await ownerPage.getByRole('button', { name: 'Rectangle (R)' }).click();
    await ownerPage.mouse.move(cx - 100, cy - 60);
    await ownerPage.mouse.down();
    await ownerPage.mouse.move(cx, cy, { steps: 5 });
    await ownerPage.mouse.up();
    await expect(ownerPage.getByText('1 object')).toBeVisible();

    await ownerPage.getByTestId('toggle-version-history-btn').click();
    const drawer = ownerPage.getByTestId('version-history-drawer');
    await drawer.getByPlaceholder(/Optional label/i).fill('First box');
    await drawer.getByTestId('create-version-checkpoint-btn').click();
    await expect(drawer.getByTestId('version-item-v2')).toBeVisible();

    // Draw 2nd shape
    await ownerPage.getByRole('button', { name: 'Ellipse (O)' }).click();
    await ownerPage.mouse.move(cx + 40, cy - 40);
    await ownerPage.mouse.down();
    await ownerPage.mouse.move(cx + 120, cy + 40, { steps: 5 });
    await ownerPage.mouse.up();
    await expect(ownerPage.getByText('2 objects')).toBeVisible();

    // Editor joins, previews v2 (1 object), and restores it
    const editorContext = await browser.newContext();
    const editorPage = await editorContext.newPage();
    await editorPage.goto(`/?invite=${encodeURIComponent(editorInviteCode)}`);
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
      .getByRole('button', { name: 'Whiteboards' })
      .click();
    await editorPage.getByRole('button', { name: 'Open' }).first().click();
    await expect(editorPage.getByText('2 objects')).toBeVisible({ timeout: 10_000 });

    await editorPage.getByTestId('toggle-version-history-btn').click();
    const bobDrawer = editorPage.getByTestId('version-history-drawer');
    await bobDrawer.getByTestId('version-item-v2').click();
    await expect(editorPage.getByTestId('version-preview-banner')).toBeVisible();
    await expect(editorPage.getByText('1 object', { exact: true })).toBeVisible();

    await editorPage.getByTestId('restore-version-btn').click();
    await expect(editorPage.getByTestId('version-preview-banner')).not.toBeVisible();
    await expect(editorPage.getByText('1 object', { exact: true })).toBeVisible({
      timeout: 10_000,
    });
    await expect(ownerPage.getByText('1 object', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(bobDrawer.getByText('Restored from v2')).toBeVisible();

    await ownerContext.close();
    await editorContext.close();
  });

  test('opens VersionHistoryDrawer as a full-height slide-over sheet below 900px viewport', async ({
    browser,
  }) => {
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const email = `ver-mobile-${unique}@synapse.test`;
    const workspaceName = `Mobile Ver WS ${unique}`;

    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('tab', { name: 'Create account' }).click();
    await page.getByLabel('Display name').fill('Mobile User');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password').fill('CorrectHorse99!');
    await page.getByRole('button', { name: 'Create account' }).click();

    await page.getByRole('button', { name: 'Create workspace' }).click();
    const wsDialog = page.getByRole('dialog');
    await wsDialog.getByLabel('Workspace name').fill(workspaceName);
    await wsDialog.getByRole('button', { name: 'Create workspace' }).click();
    await expect(page.getByRole('heading', { name: workspaceName })).toBeVisible();

    await page.getByRole('button', { name: 'Documents', exact: true }).click();
    await page.getByRole('button', { name: 'New Document' }).click();
    await page.getByLabel('Document title').fill(`Mobile Doc ${unique}`);
    await page.getByRole('button', { name: 'Create & Open' }).click();
    await expect(page.getByLabel('Document page editor')).toBeVisible();

    await page.getByTestId('toggle-version-history-btn').click();
    const sheetDialog = page.getByRole('dialog', { name: 'Version history inspector' });
    await expect(sheetDialog).toBeVisible();
    await expect(sheetDialog.getByTestId('version-item-v1')).toBeVisible();

    await sheetDialog.getByTestId('version-item-v1').click();
    await expect(page.getByTestId('version-preview-banner')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(sheetDialog).not.toBeVisible();

    await context.close();
  });
});
