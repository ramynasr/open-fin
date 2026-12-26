import type { Page } from '@playwright/test';
import { closeDatabase, openDatabase } from '../src/db/client';
import { categories } from '../src/db/schema';
import { addAccount, addTransaction } from '../src/server/lib/testing';
import { addPeriods, periodOf, periodRange, today } from '../src/shared/dates';
import { filterToParams } from '../src/shared/filters';
import { formatMoney } from '../src/shared/money';
import { inCurrency, readLines, spent } from './ledger';
import { changeDatabase } from './register';
import { expect, test } from './test';

const thisMonth = periodOf(today(), 'month');
const months = Array.from({ length: 12 }, (_, index) => addPeriods(thisMonth, index - 11));
const cad = (amount: number) => formatMoney(amount, 'CAD');

/** Canadian spending of the last twelve months in these top categories, straight from the database. */
function readTracked(databasePath: string, names: string[]) {
  const db = openDatabase(databasePath);
  const found = db.select({ id: categories.id, name: categories.name }).from(categories).all();
  closeDatabase(db);
  const ids = names.map((name) => found.find((one) => one.name === name)?.id as string);
  const range = { from: periodRange(months[0] as string).from, to: today() };
  const lines = inCurrency(readLines(databasePath, range), 'CAD').filter(
    ({ countsAs, categoryPath }) =>
      countsAs === 'expense' && categoryPath.some((id) => ids.includes(id)),
  );
  const inMonth = (month: string) => lines.filter(({ date }) => date.startsWith(month));
  return { ids, inMonth };
}

const card = (page: Page, name: string) => page.getByRole('article', { name, exact: true });
const names = (page: Page) =>
  page.getByRole('article').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')));
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** Tabs on until this has the focus, as someone without a mouse would. */
async function tabTo(page: Page, name: string) {
  const target = page.getByRole('button', { name, exact: true });
  for (let step = 0; step < 60; step += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab does not reach ${name}`);
}

test('two categories with a target: this month, the average, the year and the lines', async ({
  page,
  freshApp,
}) => {
  const { ids, inMonth } = readTracked(freshApp.databasePath, ['Groceries', 'Dining']);
  const current = inMonth(thisMonth);
  const average = Math.round(
    months.slice(5, 11).reduce((sum, month) => sum + spent(inMonth(month)), 0) / 6,
  );

  await page.goto(`${freshApp.url}/trackers`);
  await page.getByRole('button', { name: 'Add tracker' }).click();
  const form = page.getByRole('dialog', { name: 'Add a tracker' });
  await form.getByLabel('Name').fill('Food at home and out');
  await form.getByRole('combobox', { name: 'Categories' }).click();
  await expect(page.getByRole('combobox', { name: /^Search: / })).toBeFocused();
  for (const name of ['Groceries', 'Dining']) {
    await page.keyboard.type(name);
    const option = page.getByRole('option', { name: new RegExp(`^${name}`) }).first();
    await expect(option).toHaveAttribute('data-highlighted');
    await page.keyboard.press('Enter');
    await page.keyboard.press('ControlOrMeta+a');
  }
  await page.keyboard.press('Escape');
  await expect(page.getByRole('option')).toHaveCount(0);
  await form.getByLabel('Monthly target').fill('10000000000.01');
  await form.getByRole('button', { name: 'Add tracker' }).click();
  await expect(form.getByRole('alert')).toHaveText('Enter at most 10,000,000,000');
  await form.getByLabel('Monthly target').fill('2500');
  expect(await overflow(page)).toBe(0);
  await form.getByRole('button', { name: 'Add tracker' }).click();
  await expect(form).toHaveCount(0);

  const added = card(page, 'Food at home and out');
  await expect(added).toContainText('Groceries and Dining');
  await expect(added).toContainText(`${cad(spent(current))} of $2,500.00`);
  await expect(added).toContainText(`Average month${cad(average)}`);
  expect(await overflow(page)).toBe(0);

  await added.getByRole('link').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Food at home and out');
  const bars = page.getByRole('figure', { name: 'Spent by month' });
  await expect(bars.locator('.recharts-bar-rectangle').first()).toBeVisible();
  // The headings of the columns, the months and the target.
  await expect(bars.getByRole('row')).toHaveCount(14);
  for (const [index, month] of months.entries()) {
    await expect(bars.getByRole('row').nth(index + 1)).toContainText(cad(spent(inMonth(month))));
  }
  expect(await overflow(page)).toBe(0);

  // A month opens its lines.
  const last = months[10] as string;
  await bars.getByRole('row').nth(11).getByRole('button').press('Enter');
  const panel = page.getByRole('dialog', { name: 'Food at home and out' });
  await expect(panel).toContainText(cad(spent(inMonth(last))));
  await expect(panel).toContainText(`${inMonth(last).length} lines`);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);

  // The spending page says the same for the same filter.
  const filter = new URLSearchParams(filterToParams({ categoryIds: ids }) as never);
  await page.goto(`${freshApp.url}/spending?period=${thisMonth}&${filter}`);
  if (current.length > 0) {
    await expect(page.getByRole('region', { name: 'Canadian dollars' })).toContainText(
      cad(spent(current)),
    );
  }
});

test('the lines of this month open in the register', async ({ page, freshApp }) => {
  // On the first days of a month the demo data may have none yet.
  const { ids } = readTracked(freshApp.databasePath, ['Dining']);
  changeDatabase(freshApp.databasePath, (db) => {
    const accountId = addAccount(db, { name: 'Pocket' }).id;
    addTransaction(db, { accountId, amount: -1234, date: today(), categoryId: ids[0] as string });
  });
  const { inMonth } = readTracked(freshApp.databasePath, ['Dining', 'Coffee and treats']);
  await page.goto(`${freshApp.url}/trackers`);
  await page.getByRole('link', { name: 'Eating out' }).click();
  await expect(page.getByRole('main')).toContainText(cad(spent(inMonth(thisMonth))));
  await page.getByRole('link', { name: 'Open in Transactions' }).click();
  await expect(page).toHaveURL(/\/transactions\?/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Transactions');
  const active = page.getByRole('group', { name: 'Active filters' });
  await expect(active).toContainText('Category: Dining or Coffee and treats');
  await expect(active).toContainText('Counts as spending');
  await expect(page.locator('tr[aria-level="1"]').first()).toBeVisible();
  expect(await overflow(page)).toBe(0);
});

test('trackers can be put in order, changed and deleted without a mouse', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/trackers`);
  await expect(card(page, 'Eating out')).toBeVisible();
  const menu = 'Actions for Eating out';
  await tabTo(page, menu);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Move later' })).toBeVisible();
  await page.keyboard.type('Move l');
  await expect(page.getByRole('menuitem', { name: 'Move later' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => (await names(page)).slice(0, 2))
    .toEqual(['Groceries', 'Eating out']);
  await expect(page.getByRole('button', { name: menu })).toBeFocused();

  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('link', { name: 'Eating out' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Eating out');
  await tabTo(page, 'Edit');
  await page.keyboard.press('Enter');
  const form = page.getByRole('dialog', { name: 'Edit Eating out' });
  await expect(form.getByLabel('Name')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Meals out');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Meals out');
  await expect(page.getByRole('button', { name: 'Edit' })).toBeFocused();

  await tabTo(page, 'Delete');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alertdialog', { name: 'Delete Meals out?' })).toBeVisible();
  await tabTo(page, 'Delete tracker');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/trackers$/);
  await expect(card(page, 'Groceries')).toBeVisible();
  await expect(card(page, 'Meals out')).toHaveCount(0);
});
