import { expect, test } from '@playwright/test';

test.describe('SYNAPSE Phase 6: Synchronization & Edit-vs-Delete Conflict Recovery', () => {
  test('detects offline edit-vs-delete conflict and resolves via 3-option Owner modal (DEC-001, DEC-002)', async ({
    browser,
  }) => {
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const ownerEmail = `p6-owner-${unique}@synapse.test`;
    const editorEmail = `p6-editor-${unique}@synapse.test`;
    const workspaceName = `Phase 6 Conflict WS ${unique}`;
    const docTitle = `Conflict Spec ${unique}`;

    // 1. Owner registers, creates workspace, generates Editor invite, creates 2-page document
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

    await ownerPage.getByRole('button', { name: 'Documents', exact: true }).click();
    await ownerPage.getByRole('button', { name: 'New Document' }).click();
    await ownerPage.getByLabel('Document title').fill(docTitle);
    await ownerPage.getByRole('button', { name: 'Create & Open' }).click();

    await expect(ownerPage.getByLabel('Document page editor')).toBeVisible();
    await ownerPage.getByRole('button', { name: 'New Page' }).click();
    await expect(ownerPage.getByLabel('Page title')).toHaveValue('Page 2');
    await ownerPage.getByLabel('Document page editor').click();
    await ownerPage.getByLabel('Document page editor').type('Baseline on Page 2.');
    await expect(ownerPage.getByRole('status')).toContainText('Synchronized', { timeout: 10_000 });

    // 2. Editor joins workspace and opens the same document, selecting Page 2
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

    const page2Button = editorPage
      .getByRole('complementary', { name: 'Document pages' })
      .getByRole('button', { name: 'Page 2', exact: true });
    await expect(page2Button).toBeVisible({ timeout: 10_000 });
    await page2Button.click();
    await expect(editorPage.getByLabel('Document page editor')).toContainText(
      'Baseline on Page 2.',
    );
    await expect(editorPage.getByRole('status')).toContainText('Synchronized', { timeout: 10_000 });

    // 3. Editor goes offline and edits Page 2
    await editorContext.setOffline(true);
    await editorPage.getByLabel('Document page editor').click();
    await editorPage.keyboard.press('Enter');
    await editorPage.getByLabel('Document page editor').type('Concurrent offline edit on Page 2.');
    await expect(editorPage.getByRole('status')).toContainText('Offline (unsynced local changes)', {
      timeout: 5_000,
    });

    // 4. While Editor is offline, Owner soft-deletes Page 2
    await ownerPage.getByRole('button', { name: 'Soft-delete Page 2' }).click();
    await expect(ownerPage.getByText('Deleted Pages (1)')).toBeVisible();
    await expect(ownerPage.getByRole('status')).toContainText('Synchronized', { timeout: 10_000 });

    // 5. Editor reconnects -> server_persisted ack arrives -> conflict detected & flagged
    await editorContext.setOffline(false);
    await expect(editorPage.getByRole('status')).toContainText('Synchronized', { timeout: 15_000 });
    await expect(editorPage.getByRole('alert')).toContainText(
      'Edit-vs-delete conflict detected on "Page 2"',
      { timeout: 10_000 },
    );

    // 6. Owner sees the Edit-vs-Delete Conflict Banner and opens 3-Option Resolution Modal
    await expect(ownerPage.getByRole('alert')).toContainText(
      'Edit-vs-delete conflict detected on "Page 2"',
      { timeout: 10_000 },
    );
    await ownerPage.getByRole('button', { name: /Resolve Conflict/i }).click();

    const modal = ownerPage.getByRole('dialog');
    await expect(modal).toBeVisible();
    await expect(modal).toContainText('Resolve Edit-vs-Delete Conflict');
    await expect(modal).toContainText('Concurrent offline edit on Page 2.');
    await expect(modal.getByRole('button', { name: 'Restore Page' })).toBeVisible();
    await expect(modal.getByRole('button', { name: 'Restore as New Page' })).toBeVisible();
    await expect(
      modal.getByRole('button', { name: 'Keep Deleted & Save in History' }),
    ).toBeVisible();

    // 7. Owner resolves via "Restore as New Page"
    await modal.getByRole('button', { name: 'Restore as New Page' }).click();
    await expect(modal).toBeHidden();
    await expect(ownerPage.getByLabel('Page title')).toHaveValue('Page 2 (Recovered)');
    await expect(ownerPage.getByLabel('Document page editor')).toContainText(
      'Concurrent offline edit on Page 2.',
    );
    await expect(ownerPage.getByText('Deleted Pages (1)')).toBeVisible();
    await expect(ownerPage.getByRole('status')).toContainText('Synchronized', { timeout: 10_000 });

    // 8. Exercise "Restore Page" on a second conflict (Page 2 (Recovered))
    await editorPage
      .getByRole('complementary', { name: 'Document pages' })
      .getByRole('button', { name: 'Page 2 (Recovered)', exact: true })
      .click();
    await expect(editorPage.getByLabel('Document page editor')).toContainText(
      'Concurrent offline edit on Page 2.',
      { timeout: 10_000 },
    );
    await editorContext.setOffline(true);
    await editorPage.getByLabel('Document page editor').click();
    await editorPage.keyboard.press('Enter');
    await editorPage.getByLabel('Document page editor').type('Second offline edit.');
    await expect(editorPage.getByRole('status')).toContainText('Offline (unsynced local changes)', {
      timeout: 5_000,
    });

    await ownerPage.getByRole('button', { name: 'Soft-delete Page 2 (Recovered)' }).click();
    await expect(ownerPage.getByText('Deleted Pages (2)')).toBeVisible();

    await editorContext.setOffline(false);
    await expect(editorPage.getByRole('status')).toContainText('Synchronized', { timeout: 15_000 });
    await expect(ownerPage.getByRole('alert')).toContainText('Page 2 (Recovered)', {
      timeout: 10_000,
    });
    await ownerPage.getByRole('button', { name: /Resolve Conflict/i }).click();
    const modal2 = ownerPage.getByRole('dialog');
    await expect(modal2).toBeVisible();
    await modal2.getByRole('button', { name: 'Restore Page' }).click();
    await expect(modal2).toBeHidden();
    await expect(ownerPage.getByLabel('Page title')).toHaveValue('Page 2 (Recovered)');
    await expect(ownerPage.getByLabel('Document page editor')).toContainText(
      'Second offline edit.',
    );
    await expect(ownerPage.getByText('Deleted Pages (1)')).toBeVisible();

    // 9. Exercise "Keep Deleted & Save in History" on a third conflict
    await editorPage
      .getByRole('complementary', { name: 'Document pages' })
      .getByRole('button', { name: 'Page 2 (Recovered)', exact: true })
      .click();
    await expect(editorPage.getByLabel('Document page editor')).toContainText(
      'Second offline edit.',
      {
        timeout: 10_000,
      },
    );
    await editorContext.setOffline(true);
    await editorPage.getByLabel('Document page editor').click();
    await editorPage.keyboard.press('Enter');
    await editorPage.getByLabel('Document page editor').type('Third offline edit.');
    await expect(editorPage.getByRole('status')).toContainText('Offline (unsynced local changes)', {
      timeout: 5_000,
    });

    await ownerPage.getByRole('button', { name: 'Soft-delete Page 2 (Recovered)' }).click();
    await expect(ownerPage.getByText('Deleted Pages (2)')).toBeVisible();

    await editorContext.setOffline(false);
    await expect(editorPage.getByRole('status')).toContainText('Synchronized', { timeout: 15_000 });
    await expect(ownerPage.getByRole('alert')).toContainText('Page 2 (Recovered)', {
      timeout: 10_000,
    });
    await ownerPage.getByRole('button', { name: /Resolve Conflict/i }).click();
    const modal3 = ownerPage.getByRole('dialog');
    await expect(modal3).toBeVisible();
    await modal3.getByRole('button', { name: 'Keep Deleted & Save in History' }).click();
    await expect(modal3).toBeHidden();
    await expect(ownerPage.getByRole('alert')).toHaveCount(0);
    await expect(ownerPage.getByText('Deleted Pages (2)')).toBeVisible();
    await expect(ownerPage.getByRole('status')).toContainText('Synchronized', { timeout: 10_000 });

    await editorContext.close();
    await ownerContext.close();
  });
});
