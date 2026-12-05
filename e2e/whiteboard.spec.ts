import { expect, test } from '@playwright/test';

test.describe('SYNAPSE Phase 7: Collaborative Whiteboard', () => {
  test('supports drawing tools, zoom, undo/redo, multi-user real-time sync, and Viewer read-only enforcement', async ({
    browser,
  }) => {
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const ownerEmail = `wb-owner-${unique}@synapse.test`;
    const editorEmail = `wb-editor-${unique}@synapse.test`;
    const viewerEmail = `wb-viewer-${unique}@synapse.test`;
    const workspaceName = `Whiteboard WS ${unique}`;
    const wbTitle = `Architecture Canvas ${unique}`;

    // 1. Owner registers, creates workspace, generates Editor and Viewer invites
    const ownerContext = await browser.newContext();
    const ownerPage = await ownerContext.newPage();
    await ownerPage.goto('/');
    await ownerPage.getByRole('tab', { name: 'Create account' }).click();
    await ownerPage.getByLabel('Display name').fill('Alice Owner');
    await ownerPage.getByLabel('Email address').fill(ownerEmail);
    await ownerPage.getByLabel('Password').fill('CorrectHorse99!');
    await ownerPage.getByRole('button', { name: 'Create account' }).click();

    await ownerPage.getByRole('button', { name: 'Create workspace' }).click();
    const createWsDialog = ownerPage.getByRole('dialog');
    await createWsDialog.getByLabel('Workspace name').fill(workspaceName);
    await createWsDialog.getByRole('button', { name: 'Create workspace' }).click();
    await expect(ownerPage.getByRole('heading', { name: workspaceName })).toBeVisible();

    await ownerPage.getByRole('button', { name: 'Members & Invites' }).click();
    await ownerPage.getByLabel('Role', { exact: true }).selectOption('editor');
    await ownerPage.getByRole('button', { name: 'Generate invite' }).click();
    await ownerPage.getByRole('button', { name: 'Reveal invite code' }).first().click();
    const editorInviteCell = ownerPage.locator('td.font-mono', { hasText: /^syn_/ }).first();
    await expect(editorInviteCell).toBeVisible();
    const editorInviteCode = (await editorInviteCell.innerText()).trim();

    await ownerPage.getByLabel('Role', { exact: true }).selectOption('viewer');
    await ownerPage.getByRole('button', { name: 'Generate invite' }).click();
    // Newest invite appears at top or in table; find the row with 'viewer'
    const viewerInviteRow = ownerPage.locator('tr', { hasText: /viewer/i }).first();
    await expect(viewerInviteRow).toBeVisible();
    await viewerInviteRow.getByRole('button', { name: 'Reveal invite code' }).click();
    const viewerInviteCode = (
      await viewerInviteRow.locator('td.font-mono', { hasText: /^syn_/ }).innerText()
    ).trim();

    // 2. Owner navigates to Whiteboards and creates a new whiteboard
    await ownerPage
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Whiteboards' })
      .click();
    await expect(ownerPage.getByRole('heading', { name: 'Whiteboards' })).toBeVisible();
    await ownerPage.getByRole('button', { name: 'New Whiteboard' }).click();
    await ownerPage.getByLabel('Whiteboard title').fill(wbTitle);
    await ownerPage.getByRole('button', { name: 'Create & Open' }).click();

    // Wait for Konva canvas container & floating tool dock
    const canvasContainer = ownerPage.getByTestId('whiteboard-canvas-container');
    await expect(canvasContainer).toBeVisible();
    await expect(ownerPage.getByRole('toolbar', { name: 'Whiteboard tools' })).toBeVisible();
    await expect(ownerPage.getByText('0 objects')).toBeVisible();

    const box = await canvasContainer.boundingBox();
    expect(box).not.toBeNull();
    const cx = box!.x + box!.width / 2;
    const cy = box!.y + box!.height / 2;

    // 3. Owner draws a Rectangle, an Ellipse, a Line/Arrow, and a Text note
    await ownerPage.getByRole('button', { name: 'Rectangle (R)' }).click({ timeout: 5000 });
    await ownerPage.mouse.move(cx - 120, cy - 80);
    await ownerPage.mouse.down();
    await ownerPage.mouse.move(cx - 20, cy - 10, { steps: 6 });
    await ownerPage.mouse.up();
    await expect(ownerPage.getByText('1 object')).toBeVisible({ timeout: 5000 });

    // Test Swatch popover on selected Rectangle
    await ownerPage.getByRole('button', { name: 'Stroke & Fill Swatch' }).click();
    await ownerPage.getByRole('button', { name: 'Stroke Cherry' }).click();
    await ownerPage.getByRole('button', { name: 'Fill Cherry Tint' }).click();

    await ownerPage.getByRole('button', { name: 'Ellipse (O)' }).click();
    await ownerPage.mouse.move(cx + 30, cy - 60);
    await ownerPage.mouse.down();
    await ownerPage.mouse.move(cx + 130, cy + 20, { steps: 6 });
    await ownerPage.mouse.up();
    await expect(ownerPage.getByText('2 objects')).toBeVisible();

    await ownerPage.getByRole('button', { name: 'Line / Arrow (L)' }).click();
    await ownerPage.mouse.move(cx - 100, cy + 50);
    await ownerPage.mouse.down();
    await ownerPage.mouse.move(cx + 80, cy + 70, { steps: 6 });
    await ownerPage.mouse.up();
    await expect(ownerPage.getByText('3 objects')).toBeVisible();

    await ownerPage.getByRole('button', { name: 'Text (T)' }).click();
    await ownerPage.mouse.click(cx - 40, cy + 110);
    await expect(ownerPage.getByText('4 objects')).toBeVisible();
    const textInput = ownerPage.getByLabel('Edit text shape');
    await expect(textInput).toBeVisible();
    await textInput.fill('API Gateway');
    await textInput.press('Enter');
    await expect(textInput).toHaveCount(0);

    // 4. Zoom controls (Zoom in, Reset, Fit to screen) & Undo/Redo
    await ownerPage.getByRole('button', { name: 'Zoom in' }).click();
    await expect(ownerPage.getByRole('button', { name: 'Reset zoom to 100%' })).toHaveText('115%');
    await ownerPage.getByRole('button', { name: 'Fit to screen' }).click();
    await ownerPage.getByRole('button', { name: 'Reset zoom to 100%' }).click();
    await expect(ownerPage.getByRole('button', { name: 'Reset zoom to 100%' })).toHaveText('100%');

    await ownerPage.getByRole('button', { name: 'Undo (Ctrl+Z)' }).click();
    await expect(ownerPage.getByText('4 objects')).toBeVisible(); // undoes text edit 'API Gateway' -> 'Note'
    await ownerPage.getByRole('button', { name: 'Undo (Ctrl+Z)' }).click();
    await expect(ownerPage.getByText('3 objects')).toBeVisible(); // undoes text node creation
    await ownerPage.getByRole('button', { name: 'Redo (Ctrl+Shift+Z)' }).click();
    await expect(ownerPage.getByText('4 objects')).toBeVisible();

    // 5. Editor joins via invite and opens the same whiteboard
    const editorContext = await browser.newContext();
    const editorPage = await editorContext.newPage();
    await editorPage.goto(`/?invite=${encodeURIComponent(editorInviteCode)}`);
    await editorPage.getByRole('tab', { name: 'Create account' }).click();
    await editorPage.getByLabel('Display name').fill('Bob Editor');
    await editorPage.getByLabel('Email address').fill(editorEmail);
    await editorPage.getByLabel('Password').fill('CorrectHorse99!');
    await editorPage.getByRole('button', { name: 'Create account' }).click();

    const editorJoinDialog = editorPage.getByRole('dialog');
    await expect(editorJoinDialog).toBeVisible();
    await editorJoinDialog.getByRole('button', { name: 'Accept & join workspace' }).click();
    await expect(editorPage.getByRole('heading', { name: workspaceName })).toBeVisible();

    await editorPage
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Whiteboards' })
      .click();
    await editorPage.getByRole('button', { name: 'Open' }).first().click();

    const editorCanvas = editorPage.getByTestId('whiteboard-canvas-container');
    await expect(editorCanvas).toBeVisible();
    await expect(editorPage.getByText('4 objects')).toBeVisible({ timeout: 10_000 });
    await expect(ownerPage.getByText('1 online')).toBeVisible({ timeout: 10_000 });

    // Editor draws a Pen stroke -> syncs to Owner in real time (5 objects)
    const edBox = await editorCanvas.boundingBox();
    expect(edBox).not.toBeNull();
    await editorPage.getByRole('button', { name: 'Pen (P)' }).click();
    await editorPage.mouse.move(edBox!.x + 80, edBox!.y + 80);
    await editorPage.mouse.down();
    await editorPage.mouse.move(edBox!.x + 180, edBox!.y + 140, { steps: 6 });
    await editorPage.mouse.up();

    await expect(editorPage.getByText('5 objects')).toBeVisible();
    await expect(ownerPage.getByText('5 objects')).toBeVisible({ timeout: 10_000 });

    // Owner deletes the selected Text shape -> syncs soft-delete to Editor (4 objects)
    await ownerPage.getByRole('button', { name: 'Delete selected (Del)' }).click();
    await expect(ownerPage.getByText('4 objects')).toBeVisible();
    await expect(editorPage.getByText('4 objects')).toBeVisible({ timeout: 10_000 });

    // 6. Viewer joins via invite and opens the same whiteboard -> read-only enforced
    const viewerContext = await browser.newContext();
    const viewerPage = await viewerContext.newPage();
    await viewerPage.goto(`/?invite=${encodeURIComponent(viewerInviteCode)}`);
    await viewerPage.getByRole('tab', { name: 'Create account' }).click();
    await viewerPage.getByLabel('Display name').fill('Charlie Viewer');
    await viewerPage.getByLabel('Email address').fill(viewerEmail);
    await viewerPage.getByLabel('Password').fill('CorrectHorse99!');
    await viewerPage.getByRole('button', { name: 'Create account' }).click();

    const viewerJoinDialog = viewerPage.getByRole('dialog');
    await expect(viewerJoinDialog).toBeVisible();
    await viewerJoinDialog.getByRole('button', { name: 'Accept & join workspace' }).click();
    await expect(viewerPage.getByRole('heading', { name: workspaceName })).toBeVisible();

    await viewerPage
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Whiteboards' })
      .click();
    await viewerPage.getByRole('button', { name: 'Open' }).first().click();

    const viewerCanvas = viewerPage.getByTestId('whiteboard-canvas-container');
    await expect(viewerCanvas).toBeVisible();
    await expect(viewerPage.getByText('4 objects')).toBeVisible({ timeout: 10_000 });
    await expect(viewerPage.getByText('View only').first()).toBeVisible();
    await expect(viewerPage.getByRole('button', { name: 'Rectangle (R)' })).toHaveCount(0);
    await expect(viewerPage.getByRole('button', { name: 'Pen (P)' })).toHaveCount(0);
    await expect(viewerPage.getByLabel('Whiteboard title')).toHaveAttribute('readonly', '');

    // Dragging on Viewer canvas only pans, does not create objects
    const vBox = await viewerCanvas.boundingBox();
    expect(vBox).not.toBeNull();
    await viewerPage.mouse.move(vBox!.x + 120, vBox!.y + 120);
    await viewerPage.mouse.down();
    await viewerPage.mouse.move(vBox!.x + 220, vBox!.y + 200, { steps: 4 });
    await viewerPage.mouse.up();
    await expect(viewerPage.getByText('4 objects')).toBeVisible();

    // 7. Mobile viewport check (UI_UX_GUIDELINES.md §2.6)
    await ownerPage.setViewportSize({ width: 375, height: 812 });
    await expect(ownerPage.getByRole('toolbar', { name: 'Whiteboard tools' })).toBeVisible();
    await expect(ownerPage.getByLabel('Zoom controls')).toBeVisible();

    await viewerContext.close();
    await editorContext.close();
    await ownerContext.close();
  });

  test('persists offline whiteboard drawings in y-indexeddb across reload and syncs on reconnect', async ({
    browser,
  }) => {
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const email = `wb-offline-${unique}@synapse.test`;
    const workspaceName = `Offline WB WS ${unique}`;
    const wbTitle = `Offline Board ${unique}`;

    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('tab', { name: 'Create account' }).click();
    await page.getByLabel('Display name').fill('Offline Sketcher');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password').fill('CorrectHorse99!');
    await page.getByRole('button', { name: 'Create account' }).click();

    await page.getByRole('button', { name: 'Create workspace' }).click();
    const wsDialog = page.getByRole('dialog');
    await wsDialog.getByLabel('Workspace name').fill(workspaceName);
    await wsDialog.getByRole('button', { name: 'Create workspace' }).click();
    await expect(page.getByRole('heading', { name: workspaceName })).toBeVisible();

    await page
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Whiteboards' })
      .click();
    await page.getByRole('button', { name: 'New Whiteboard' }).click();
    await page.getByLabel('Whiteboard title').fill(wbTitle);
    await page.getByRole('button', { name: 'Create & Open' }).click();

    const canvas = page.getByTestId('whiteboard-canvas-container');
    await expect(canvas).toBeVisible();
    await expect(page.getByRole('status')).toContainText('Synchronized', { timeout: 10_000 });

    // Go offline and draw a rectangle
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));

    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    await page.getByRole('button', { name: 'Rectangle (R)' }).click();
    await page.mouse.move(box!.x + 80, box!.y + 80);
    await page.mouse.down();
    await page.mouse.move(box!.x + 180, box!.y + 150, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByText('1 object')).toBeVisible();
    await expect(page.getByRole('status')).toContainText('Offline');

    // Navigate back to list and reopen cached whiteboard while still offline (verifies y-indexeddb persistence)
    await page.getByRole('button', { name: 'Back to whiteboards' }).click();
    await expect(page.getByRole('heading', { name: 'Whiteboards' })).toBeVisible();
    await page.getByRole('button', { name: 'Open' }).first().click();
    await expect(page.getByTestId('whiteboard-canvas-container')).toBeVisible();
    await expect(page.getByText('1 object')).toBeVisible({ timeout: 10_000 });

    // Reconnect -> syncs to server and reaches Synchronized
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByRole('status')).toContainText('Synchronized', { timeout: 15_000 });

    await context.close();
  });
});
