import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { expect, test } from './test';

async function addTag(page: Page, name: string) {
  const { ok } = await page.evaluate(
    (name) =>
      fetch('/api/tags', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      }).then(({ ok }) => ({ ok })),
    name,
  );
  expect(ok).toBe(true);
}
const confirm = async (page: Page) => {
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('button', { name: 'Replace my records' })).toBeDisabled();
  await dialog.getByRole('textbox').fill('Replace');
  await page.keyboard.press('Enter');
  await expect(page.getByText(/were just restored/)).toBeVisible();
  await expect(page.getByText(/^The restore was done/)).toBeVisible();
  await expect(dialog).toHaveCount(0);
};

test('a backup brings the old records back on every open page, and one can go back again', async ({
  page,
  freshApp,
  context,
}) => {
  await page.goto(`${freshApp.url}/settings/data`);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Download a backup' }).press('Enter'),
  ]);
  expect(download.suggestedFilename()).toMatch(/^open-fin-backup-\d{4}-\d\d-\d\d\.tar\.gz$/);
  const file = await download.path();

  await addTag(page, 'Added later');
  const other = await context.newPage();
  await other.goto(`${freshApp.url}/settings/tags`);
  await expect(other.getByText('Added later')).toBeVisible();

  const button = page.getByRole('button', { name: 'Choose a backup…' });
  const choose = async () => {
    const chooser = page.waitForEvent('filechooser');
    await button.press('Enter');
    await (await chooser).setFiles(file);
    await expect(page.getByRole('alertdialog')).toContainText(
      /accounts and [\d,]+ transactions, from/,
    );
  };
  await choose();
  await page.keyboard.press('Escape');
  await expect(button).toBeFocused();
  await choose();
  await confirm(page);
  await expect(page.locator('main')).toBeFocused();

  // The other page finds out by itself, without a reload.
  await expect(other.getByText('Added later')).toHaveCount(0, { timeout: 25_000 });
  await expect(other.getByText(/were just restored/)).toBeVisible();

  await page.getByRole('button', { name: /^Go back to the records/ }).press('Enter');
  await confirm(page);

  const kept = page.getByRole('button', { name: /^Delete the records replaced/ });
  for (const left of [1, 0]) {
    await kept.first().press('Enter');
    await expect(page.getByRole('alertdialog')).toContainText(/Those replaced .* \([\d.]+ MB\)/);
    await page.keyboard.press('Escape');
    await expect(kept.first()).toBeFocused();
    await kept.first().press('Enter');
    await page.getByRole('button', { name: 'Delete them' }).press('Enter');
    await expect(kept).toHaveCount(left);
    const next = left
      ? page.getByRole('heading', { name: 'Replaced records', exact: true })
      : button;
    await expect(next).toBeFocused();
  }
  await page.goto(`${freshApp.url}/settings/tags`);
  await expect(page.getByText('Added later')).toBeVisible();
});

test('a file that is no backup is refused with a reason', async ({
  page,
  freshApp,
  consoleErrors,
}) => {
  await page.goto(`${freshApp.url}/settings/data`);
  await page
    .getByLabel('Backup file')
    .setInputFiles({ name: 'notes.db', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(page.getByRole('alert')).toHaveText(
    'Nothing was restored. This is not a backup of Open Fin',
  );
  // The browser itself logs that the server refused it.
  expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('422')]);
});

test('the exports have the records', async ({ page, freshApp }) => {
  await page.goto(`${freshApp.url}/settings/data`);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Everything, as JSON' }).click(),
  ]);
  const { format, tables } = JSON.parse(readFileSync(await download.path(), 'utf8'));
  expect(format).toBe('open-fin-export');
  expect(tables.transactions.length).toBeGreaterThan(100);
  const [csv] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Transactions, as CSV' }).click(),
  ]);
  expect(csv.suggestedFilename()).toMatch(/^transactions-.*\.csv$/);
  expect(readFileSync(await csv.path(), 'utf8').split('\n').length).toBeGreaterThan(100);
  const backup = await page.request.get(`${freshApp.url}/api/data/backup`);
  expect(gunzipSync(await backup.body()).includes('open-fin-backup')).toBe(true);
});

test('the week starts and new accounts are counted as the preferences say', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/settings/preferences`);
  const choose = async (field: string, option: string) => {
    await page.getByRole('combobox', { name: field }).press('Enter');
    await page.getByRole('option', { name: option }).click();
    await expect(page.getByRole('combobox', { name: field })).toContainText(option);
  };
  await choose('First day of the week', 'Monday');
  await choose('Default currency', 'US dollar');
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Default currency' })).toContainText('US dollar');

  await page.goto(`${freshApp.url}/accounts`);
  await page.getByRole('button', { name: 'Add account' }).first().click();
  const form = page.getByRole('dialog');
  await expect(form.getByRole('combobox', { name: 'Currency' })).toContainText('US dollar');
  await form.getByRole('button', { name: 'Open the calendar' }).first().click();
  await expect(page.getByRole('grid').locator('th').first()).toHaveAttribute(
    'aria-label',
    'Monday',
  );

  await page.goto(`${freshApp.url}/calendar?view=month`);
  // A phone lists the days without a grid of weeks.
  if ((page.viewportSize()?.width ?? 0) >= 640) {
    const headings = page.getByRole('grid').getByRole('columnheader');
    await expect(headings.first()).toHaveText('Mon');
    await expect(headings.last()).toHaveText('Sun');
  } else await expect(page.getByText(/^In and out in/)).toBeVisible();

  // Where there are several currencies, the chosen one leads.
  await page.goto(`${freshApp.url}/reports?date=recent-12-month`);
  await expect(page.getByRole('region', { name: /dollars$/ }).first()).toHaveAccessibleName(
    'US dollars',
  );
});
