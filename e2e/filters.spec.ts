import type { Page } from '@playwright/test';
import { closeDatabase, openDatabase } from '../src/db/client';
import { addAccount } from '../src/server/lib/testing';
import type { TagItem } from '../src/shared/tags';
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

// The gallery shows the seeded records. Only a closed account is not among them.
test.beforeAll(({ app }) => {
  const db = openDatabase(app.databasePath);
  addAccount(db, { name: 'Lighthouse Closed', closedAt: '2026-01-01T00:00:00Z' });
  closeDatabase(db);
});

test.beforeEach(async ({ page, devUrl }) => {
  await page.goto(`${devUrl}/dev/components`);
  await expect(picker(page, 'Account')).toBeVisible();
});

test('an account is picked, and a closed one only where that is allowed', async ({ page }) => {
  await picker(page, 'Account').press('Enter');
  await page.keyboard.type('lighthouse');
  await expect(option(page, /./)).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('rainy');
  await expect(option(page, 'Rainy Day Savings')).toHaveAttribute('data-highlighted');
  await page.keyboard.press('Enter');
  await expect(picker(page, 'Account')).toHaveText('Rainy Day Savings');
  await expect(picker(page, 'Account')).toBeFocused();
  await choose(page, 'Accounts', 'lighthouse closed', /Lighthouse Closed/);
  await leave(page);
  await expect(picker(page, 'Accounts')).toHaveText('Lighthouse Closed');
});

test('a category is found by its name or its parent', async ({ page }) => {
  await picker(page, 'Category').press('Enter');
  await page.keyboard.type('drink');
  await expect(page.getByRole('listbox')).toBeInViewport({ ratio: 1 });
  await expect(option(page, /Groceries\s*Food and drink/)).toBeVisible();
  await page.keyboard.type(' groc');
  await expect(option(page, /./)).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(picker(page, 'Category')).toHaveText('Groceries');

  await choose(page, 'Categories', 'food and', /^Food and drink/);
  await expect(option(page, /^Groceries/)).toHaveAttribute('aria-disabled', 'true');
  const check = (name: RegExp) => option(page, name).locator('svg.lucide-check');
  await expect(check(/^Food and drink/)).toHaveCSS('opacity', '1');
  await expect(check(/^Groceries/)).toHaveCSS('opacity', '0.4');
  await leave(page);
  await expect(picker(page, 'Categories')).toHaveText('Food and drink');
});

test('tags are added, created and removed', async ({ page, app }) => {
  const tags = page.getByRole('group', { name: 'Tags', exact: true });
  await choose(page, 'Tags', 'cottage', 'Cottage');
  await leave(page);
  await choose(page, 'Tags', 'Spinnaker', 'Create “Spinnaker”');
  await leave(page);
  // The server creates it, which can take a while. Without it there is nothing to take the focus.
  await expect(tags.getByRole('button', { name: 'Remove Spinnaker' })).toBeVisible();
  await tags.getByRole('button', { name: 'Remove Cottage' }).press('Enter');
  await expect(tags.getByRole('button', { name: 'Remove Cottage' })).toHaveCount(0);
  await expect(tags.getByRole('button', { name: 'Remove Spinnaker' })).toBeFocused();

  const all = (await (await page.request.get(`${app.url}/api/tags`)).json()) as TagItem[];
  const { id } = all.find(({ name }) => name === 'Spinnaker') ?? {};
  expect((await page.request.delete(`${app.url}/api/tags/${id}`)).status()).toBe(204);
});

test('a payee is completed from a few letters, or is a new one', async ({ page }) => {
  const field = page.getByRole('combobox', { name: 'Payee', exact: true });
  // By label: while a list is open, only the field and the list have roles for screen readers.
  const found = page.getByLabel('Payee found');
  await field.pressSequentially('marmot');
  await expect(found).toHaveText('A new payee');
  await expect(option(page, /Dapper Marmot Cafe\s*\d+ times/)).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(field).toHaveValue('Dapper Marmot Cafe');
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
  await page.keyboard.type('groc');
  await expect(option(page, /^Groceries/)).toHaveAttribute('data-highlighted');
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

  const all = [
    'Category: all except Groceries',
    'Date: Last 3 full months',
    'Amount: 12.50 or more',
  ];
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

test('the panel keeps the keyboard inside, and closes when the page goes back', async ({
  page,
}) => {
  const bar = page.getByRole('button', { name: 'Filters', exact: true });
  const panel = page.getByRole('dialog', { name: 'Filters' });
  const params = () => new URL(page.url()).searchParams.toString();
  const contains = panel.getByRole('textbox', { name: 'Contains' });

  await bar.press('Enter');
  await contains.fill('1.50');
  await panel.getByRole('radio', { name: 'Not split' }).press('Space');
  await panel.getByRole('button', { name: 'Apply' }).focus();
  for (let step = 0; step < 3; step++) {
    await page.keyboard.press('Tab');
    await expect(panel.locator(':focus')).toHaveCount(1);
  }
  await expect(contains).toHaveValue('1.50');
  await contains.press('Enter');
  await expect(panel).toHaveCount(0);
  await expect.poll(params).toBe('parts=no&q=1.50');
  await page.reload();
  await expect(page.getByText('Text: “1.50”')).toBeVisible();

  await bar.press('Enter');
  await contains.fill('rope');
  await page.goBack();
  await expect(panel).toHaveCount(0);
  await expect.poll(params).toBe('');
  await bar.press('Enter');
  await expect(contains).toHaveValue('');
});

test('edits in the filter panel are dropped on Cancel', async ({ page }) => {
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Filters' });
  await panel.getByRole('textbox', { name: 'Contains' }).fill('rope');
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await expect(panel).toHaveCount(0);
  expect(new URL(page.url()).search).toBe('');
});
