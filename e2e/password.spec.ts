import { execFileSync } from 'node:child_process';
import type { Page } from '@playwright/test';
import { expect, test } from './test';

const password = 'four plain grey stones';

const signIn = async (page: Page, given: string) => {
  await page.getByLabel('Password').fill(given);
  await page.getByRole('button', { name: 'Sign in' }).click();
};

test('the sign-in page gives way once the password is taken away elsewhere', async ({
  page,
  browser,
  freshApp,
}) => {
  const data = { next: password };
  const set = await page.request.put(`${freshApp.url}/api/access/password`, { data });
  expect(set.status()).toBe(204);
  const context = await browser.newContext();
  await context.clock.install();
  const [waiting, typing] = [await context.newPage(), await context.newPage()];
  for (const stranger of [waiting, typing]) {
    await stranger.goto(`${freshApp.url}/transactions`);
    await expect(stranger.getByRole('button', { name: 'Sign in' })).toBeVisible();
  }
  const removed = await page.request.post(`${freshApp.url}/api/access/password/remove`, {
    data: { current: password },
  });
  expect(removed.status()).toBe(204);

  await signIn(typing, 'anything');
  await expect(typing.getByRole('heading', { name: 'Transactions' })).toBeVisible();
  await context.clock.fastForward(15_000);
  await expect(waiting.getByRole('heading', { name: 'Transactions' })).toBeVisible();
  await context.close();
});

test('a wait after five wrong passwords is told and counted down', async ({
  page,
  browser,
  freshApp,
}) => {
  const data = { next: password };
  await page.request.put(`${freshApp.url}/api/access/password`, { data });
  const context = await browser.newContext();
  await context.clock.install();
  const stranger = await context.newPage();
  await stranger.goto(freshApp.url);
  for (let count = 1; count < 5; count += 1) {
    const answer = stranger.waitForResponse('**/api/access/login');
    await signIn(stranger, `wrong words ${count}`);
    expect((await answer).status()).toBe(422);
    await expect(stranger.getByRole('alert')).toHaveText('That is not the password');
  }
  await signIn(stranger, 'wrong words 5');
  const counting = (seconds: RegExp) => stranger.getByRole('button', { name: seconds });
  await expect(counting(/^Try again in (30|2\d) seconds$/)).toBeDisabled();
  await expect(stranger.getByRole('alert')).toContainText('you have to wait');
  await context.clock.fastForward(20_000);
  await expect(counting(/^Try again in (10|\d) seconds?$/)).toBeVisible();
  await context.clock.fastForward(11_000);
  await expect(stranger.getByText('You can try again now.')).toBeVisible();

  // Only the clock of the browser went on. It is the server that decides, also about the right one.
  const early = stranger.waitForResponse('**/api/access/login');
  await signIn(stranger, password);
  expect((await early).status()).toBe(429);
  await expect(counting(/^Try again in \d+ seconds?$/)).toBeDisabled();
  await context.close();
});

