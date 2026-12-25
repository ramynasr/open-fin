import { execFileSync } from 'node:child_process';
import type { Page } from '@playwright/test';
import { expect, test } from './test';

const password = 'four plain grey stones';

const signIn = async (page: Page, given: string) => {
  await page.getByLabel('Password').fill(given);
  await page.getByRole('button', { name: 'Sign in' }).click();
};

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
    await page.getByRole('button', { name: 'Sign out' }).click();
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
