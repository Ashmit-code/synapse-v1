import { expect, test } from '@playwright/test';

test.describe('SYNAPSE Phase 3: Auth & Workspace Management', () => {
  test('registers user, creates workspace, generates invite, and navigates shell', async ({
    page,
    request,
  }) => {
    // 1. Verify backend /api/health directly
    const healthRes = await request.get('http://127.0.0.1:4000/api/health');
    expect(healthRes.ok()).toBe(true);
    const healthBody = (await healthRes.json()) as {
      status: string;
      database: { status: string };
      collaboration: { path: string };
    };
    expect(healthBody.status).toBe('ok');
    expect(healthBody.database.status).toBe('connected');
    expect(healthBody.collaboration.path).toBe('/collaboration');

    // 2. Load AuthScreen and register a new user
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const email = `e2e-${unique}@synapse.test`;
    const workspaceName = `E2E Workspace ${unique}`;

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();

    await page.getByRole('tab', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();

    await page.getByLabel('Display name').fill('E2E Tester');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password').fill('CorrectHorse99!');
    await page.getByRole('button', { name: 'Create account' }).click();

    // 3. Authenticated empty workspace dashboard -> create workspace
    await expect(page.getByRole('heading', { name: 'Welcome to SYNAPSE' })).toBeVisible();
    await page.getByRole('button', { name: 'Create workspace' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Workspace name').fill(workspaceName);
    await dialog.getByLabel('Description (optional)').fill('Playwright Phase 3 workspace');
    await dialog.getByRole('button', { name: 'Create workspace' }).click();

    // 4. Verify workspace overview & sync pill
    await expect(page.getByRole('heading', { name: workspaceName })).toBeVisible();
    await expect(page.getByRole('status')).toContainText('Synchronized');

    // 5. Navigate to Members & Invites and generate an expiring invite
    await page.getByRole('button', { name: 'Members & Invites' }).click();
    await expect(page.getByRole('heading', { name: 'Members & Invites' })).toBeVisible();
    await page.getByRole('button', { name: 'Generate invite' }).click();
    await expect(page.getByLabel('Masked invite code')).toBeVisible();
    await page.getByRole('button', { name: 'Reveal invite code' }).first().click();
    await expect(page.locator('td.font-mono', { hasText: /^syn_/ })).toBeVisible();

    // 6. Navigate to Profile and sign out
    await page.getByRole('button', { name: 'Profile', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Profile & Security' })).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).first().click();

    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  });

  test('allows a second user to accept a viewer invite link and enforces read-only UI', async ({
    browser,
  }) => {
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const ownerEmail = `e2e-owner-${unique}@synapse.test`;
    const viewerEmail = `e2e-viewer-${unique}@synapse.test`;
    const workspaceName = `Shared ${unique}`;

    // Owner context: register, create workspace, generate single_use viewer invite
    const ownerContext = await browser.newContext();
    const ownerPage = await ownerContext.newPage();
    await ownerPage.goto('/');
    await ownerPage.getByRole('tab', { name: 'Create account' }).click();
    await ownerPage.getByLabel('Display name').fill('Owner E2E');
    await ownerPage.getByLabel('Email address').fill(ownerEmail);
    await ownerPage.getByLabel('Password').fill('CorrectHorse99!');
    await ownerPage.getByRole('button', { name: 'Create account' }).click();

    await ownerPage.getByRole('button', { name: 'Create workspace' }).click();
    const createDialog = ownerPage.getByRole('dialog');
    await createDialog.getByLabel('Workspace name').fill(workspaceName);
    await createDialog.getByRole('button', { name: 'Create workspace' }).click();
    await expect(ownerPage.getByRole('heading', { name: workspaceName })).toBeVisible();

    await ownerPage.getByRole('button', { name: 'Members & Invites' }).click();
    await ownerPage.getByLabel('Role', { exact: true }).selectOption('viewer');
    await ownerPage.getByLabel('Expiration').selectOption('single_use');
    await ownerPage.getByRole('button', { name: 'Generate invite' }).click();
    await ownerPage.getByRole('button', { name: 'Reveal invite code' }).first().click();

    const inviteCodeCell = ownerPage.locator('td.font-mono', { hasText: /^syn_/ }).first();
    await expect(inviteCodeCell).toBeVisible();
    const inviteCode = (await inviteCodeCell.innerText()).trim();
    await ownerContext.close();

    // Viewer context: open /?invite=<code>, register, accept invite, verify read-only UI
    const viewerContext = await browser.newContext();
    const viewerPage = await viewerContext.newPage();
    await viewerPage.goto(`/?invite=${encodeURIComponent(inviteCode)}`);
    await expect(viewerPage.getByText(inviteCode)).toBeVisible();

    await viewerPage.getByRole('tab', { name: 'Create account' }).click();
    await viewerPage.getByLabel('Display name').fill('Viewer E2E');
    await viewerPage.getByLabel('Email address').fill(viewerEmail);
    await viewerPage.getByLabel('Password').fill('CorrectHorse99!');
    await viewerPage.getByRole('button', { name: 'Create account' }).click();

    const joinDialog = viewerPage.getByRole('dialog');
    await expect(joinDialog).toBeVisible();
    await expect(joinDialog.getByText(workspaceName)).toBeVisible();
    await joinDialog.getByRole('button', { name: 'Accept & join workspace' }).click();

    await expect(viewerPage.getByRole('heading', { name: workspaceName })).toBeVisible();
    await expect(
      viewerPage.getByRole('main').getByRole('button', { name: 'Documents' }),
    ).toBeEnabled();
    await expect(
      viewerPage.getByRole('main').getByRole('button', { name: 'Whiteboards' }),
    ).toBeEnabled();

    await viewerPage.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(
      viewerPage.getByText('Read-only workspace configuration. Only Owners can modify settings.'),
    ).toBeVisible();
    await expect(viewerPage.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
    await expect(viewerPage.getByRole('button', { name: 'Delete workspace' })).toHaveCount(0);
    await viewerContext.close();
  });
});
