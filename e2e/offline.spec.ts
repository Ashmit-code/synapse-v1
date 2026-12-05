import { spawn, type ChildProcess } from 'node:child_process';
import { expect, test } from '@playwright/test';

async function waitForUrl(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

test.describe('SYNAPSE Phase 5: Offline-First Engine', () => {
  test('persists offline edits in IndexedDB, shows honest offline status, and syncs on reconnect', async ({
    browser,
  }) => {
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const ownerEmail = `offline-owner-${unique}@synapse.test`;
    const editorEmail = `offline-editor-${unique}@synapse.test`;
    const workspaceName = `Offline Sync WS ${unique}`;
    const docTitle = `Offline Memo ${unique}`;

    // 1. Owner registers, creates workspace, generates Editor invite, creates document
    const ownerContext = await browser.newContext();
    const ownerPage = await ownerContext.newPage();
    await ownerPage.goto('/');
    await ownerPage.getByRole('tab', { name: 'Create account' }).click();
    await ownerPage.getByLabel('Display name').fill('Alice Offline');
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

    const editorSurface = ownerPage.getByLabel('Document page editor');
    await expect(editorSurface).toBeVisible();
    await editorSurface.click();
    await editorSurface.type('Online baseline paragraph.');
    await expect(ownerPage.getByRole('status')).toContainText('Synchronized', { timeout: 10_000 });

    // 2. Disconnect owner network and verify offline editing & honest sync pill
    await ownerContext.setOffline(true);
    await ownerPage.keyboard.press('Enter');
    await editorSurface.type('Offline edit saved in IndexedDB.');

    await expect(ownerPage.getByRole('status')).toContainText('Offline (unsynced local changes)', {
      timeout: 5_000,
    });

    // 3. Navigate back to Documents list while offline -> cached doc is available, New Document disabled
    await ownerPage.getByRole('button', { name: 'Documents' }).first().click();
    await expect(
      ownerPage.getByText(/Offline mode — showing locally cached documents/i),
    ).toBeVisible();
    await expect(ownerPage.getByRole('button', { name: 'New Document' })).toBeDisabled();
    await expect(ownerPage.getByText(docTitle)).toBeVisible();

    // Reopen cached document while still offline -> offline edits remain intact
    await ownerPage.getByRole('button', { name: 'Open' }).first().click();
    await expect(editorSurface).toContainText('Offline edit saved in IndexedDB.', {
      timeout: 10_000,
    });
    await expect(ownerPage.getByRole('status')).toContainText('Offline (unsynced local changes)');

    // 4. Reconnect owner network -> changes synchronize to server
    await ownerContext.setOffline(false);
    await expect(ownerPage.getByRole('status')).toContainText('Synchronized', { timeout: 15_000 });

    // 5. Verify a second user joining & opening the doc receives the synced offline edit
    const editorContext = await browser.newContext();
    const editorPage = await editorContext.newPage();
    await editorPage.goto(`/?invite=${encodeURIComponent(inviteCode)}`);
    await editorPage.getByRole('tab', { name: 'Create account' }).click();
    await editorPage.getByLabel('Display name').fill('Bob Reconnect');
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
    await expect(editorPage.getByLabel('Document page editor')).toContainText(
      'Offline edit saved in IndexedDB.',
      { timeout: 10_000 },
    );

    // 6. Verify Profile -> Offline Storage section
    await ownerPage
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Profile', exact: true })
      .click();
    await expect(ownerPage.getByRole('heading', { name: 'Offline Storage' })).toBeVisible();
    await expect(
      ownerPage.getByRole('button', { name: 'Keep Offline Data Protected' }),
    ).toBeVisible();
    await expect(ownerPage.getByText('navigator.storage.persist()')).toHaveCount(0);

    await editorContext.close();
    await ownerContext.close();
  });

  test('supports true offline browser refresh via Workbox Service Worker precaching (DEC-004)', async ({
    browser,
  }) => {
    const previewProc: ChildProcess = spawn(
      process.platform === 'win32' ? 'npm.cmd' : 'npm',
      ['run', 'preview', '--workspace=@synapse/web'],
      {
        cwd: process.cwd(),
        stdio: 'ignore',
        shell: process.platform === 'win32',
      },
    );

    try {
      await waitForUrl('http://127.0.0.1:4173');

      const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const email = `pwa-offline-${unique}@synapse.test`;
      const workspaceName = `PWA Refresh WS ${unique}`;
      const docTitle = `PWA Cached Doc ${unique}`;

      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto('http://127.0.0.1:4173/');

      // Wait for Workbox Service Worker to activate and precache app shell
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
      });

      await page.getByRole('tab', { name: 'Create account' }).click();
      await page.getByLabel('Display name').fill('PWA Tester');
      await page.getByLabel('Email address').fill(email);
      await page.getByLabel('Password').fill('CorrectHorse99!');
      await page.getByRole('button', { name: 'Create account' }).click();

      await page.getByRole('button', { name: 'Create workspace' }).click();
      const createDialog = page.getByRole('dialog');
      await createDialog.getByLabel('Workspace name').fill(workspaceName);
      await createDialog.getByRole('button', { name: 'Create workspace' }).click();
      await expect(page.getByRole('heading', { name: workspaceName })).toBeVisible();

      await page
        .getByRole('navigation', { name: 'Workspace navigation' })
        .getByRole('button', { name: 'Documents' })
        .click();
      await page.getByRole('button', { name: 'New Document' }).click();
      await page.getByLabel('Document title').fill(docTitle);
      await page.getByRole('button', { name: 'Create & Open' }).click();

      const editorSurface = page.getByLabel('Document page editor');
      await expect(editorSurface).toBeVisible();
      await editorSurface.click();
      await editorSurface.type('Precached before offline refresh.');
      await expect(editorSurface).toContainText('Precached before offline refresh.');
      await expect(page.getByRole('status')).toContainText('Synchronized', { timeout: 10_000 });
      // Allow y-indexeddb async IDB transactions to commit before browser reload
      await page.waitForTimeout(400);

      // Go completely offline and perform a real browser reload
      await context.setOffline(true);
      await page.reload({ waitUntil: 'domcontentloaded' });

      // App shell loads from Workbox precache; profile & workspace restore from IndexedDB
      await expect(page.getByRole('heading', { name: workspaceName })).toBeVisible({
        timeout: 15_000,
      });

      await page
        .getByRole('navigation', { name: 'Workspace navigation' })
        .getByRole('button', { name: 'Documents' })
        .click();
      await expect(page.getByText(docTitle)).toBeVisible();
      await page.getByRole('button', { name: 'Open' }).first().click();
      await expect(page.getByLabel('Document page editor')).toContainText(
        'Precached before offline refresh.',
        { timeout: 10_000 },
      );

      // Edit while offline after refresh, then reconnect
      await page.getByLabel('Document page editor').click();
      await page.keyboard.press('Enter');
      await page.getByLabel('Document page editor').type('Edited after offline refresh.');
      await expect(page.getByRole('status')).toContainText('Offline (unsynced local changes)');

      await context.setOffline(false);
      await expect(page.getByRole('status')).toContainText('Synchronized', { timeout: 15_000 });

      await context.close();
    } finally {
      previewProc.kill();
    }
  });

  test('preserves rejected offline edits as a downloadable conflict copy when write permission is revoked offline (DEC-008)', async ({
    browser,
  }) => {
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const ownerEmail = `revoke-owner-${unique}@synapse.test`;
    const editorEmail = `revoke-editor-${unique}@synapse.test`;
    const workspaceName = `Revoke WS ${unique}`;
    const docTitle = `Revoke Conflict Doc ${unique}`;

    // 1. Owner registers, creates workspace, generates Editor invite, creates document
    const ownerContext = await browser.newContext();
    const ownerPage = await ownerContext.newPage();
    await ownerPage.goto('/');
    await ownerPage.getByRole('tab', { name: 'Create account' }).click();
    await ownerPage.getByLabel('Display name').fill('Owner Revoker');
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

    await ownerPage
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Documents' })
      .click();
    await ownerPage.getByRole('button', { name: 'New Document' }).click();
    await ownerPage.getByLabel('Document title').fill(docTitle);
    await ownerPage.getByRole('button', { name: 'Create & Open' }).click();
    await expect(ownerPage.getByLabel('Document page editor')).toBeVisible();

    // 2. Editor joins workspace and opens the document
    const editorContext = await browser.newContext();
    const editorPage = await editorContext.newPage();
    await editorPage.goto(`/?invite=${encodeURIComponent(inviteCode)}`);
    await editorPage.getByRole('tab', { name: 'Create account' }).click();
    await editorPage.getByLabel('Display name').fill('Bob Downgraded');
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

    const editorSurface = editorPage.getByLabel('Document page editor');
    await expect(editorSurface).toBeVisible();
    await expect(editorPage.getByRole('status')).toContainText('Synchronized', { timeout: 10_000 });

    // 3. Editor goes offline and makes local edits
    await editorContext.setOffline(true);
    await editorSurface.click();
    await editorSurface.type('Offline edits before role revocation.');
    await expect(editorPage.getByRole('status')).toContainText('Offline (unsynced local changes)');

    // 4. Owner downgrades Bob Downgraded from Editor to Viewer while Bob is offline
    await ownerPage
      .getByRole('navigation', { name: 'Workspace navigation' })
      .getByRole('button', { name: 'Members & Invites' })
      .click();
    await ownerPage.getByLabel('Role for Bob Downgraded').selectOption('viewer');
    await expect(ownerPage.getByLabel('Role for Bob Downgraded')).toHaveValue('viewer');

    // 5. Editor reconnects -> server rejects write scope, client preserves conflict copy
    await editorContext.setOffline(false);
    await expect(editorPage.getByRole('status')).toContainText('Sync Conflict', {
      timeout: 15_000,
    });
    await expect(
      editorPage.getByText('Offline edits preserved as a local conflict copy'),
    ).toBeVisible();

    // Verify downloadable conflict copy JSON
    const [download] = await Promise.all([
      editorPage.waitForEvent('download'),
      editorPage.getByRole('button', { name: 'Download Conflict Copy' }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^synapse-conflict-copy-.*\.json$/);

    await editorContext.close();
    await ownerContext.close();
  });
});
