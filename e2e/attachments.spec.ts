import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { backupType } from '../src/shared/data';
import { withDatabase } from './register';
import { expect, test } from './test';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

async function openFirst(page: Page, url: string) {
  await page.goto(`${url}/transactions`);
  await page.getByRole('treegrid', { name: 'Transactions' }).focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Attach files…' })).toBeVisible();
  return dialog;
}

test('a file is attached by keyboard, downloaded, restored from a backup and deleted', async ({
  page,
  freshApp,
}) => {
  let dialog = await openFirst(page, freshApp.url);
  const attach = dialog.getByRole('button', { name: 'Attach files…' });
  const chooser = page.waitForEvent('filechooser');
  await attach.press('Enter');
  await (await chooser).setFiles({ name: 'Reçu 1.png', mimeType: 'image/png', buffer: png });
  const link = dialog.getByRole('link', { name: 'Reçu 1.png' });
  await expect(link).toBeVisible();
  await expect(attach).toBeFocused();

  const [download] = await Promise.all([page.waitForEvent('download'), link.press('Enter')]);
  expect(download.suggestedFilename()).toBe('Reçu 1.png');
  expect(readFileSync(await download.path())).toEqual(png);
  // The page is still there, and nothing of the form was changed.
  await expect(dialog).toBeVisible();

  const backup = await (await page.request.get(`${freshApp.url}/api/data/backup`)).body();
  await dialog.getByRole('button', { name: 'Delete Reçu 1.png…' }).press('Enter');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete file' }).press('Enter');
  await expect(link).toHaveCount(0);
  await expect(attach).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.goto(`${freshApp.url}/settings/data`);
  await page
    .getByLabel('Backup file')
    .setInputFiles({ name: 'backup.tar.gz', mimeType: 'application/gzip', buffer: backup });
  const question = page.getByRole('alertdialog');
  await expect(question).toContainText('with 1 attached file.');
  await question.getByRole('textbox').fill('replace');
  await page.keyboard.press('Enter');
  await expect(page.getByText(/were just restored/)).toBeVisible();
  dialog = await openFirst(page, freshApp.url);
  await expect(dialog.getByRole('link', { name: 'Reçu 1.png' })).toBeVisible();
  const width = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
  expect(await width()).toBeLessThanOrEqual(0);
});

test('no file is attached to the records that are restored while it waits', async ({
  page,
  freshApp,
  context,
}) => {
  const { url, databasePath } = freshApp;
  await page.goto(url);
  const backup = await (await page.request.get(`${url}/api/data/backup`)).body();
  const other = await context.newPage();
  const dialog = await openFirst(other, url);
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  await other.route('**/api/attachments?*', async (route) => {
    if (route.request().method() === 'POST') await held;
    await route.continue();
  });
  const files = ['One.png', 'Two.png', 'Three.png'];
  await dialog
    .getByLabel('Files to attach')
    .setInputFiles(files.map((name) => ({ name, mimeType: 'image/png', buffer: png })));
  await expect(dialog.getByRole('button', { name: 'Attaching 3 files…' })).toBeVisible();

  const checked = await page.request.post(`${url}/api/data/restore`, {
    headers: { 'content-type': backupType },
    data: backup,
  });
  const { id } = await checked.json();
  expect((await page.request.post(`${url}/api/data/restore/${id}`)).ok()).toBe(true);
  release();
  await expect(other.getByText(/were just restored/)).toBeVisible();
  await expect(other.getByText(/^Three\.png: Other records were restored/)).toBeAttached();
  const count = withDatabase(databasePath, (db) =>
    db.$client.prepare('select count(*) as count from attachments').get(),
  );
  expect(count).toEqual({ count: 0 });
});

test('a page that calls itself an image is refused', async ({ page, freshApp, consoleErrors }) => {
  const dialog = await openFirst(page, freshApp.url);
  await dialog.getByLabel('Files to attach').setInputFiles({
    name: 'photo.png',
    mimeType: 'image/png',
    buffer: Buffer.from('<!doctype html><script>alert(1)</script>'),
  });
  await expect(dialog.getByRole('alert')).toHaveText(/^photo\.png: Only PDF files and images/);
  await expect(dialog.getByRole('link')).toHaveCount(0);
  expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('a status of 422')]);
});

test('the register marks what has files, and finds it', async ({ page, freshApp }) => {
  let dialog = await openFirst(page, freshApp.url);
  const heights = () =>
    page
      .locator('[role=treegrid] tr')
      .evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
  const before = await heights();
  expect(before.length).toBeGreaterThan(5);
  const file = (name: string) => ({ name, mimeType: 'image/png', buffer: png });
  await dialog.getByLabel('Files to attach').setInputFiles([file('One.png'), file('Two.png')]);
  await expect(dialog.getByRole('link', { name: 'Two.png' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  const register = page.getByRole('treegrid', { name: 'Transactions' });
  const mark = page.getByRole('img', { name: /files?$/ });
  const marks = register.locator(mark);
  await expect(marks).toHaveCount(1);
  await expect(marks).toHaveAccessibleName('2 files');
  const marked = register.getByRole('row').filter({ has: mark });
  expect(await heights()).toEqual(before);

  await page.getByRole('combobox', { name: 'Search transactions' }).fill('has:file');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/files=yes/);
  await expect(page.getByRole('group', { name: 'Active filters' })).toContainText('With files');
  // The heading of the columns and that of the month are rows too.
  await expect(register.getByRole('row')).not.toHaveCount(before.length);
  await expect(marked).toHaveCount(1);

  // The form stays open although its row leaves the list with the last file.
  await marked.click();
  dialog = page.getByRole('dialog');
  for (const name of ['One.png', 'Two.png']) {
    await dialog.getByRole('button', { name: `Delete ${name}…` }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete file' }).click();
    await expect(dialog.getByRole('link', { name })).toHaveCount(0);
  }
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(marks).toHaveCount(0);
});
