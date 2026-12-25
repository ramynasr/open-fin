import type { Page } from '@playwright/test';
import { closeDatabase, openDatabase } from '../src/db/client';
import { ledgerLines } from '../src/server/lib/ledger';
import type { Reference } from '../src/shared/reference';
import { expect, test } from './test';

const option = (page: Page, name: string | RegExp) => page.getByRole('option', { name });
const actions = (page: Page, name: string) =>
  page.getByRole('button', { name: `Actions for ${name}`, exact: true });
/** The number of transactions beside a category. */
const usage = (page: Page, name: string) =>
  page.getByRole('link', { name: new RegExp(`^[\\d,]+ transactions? with ${name}$`) });
const count = async (page: Page, name: string) =>
  Number((await usage(page, name).textContent())?.replaceAll(',', ''));

/** Opens the menu of a category and picks an action, all with the keyboard. */
async function act(page: Page, name: string, action: string) {
  await actions(page, name).press('Enter');
  // By name, because the menu before it may still be fading out.
  const menu = page.getByRole('menu', { name: `Actions for ${name}`, exact: true });
  const item = menu.getByRole('menuitem', { name: action, exact: true });
  await item.press('Enter');
}

async function categoryId(page: Page, url: string, name: string) {
  const response = await page.request.get(`${url}/api/reference?include=hidden`);
  const { categories } = (await response.json()) as Reference;
  return categories.find((category) => category.name === name)?.id ?? '';
}

/** The ids of the lines in a category, as every report and list reads them. */
function linesIn(databasePath: string, id: string): string[] {
  const db = openDatabase(databasePath);
  try {
    return ledgerLines(db, { scope: 'all', categoryIds: [id] }).map((line) => line.id);
  } finally {
    closeDatabase(db);
  }
}

test.beforeEach(async ({ page, freshApp }) => {
  await page.goto(`${freshApp.url}/settings/categories`);
  await expect(actions(page, 'Food and drink')).toBeVisible();
});

test('a new sub-category is there for every picker', async ({ page }) => {
  await act(page, 'Food and drink', 'Add one under it…');
  const form = page.getByRole('dialog', { name: 'Add a category' });
  await form.getByRole('textbox', { name: 'Name' }).fill('Farm stand');
  await form.getByRole('radio', { name: 'Garden' }).press('Space');
  await page.keyboard.press('Enter');
  await expect(form).toHaveCount(0);
  await expect(actions(page, 'Farm stand')).toBeVisible();

  await page.getByRole('button', { name: 'Add category' }).click();
  await page.getByRole('combobox', { name: /^Under: / }).press('Enter');
  await page.keyboard.type('farm');
  await expect(option(page, /./)).toHaveText([/^Farm stand.*Food and drink/]);
});

test('a hidden category leaves the pickers and stays on its transactions', async ({
  page,
  freshApp,
}) => {
  const id = await categoryId(page, freshApp.url, 'Hobbies');
  const before = linesIn(freshApp.databasePath, id);
  expect(before.length).toBeGreaterThan(0);
  /** Whether another category can be merged into it. */
  const expectOffered = async (isOffered: boolean) => {
    await act(page, 'Streaming', 'Merge into another…');
    await page.getByRole('combobox', { name: /^Category: / }).press('Enter');
    await page.keyboard.type('hobb');
    await expect(option(page, /^Hobbies/)).toHaveCount(isOffered ? 1 : 0);
    await expect(page.getByText('Nothing matches “hobb”')).toHaveCount(isOffered ? 0 : 1);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  };
  await expectOffered(true);

  await act(page, 'Hobbies', 'Hide');
  await expect(page.getByRole('listitem').filter({ hasText: /^Hobbies/ })).toContainText('Hidden');
  await expectOffered(false);
  expect(linesIn(freshApp.databasePath, id)).toEqual(before);
  await expect(usage(page, 'Hobbies')).toBeVisible();

  await act(page, 'Hobbies', 'Stop hiding');
  await expect(page.getByText('Hidden', { exact: true })).toHaveCount(0);
  await expectOffered(true);
});

