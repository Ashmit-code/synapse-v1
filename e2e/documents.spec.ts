import { expect, test } from '@playwright/test';

test.describe('SYNAPSE Phase 4: Collaborative Document Editor', () => {
  test('supports multi-page creation, rich-text editing, soft-delete tombstone recovery, and real-time 2-user collaboration', async ({
    browser,
  }) => {
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const ownerEmail = `doc-owner-${unique}@synapse.test`;
    const editorEmail = `doc-editor-${unique}@synapse.test`;
    const workspaceName = `Editorial WS ${unique}`;
    const docTitle = `Design Memo ${unique}`;

    // 1. Owner registers, creates workspace, generates Editor invite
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
    const inviteCodeCell = ownerPage.locator('td.font-mono', { hasText: /^syn_/ }).first();
    await expect(inviteCodeCell).toBeVisible();
    const inviteCode = (await inviteCodeCell.innerText()).trim();

    // 2. Owner navigates to Documents and creates a new document
    await ownerPage.getByRole('button', { name: 'Documents', exact: true }).click();
    await expect(ownerPage.getByRole('heading', { name: 'Documents' })).toBeVisible();
    await ownerPage.getByRole('button', { name: 'New Document' }).click();
    await ownerPage.getByLabel('Document title').fill(docTitle);
    await ownerPage.getByRole('button', { name: 'Create & Open' }).click();

    // Wait for editor paper sheet & toolbar to mount after IndexedDB whenSynced
    const editorSurface = ownerPage.getByLabel('Document page editor');
    await expect(editorSurface).toBeVisible();
    await expect(ownerPage.getByRole('toolbar', { name: 'Text formatting' })).toBeVisible();

    // Type initial content on Page 1 and exercise formatting toolbar actions
    await editorSurface.click();
    await editorSurface.type('Hello from Alice on Page 1.');
    await ownerPage.keyboard.press('Enter');
    await ownerPage.getByRole('button', { name: 'Heading 1' }).click();
    await editorSurface.type('Section Heading');
    await ownerPage.keyboard.press('Enter');
    await ownerPage.getByRole('button', { name: 'Checklist' }).click();
    await editorSurface.type('Verify DEC-001 tombstones');
    await expect(editorSurface.locator('h1', { hasText: 'Section Heading' })).toBeVisible();
    await expect(
      editorSurface.locator('ul[data-type="taskList"] li', {
        hasText: 'Verify DEC-001 tombstones',
      }),
    ).toBeVisible();

    // Add Page 2, then soft-delete it, then restore from Deleted Pages (DEC-001)
    await ownerPage.getByRole('button', { name: 'New Page' }).click();
    await expect(ownerPage.getByText('Pages (2)', { exact: true })).toBeVisible();
    await ownerPage.getByRole('button', { name: 'Soft-delete Page 2' }).click();
    await expect(ownerPage.getByText('Pages (1)', { exact: true })).toBeVisible();
    await ownerPage.getByRole('button', { name: /Deleted Pages \(1\)/ }).click();
    await expect(ownerPage.getByRole('button', { name: 'Restore Page 2' })).toBeVisible();
    await ownerPage.getByRole('button', { name: 'Restore Page 2' }).click();
    await expect(ownerPage.getByText('Pages (2)', { exact: true })).toBeVisible();

    // Switch back to Page 1
    await ownerPage.getByRole('button', { name: 'Page 1', exact: true }).click();
    await expect(editorSurface).toContainText('Hello from Alice on Page 1.');

    // 3. Editor joins via invite and opens the same document in a second browser context
    const editorContext = await browser.newContext();
    const editorPage = await editorContext.newPage();
    await editorPage.goto(`/?invite=${encodeURIComponent(inviteCode)}`);
    await editorPage.getByRole('tab', { name: 'Create account' }).click();
    await editorPage.getByLabel('Display name').fill('Bob Editor');
    await editorPage.getByLabel('Email address').fill(editorEmail);
    await editorPage.getByLabel('Password').fill('CorrectHorse99!');
    await editorPage.getByRole('button', { name: 'Create account' }).click();

    const joinDialog = editorPage.getByRole('dialog');
    await expect(joinDialog).toBeVisible();
    await joinDialog.getByRole('button', { name: 'Accept & join workspace' }).click();
    await expect(editorPage.getByRole('heading', { name: workspaceName })).toBeVisible();

    await editorPage
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Documents' })
      .click();
    await editorPage.getByRole('button', { name: 'Open' }).first().click();

    const bobEditorSurface = editorPage.getByLabel('Document page editor');
    await expect(bobEditorSurface).toBeVisible();
    await expect(bobEditorSurface).toContainText('Hello from Alice on Page 1.', {
      timeout: 10_000,
    });

    // Bob types an edit; Alice receives it in real time
    await bobEditorSurface.click();
    await editorPage.keyboard.press('Enter');
    await bobEditorSurface.type('Bob joined in real time.');

    await expect(editorSurface).toContainText('Bob joined in real time.', { timeout: 10_000 });

    // DEC-001 UndoManager hydration guard: Alice leaves & reopens cached document; Ctrl+Z must not undo hydrated content
    await ownerPage.getByRole('button', { name: 'Documents' }).first().click();
    await expect(ownerPage.getByRole('heading', { name: 'Documents' })).toBeVisible();
    await ownerPage.getByRole('button', { name: 'Open' }).first().click();
    await expect(editorSurface).toContainText('Hello from Alice on Page 1.', { timeout: 10_000 });
    await expect(ownerPage.getByRole('button', { name: 'Undo' })).toBeDisabled();
    await editorSurface.click();
    await ownerPage.keyboard.press('Control+z');
    await expect(editorSurface).toContainText('Hello from Alice on Page 1.');

    await editorContext.close();
    await ownerContext.close();
  });

  test('enforces Viewer read-only mode inside DocumentEditorView', async ({ browser }) => {
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const ownerEmail = `viewer-doc-owner-${unique}@synapse.test`;
    const viewerEmail = `viewer-doc-user-${unique}@synapse.test`;
    const workspaceName = `Viewer Doc WS ${unique}`;

    const ownerContext = await browser.newContext();
    const ownerPage = await ownerContext.newPage();
    await ownerPage.goto('/');
    await ownerPage.getByRole('tab', { name: 'Create account' }).click();
    await ownerPage.getByLabel('Display name').fill('Owner User');
    await ownerPage.getByLabel('Email address').fill(ownerEmail);
    await ownerPage.getByLabel('Password').fill('CorrectHorse99!');
    await ownerPage.getByRole('button', { name: 'Create account' }).click();

    await ownerPage.getByRole('button', { name: 'Create workspace' }).click();
    const createWsDialog = ownerPage.getByRole('dialog');
    await createWsDialog.getByLabel('Workspace name').fill(workspaceName);
    await createWsDialog.getByRole('button', { name: 'Create workspace' }).click();
    await expect(ownerPage.getByRole('heading', { name: workspaceName })).toBeVisible();

    await ownerPage.getByRole('button', { name: 'Members & Invites' }).click();
    await ownerPage.getByLabel('Role', { exact: true }).selectOption('viewer');
    await ownerPage.getByRole('button', { name: 'Generate invite' }).click();
    await ownerPage.getByRole('button', { name: 'Reveal invite code' }).first().click();
    const inviteCodeCell = ownerPage.locator('td.font-mono', { hasText: /^syn_/ }).first();
    await expect(inviteCodeCell).toBeVisible();
    const inviteCode = (await inviteCodeCell.innerText()).trim();

    await ownerPage.getByRole('button', { name: 'Documents', exact: true }).click();
    await ownerPage.getByRole('button', { name: 'New Document' }).click();
    await ownerPage.getByLabel('Document title').fill('ReadOnly Memo');
    await ownerPage.getByRole('button', { name: 'Create & Open' }).click();
    const ownerSurface = ownerPage.getByLabel('Document page editor');
    await expect(ownerSurface).toBeVisible();
    await ownerSurface.click();
    await ownerSurface.type('Published read-only content.');
    await ownerPage.getByRole('button', { name: 'New Page' }).click();
    await ownerPage.getByRole('button', { name: 'Soft-delete Page 2' }).click();

    // Viewer joins and opens the document
    const viewerContext = await browser.newContext();
    const viewerPage = await viewerContext.newPage();
    await viewerPage.goto(`/?invite=${encodeURIComponent(inviteCode)}`);
    await viewerPage.getByRole('tab', { name: 'Create account' }).click();
    await viewerPage.getByLabel('Display name').fill('Viewer User');
    await viewerPage.getByLabel('Email address').fill(viewerEmail);
    await viewerPage.getByLabel('Password').fill('CorrectHorse99!');
    await viewerPage.getByRole('button', { name: 'Create account' }).click();

    const joinDialog = viewerPage.getByRole('dialog');
    await expect(joinDialog).toBeVisible();
    await joinDialog.getByRole('button', { name: 'Accept & join workspace' }).click();
    await expect(viewerPage.getByRole('heading', { name: workspaceName })).toBeVisible();

    await viewerPage
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Documents' })
      .click();
    await viewerPage.getByRole('button', { name: 'View', exact: true }).first().click();

    await expect(viewerPage.getByText('Viewer · Read-only')).toBeVisible();
    await expect(viewerPage.getByRole('toolbar', { name: 'Text formatting' })).toHaveCount(0);
    await expect(viewerPage.getByRole('button', { name: 'New Page' })).toHaveCount(0);

    const viewerSurface = viewerPage.getByLabel('Document page editor');
    await expect(viewerSurface).toContainText('Published read-only content.', { timeout: 10_000 });
    await expect(viewerSurface).toHaveAttribute('contenteditable', 'false');

    await viewerPage.getByRole('button', { name: /Deleted Pages \(1\)/ }).click();
    await expect(viewerPage.getByRole('button', { name: 'Restore Page 2' })).toBeDisabled();

    await viewerContext.close();
    await ownerContext.close();
  });
});