test('whoever is signed out never sees the app around a page, and one signs out from any page', async ({
  page,
  browser,
  freshApp,
}) => {
  const data = { next: password };
  await page.request.put(`${freshApp.url}/api/access/password`, { data });
  const context = await browser.newContext({ viewport: page.viewportSize() });
  await context.addInitScript(() => {
    const titles: string[] = [];
    Object.assign(window, { titles });
    const look = () => {
      if (document.title !== titles.at(-1)) titles.push(document.title);
      if (document.querySelector('nav')) titles.push('a menu');
    };
    new MutationObserver(look).observe(document, { childList: true, subtree: true });
  });
  const stranger = await context.newPage();
  await stranger.goto(`${freshApp.url}/accounts`);
  await expect(stranger.getByRole('button', { name: 'Sign in' })).toBeVisible();
  const titles = await stranger.evaluate(() => (window as unknown as { titles: string[] }).titles);
  expect(titles.filter(Boolean)).toEqual(['Open Fin', 'Sign in – Open Fin']);

  await signIn(stranger, password);
  await expect(stranger.getByRole('heading', { name: 'Accounts', level: 1 })).toBeVisible();
  await expect(stranger.locator('main')).toBeFocused();

  // A change that ends only after signing out.
  const change = Promise.withResolvers<void>();
  await stranger.route('**/api/data/preferences', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    await change.promise;
    const error = { code: 'broken', message: 'Not today' };
    await route.fulfill({ status: 422, json: { error } });
  });
  await stranger.getByRole('button', { name: 'Hide amounts' }).click();
  const menu = stranger.getByRole('button', { name: 'Open menu' });
  if (await menu.isVisible()) await menu.click();
  await stranger.getByRole('button', { name: 'Sign out' }).click();
  await expect(stranger.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(stranger.getByRole('navigation')).toHaveCount(0);
  expect((await context.request.get(`${freshApp.url}/api/accounts`)).status()).toBe(401);

  const ended = stranger.waitForResponse('**/api/data/preferences');
  change.resolve();
  await ended;
  await stranger.waitForTimeout(500);
  await expect(stranger.getByText('Not today')).toHaveCount(0);
  await signIn(stranger, password);
  await expect(stranger.getByRole('heading', { name: 'Accounts', level: 1 })).toBeVisible();
  await stranger.waitForTimeout(500);
  await expect(stranger.getByText('Not today')).toHaveCount(0);
  await context.close();
});

test('a password keeps everyone out who does not know it', async ({
  page,
  browser,
  freshApp,
  consoleErrors,
}) => {
  await page.goto(`${freshApp.url}/settings/password`);
  await page.getByLabel('New password', { exact: true }).fill(password);
  await page.getByLabel('New password again').fill(password);
  await page.getByRole('button', { name: 'Set password' }).click();
  await expect(page.getByText('This browser is signed in')).toBeVisible();
  const [cookie] = await page.context().cookies(`${freshApp.url}/api`);
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/api' });

  await test.step('another browser sees nothing, and gets in with the password', async () => {
    const context = await browser.newContext();
    const stranger = await context.newPage();
    await stranger.goto(`${freshApp.url}/transactions`);
    await expect(stranger.getByRole('heading', { name: 'Open Fin' })).toBeVisible();
    await expect(stranger.getByRole('navigation')).toHaveCount(0);
    expect((await context.request.get(`${freshApp.url}/api/data/backup`)).status()).toBe(401);
    await signIn(stranger, 'not the password');
    await expect(stranger.getByText('That is not the password')).toBeVisible();
    await signIn(stranger, password);
    await expect(stranger.getByRole('heading', { name: 'Transactions' })).toBeVisible();
    await stranger.reload();
    await expect(stranger.getByRole('heading', { name: 'Transactions' })).toBeVisible();
    await context.close();
  });

  await test.step('signing out hides the app here', async () => {
    await page.getByRole('main').getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('navigation')).toHaveCount(0);
  });

  await test.step('the command on the machine takes the password away', async () => {
    const said = execFileSync('pnpm', ['-s', 'reset-password'], {
      env: { ...process.env, OPENFIN_DB: freshApp.databasePath },
      encoding: 'utf8',
    });
    expect(said).toContain('is gone');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Set a password' })).toBeVisible();
  });
  // Only that a request was refused may be logged, by the browser itself.
  for (const error of consoleErrors.splice(0)) expect(error).toContain('a status of 401');
});

test('the keyboard goes on in the form that takes the place of the other one', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/settings/password`);
  const field = (label: string) => page.getByLabel(label, { exact: true });
  const heading = (name: string) => page.getByRole('heading', { name });
  await field('New password').fill(password);
  await field('New password again').fill(password);
  await page.keyboard.press('Enter');
  await expect(heading('Change the password')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(field('Current password')).toBeFocused();

  await page.getByRole('button', { name: 'Turn off the password' }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Turn off the password?' });
  await expect(dialog.getByLabel('Current password')).toBeFocused();
  await page.keyboard.type(password);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(heading('Set a password')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(field('New password')).toBeFocused();
});