test('a category in use is only deleted once another takes its place', async ({
  page,
  freshApp,
}) => {
  const from = await categoryId(page, freshApp.url, 'Delivery');
  const to = await categoryId(page, freshApp.url, 'Dining');
  const lines = [from, to].flatMap((id) => linesIn(freshApp.databasePath, id));
  const total = (await count(page, 'Delivery')) + (await count(page, 'Dining'));
  const group = await count(page, 'Food and drink');

  await act(page, 'Delivery', 'Delete…');
  const question = page.getByRole('dialog', { name: 'Delete Delivery?' });
  await expect(question).toContainText(/Used by \d+ transactions and 2 payees\./);
  const remove = question.getByRole('button', { name: 'Delete category' });
  await remove.click();
  await expect(question).toContainText('Choose what takes its place');
  await question.getByRole('combobox', { name: /^Use this instead: / }).press('Enter');
  await page.keyboard.type('dining');
  await expect(option(page, /^Dining/)).toHaveAttribute('data-highlighted');
  await page.keyboard.press('Enter');
  await remove.click();

  await expect(question).toHaveCount(0);
  await expect(actions(page, 'Delivery')).toHaveCount(0);
  await expect(usage(page, 'Dining')).toHaveText(total.toLocaleString('en-CA'));
  await expect(usage(page, 'Food and drink')).toHaveText(group.toLocaleString('en-CA'));
  expect(linesIn(freshApp.databasePath, to).toSorted()).toEqual(lines.toSorted());
  await usage(page, 'Dining').click();
  await expect(page).toHaveURL(`${freshApp.url}/transactions?category=${to}`);
});

test('a system category cannot be deleted', async ({ page, freshApp }) => {
  await actions(page, 'Card payment').press('Enter');
  await expect(page.getByText(/^Open Fin relies on this category/)).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Delete…' })).toHaveCount(0);
  const id = await categoryId(page, freshApp.url, 'Card payment');
  const response = await page.request.delete(`${freshApp.url}/api/categories/${id}`, { data: {} });
  expect(response.status()).toBe(422);
  expect((await response.json()).error.code).toBe('system_category');
});

test('names that differ only by case or accents are one, and can be merged', async ({
  page,
  consoleErrors,
}) => {
  await act(page, 'Food and drink', 'Add one under it…');
  const form = page.getByRole('dialog', { name: 'Add a category' });
  const name = form.getByRole('textbox', { name: 'Name' });
  for (const taken of ['GROCERIES', 'Grocéries']) {
    await name.fill(taken);
    await name.press('Enter');
    await expect(form.getByRole('alert')).toHaveText('“Groceries” already exists');
    await name.fill('Something else');
  }
  await form.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Discard changes' }).click();

  const total = (await count(page, 'Delivery')) + (await count(page, 'Dining'));
  await act(page, 'Delivery', 'Edit…');
  const edit = page.getByRole('dialog', { name: 'Edit category' });
  await edit.getByRole('textbox', { name: 'Name' }).fill('dîning');
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.getByRole('button', { name: 'Merge into Dining…' }).click();
  // The browser itself logs each answer that refuses something, and nothing else may be there.
  expect(consoleErrors.splice(0)).toEqual(
    Array(3).fill(expect.stringContaining('the server responded with a status of 409')),
  );
  await page
    .getByRole('alertdialog', { name: 'Merge Delivery into Dining?' })
    .getByRole('button', { name: 'Merge' })
    .click();
  await expect(edit).toHaveCount(0);
  await expect(actions(page, 'Delivery')).toHaveCount(0);
  await expect(usage(page, 'Dining')).toHaveText(total.toLocaleString('en-CA'));
});

test('a category moves up and elsewhere, and the keyboard stays with it', async ({ page }) => {
  const order = async () => {
    const rows = await page.getByRole('button', { name: /^Actions for / }).all();
    return Promise.all(rows.map((row) => row.getAttribute('aria-label')));
  };
  const place = async (name: string) => (await order()).indexOf(`Actions for ${name}`);
  await act(page, 'Dining', 'Move up');
  await expect.poll(async () => (await place('Groceries')) - (await place('Dining'))).toBe(1);
  await expect(actions(page, 'Dining')).toBeFocused();

  await act(page, 'Dining', 'Move elsewhere…');
  await page.getByRole('combobox', { name: /^Under: / }).press('Enter');
  await page.keyboard.type('fun');
  await expect(option(page, /^Fun/)).toHaveAttribute('data-highlighted');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Move', exact: true }).press('Enter');
  await expect.poll(async () => (await place('Dining')) - (await place('Fun'))).toBeGreaterThan(0);
  await expect(actions(page, 'Dining')).toBeFocused();
});
