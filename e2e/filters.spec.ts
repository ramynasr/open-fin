import type { Page } from '@playwright/test';
import { closeDatabase, openDatabase } from '../src/db/client';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
} from '../src/server/lib/testing';
import { expect, test } from './test';

const picker = (page: Page, label: string) =>
  page.getByRole('combobox', { name: new RegExp(`^${label}: `) });
const option = (page: Page, name: string | RegExp) => page.getByRole('option', { name });

/** Opens a picker, searches and takes the first match, all with the keyboard. */
async function choose(page: Page, label: string, query: string, name: string | RegExp) {
  await picker(page, label).first().press('Enter');
  await expect(page.getByRole('combobox', { name: `Search: ${label}`, exact: true })).toBeFocused();
  await page.keyboard.type(query);
  await expect(option(page, name)).toHaveAttribute('data-highlighted');
  await page.keyboard.press('Enter');
}
/** Leaves a picker that stays open for more. */
async function leave(page: Page) {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
}

// The gallery shows the records in the database. These names appear in no other spec or seed.
test.beforeAll(({ app }) => {
  const db = openDatabase(app.databasePath);
  const account = addAccount(db, { name: 'Lighthouse Chequing' });
  addAccount(db, { name: 'Lighthouse Closed', closedAt: '2026-01-01T00:00:00Z' });
  const boats = addCategory(db, 'Boats', { colour: 'teal', icon: 'route' });
  addCategory(db, 'Moorage', { parentId: boats.id });
  addCategory(db, 'Sailcloth', { parentId: boats.id });
  addTag(db, 'Regatta');
  const payee = addPayee(db, 'Kittiwake Chandlery');
  addTransaction(db, { accountId: account.id, payeeId: payee.id, amount: -4200 });
  closeDatabase(db);
});

test.beforeEach(async ({ page, devUrl }) => {
  await page.goto(`${devUrl}/dev/components`);
  await expect(picker(page, 'Account')).toBeVisible();
});

test('an account is picked, and a closed one only where that is allowed', async ({ page }) => {
  await picker(page, 'Account').press('Enter');
  await page.keyboard.type('lighthouse');
  await expect(option(page, /Lighthouse/)).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(picker(page, 'Account')).toHaveText('Lighthouse Chequing');
  await expect(picker(page, 'Account')).toBeFocused();
  await choose(page, 'Accounts', 'lighthouse closed', /Lighthouse Closed/);
  await leave(page);
  await expect(picker(page, 'Accounts')).toHaveText('Lighthouse Closed');
});

test('a category is found by its name or its parent', async ({ page }) => {
  await picker(page, 'Category').press('Enter');
  await page.keyboard.type('boat');
  await expect(page.getByRole('listbox')).toBeInViewport({ ratio: 1 });
  await expect(option(page, /Moorage\s*Boats/)).toBeVisible();
  await page.keyboard.type('s sail');
  await expect(option(page, /./)).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(picker(page, 'Category')).toHaveText('Sailcloth');

  await choose(page, 'Categories', 'boats', /^Boats/);
  await expect(option(page, /Moorage/)).toHaveAttribute('aria-disabled', 'true');
  const check = (name: RegExp) => option(page, name).locator('svg.lucide-check');
  await expect(check(/^Boats/)).toHaveCSS('opacity', '1');
  await expect(check(/Moorage/)).toHaveCSS('opacity', '0.4');
  await leave(page);
  await expect(picker(page, 'Categories')).toHaveText('Boats');
});

test('tags are added, created and removed', async ({ page }) => {
  const tags = page.getByRole('group', { name: 'Tags', exact: true });
  await choose(page, 'Tags', 'regatta', 'Regatta');
  await leave(page);
  await choose(page, 'Tags', 'Spinnaker', 'Create “Spinnaker”');
  await leave(page);
  await tags.getByRole('button', { name: 'Remove Regatta' }).press('Enter');
  await expect(tags.getByRole('button', { name: 'Remove Regatta' })).toHaveCount(0);
  await expect(tags.getByRole('button', { name: 'Remove Spinnaker' })).toBeFocused();
});

test('a payee is completed from a few letters, or is a new one', async ({ page }) => {
  const field = page.getByRole('combobox', { name: 'Payee', exact: true });
  // By label: while a list is open, only the field and the list have roles for screen readers.
  const found = page.getByLabel('Payee found');
  await field.pressSequentially('kitti');
  await expect(found).toHaveText('A new payee');
  await expect(option(page, /Kittiwake Chandlery\s*once/)).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(field).toHaveValue('Kittiwake Chandlery');
  await expect(found).toHaveText('A known payee');
});

test('a filter is built, kept in the URL, and taken apart', async ({ page }) => {
  const bar = page.getByRole('button', { name: 'Filters', exact: true });
  const panel = page.getByRole('dialog', { name: 'Filters' });
  const chips = page.getByRole('group', { name: 'Active filters' });
  const params = () => new URL(page.url()).searchParams;

  await bar.press('Enter');
  await expect(panel).toBeInViewport({ ratio: 1 });
  await panel.getByRole('combobox', { name: /^Category: / }).press('Enter');
  await page.keyboard.type('moorage');
  await expect(option(page, /Moorage/)).toHaveAttribute('data-highlighted');
  await page.keyboard.press('Enter');
  // Escape closes the list, and leaves the panel and its edits alone.
  await leave(page);
  await expect(panel).toBeVisible();
  await panel.getByRole('checkbox', { name: 'Category: all except these' }).press('Space');

  await panel.getByRole('button', { name: /^Date: / }).press('Enter');
  await page.getByRole('radio', { name: 'Full periods' }).press('Space');
  await page.getByRole('spinbutton', { name: 'How many' }).fill('3');
  await page.getByRole('button', { name: 'Use this range' }).press('Enter');
  await expect(panel).toBeVisible();
  await panel.getByRole('textbox', { name: 'Smallest amount' }).fill('12.50');
  expect(params().size, 'nothing counts before it is applied').toBe(0);
  await panel.getByRole('button', { name: 'Apply' }).press('Enter');
  await expect(panel).toHaveCount(0);

  const all = ['Category: all except Moorage', 'Date: Last 3 full months', 'Amount: 12.50 or more'];
  for (const text of all) await expect(chips.getByText(text)).toBeVisible();
  expect(params().get('category')).toMatch(/^not\.[\da-f-]{36}$/);
  expect(params().get('date')).toBe('last-3-month');
  expect(params().get('amount')).toBe('1250..');

  await page.reload();
  for (const text of all) await expect(chips.getByText(text)).toBeVisible();

  await chips.getByRole('button', { name: 'Remove Date: Last 3 full months' }).press('Enter');
  await expect(chips.getByText('Date:')).toHaveCount(0);
  await expect.poll(() => [...params().keys()]).toEqual(['category', 'amount']);
  await page.goBack();
  await expect(chips.getByText('Date: Last 3 full months')).toBeVisible();

  await chips.getByRole('button', { name: 'Clear all' }).press('Enter');
  await expect(chips).toHaveCount(0);
  await expect(bar).toBeFocused();
  expect(params().size).toBe(0);
});

test('edits in the filter panel are dropped on Cancel', async ({ page }) => {
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Filters' });
  await panel.getByRole('textbox', { name: 'Contains' }).fill('rope');
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await expect(panel).toHaveCount(0);
  expect(new URL(page.url()).search).toBe('');
});
