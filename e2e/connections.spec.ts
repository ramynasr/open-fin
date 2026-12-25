import type { Page } from '@playwright/test';
import { expect, test } from './test';

const host = 'demo-bank.example';
const card = (page: Page) => page.getByRole('region', { name: host, exact: true });

/** Connects with a token, all with the keyboard. */
async function connect(page: Page, token: string) {
  await page.getByRole('button', { name: 'Connect a bank' }).press('Enter');
  const field = page.getByLabel('Setup token');
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('type', 'password');
  await page.keyboard.type(token);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(card(page)).toBeVisible();
}

async function chooseAccount(page: Page, remote: string, account: string) {
  await page.getByRole('button', { name: `Choose the account for ${remote}` }).press('Enter');
  const dialog = page.getByRole('dialog', { name: `Where does ${remote} go?` });
  await dialog.getByRole('combobox', { name: /^Account: / }).press('Enter');
  await expect(page.getByRole('combobox', { name: /^Search: / })).toBeFocused();
  await page.keyboard.type(account);
  await expect(page.getByRole('option', { name: account })).toHaveAttribute('data-highlighted');
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Save' }).press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(card(page).getByText(`Goes to ${account}`)).toBeVisible();
}

const sync = (page: Page) => card(page).getByRole('button', { name: 'Sync now' }).press('Enter');
const rowsOf = (page: Page, remote: string) =>
  card(page).getByRole('button', { name: new RegExp(`^(Check|See) \\d+ rows? of ${remote}$`) });
const countOf = async (page: Page, remote: string) =>
  Number.parseInt((await rowsOf(page, remote).innerText()).replace(/\D+/, ''), 10);

test.beforeEach(async ({ page, freshApp }) => {
  await page.goto(`${freshApp.url}/settings/connections`);
  // The demo data has a connection. Without it, the page says what a new one takes.
  await page.getByRole('button', { name: `Actions for ${host}` }).press('Enter');
  await page.getByRole('menuitem', { name: 'Delete…' }).press('Enter');
  const confirm = page.getByRole('alertdialog');
  await confirm.getByRole('button', { name: 'Delete connection' }).press('Enter');
  await expect(page.getByText('No bank is connected')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect a bank' })).toBeFocused();
});

test.afterEach(async ({ page }) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

test('two accounts sync, and a second sync brings only what is new', async ({ page }) => {
  await connect(page, 'demo');
  await expect(card(page).getByRole('button', { name: 'Sync now' })).toBeDisabled();
  await chooseAccount(page, 'Day to Day 4821', 'Everyday Chequing');
  await chooseAccount(page, 'US Dollars 7730', 'US Dollar Account');

  await sync(page);
  await expect(page.getByText(/^[\d,]+ new rows to look at$/)).toBeVisible();
  const first = await countOf(page, 'Day to Day 4821');
  const dollars = await countOf(page, 'US Dollars 7730');
  expect(first).toBeGreaterThan(10);
  expect(dollars).toBeGreaterThan(1);

  await rowsOf(page, 'Day to Day 4821').press('Enter');
  const panel = page.getByRole('dialog', { name: 'Day to Day 4821' });
  await expect(panel.getByText('Gentle Turnip Grocer').first()).toBeVisible();
  await expect(panel.getByRole('region', { name: 'Balance' })).toContainText('3,182.45');
  await panel.getByRole('button', { name: 'These are right' }).press('Enter');
  await expect(panel).toHaveCount(0);

  await sync(page);
  await expect(page.getByText('2 new rows to look at', { exact: true })).toBeVisible();
  // The message can be there just before the list has the new numbers.
  await expect.poll(() => countOf(page, 'Day to Day 4821')).toBe(first + 1);
  await expect.poll(() => countOf(page, 'US Dollars 7730')).toBe(dollars + 1);

  await card(page).getByText('History').click();
  const runs = card(page).getByRole('list', { name: 'Earlier syncs' }).getByRole('listitem');
  await expect(runs).toHaveCount(2);
  await expect(runs.first()).toContainText('2 rows waiting · 1 request');
});

test('a sync that fails says why, and can be tried again', async ({ page }) => {
  await connect(page, 'demo-failing');
  await chooseAccount(page, 'Day to Day 4821', 'Everyday Chequing');
  await sync(page);
  const alert = card(page).getByRole('alert');
  await expect(alert).toContainText('could not be reached');
  await expect(rowsOf(page, 'Day to Day 4821')).toHaveCount(0);

  await alert.getByRole('button', { name: 'Try again' }).press('Enter');
  await expect(alert).toHaveCount(0);
  await expect(card(page)).toBeFocused();
  await expect(rowsOf(page, 'Day to Day 4821')).toBeVisible();
});
