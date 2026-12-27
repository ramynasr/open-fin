import type { Locator, Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { closeDatabase, openDatabase } from '../src/db/client';
import { accounts, categories } from '../src/db/schema/index';
import { ledgerLines } from '../src/server/lib/ledger';
import { addTransaction } from '../src/server/lib/testing';
import { addPeriods, periodOf, periodRange, today } from '../src/shared/dates';
import { expect, test } from './test';

const month = periodOf(today(), 'month');

const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const summary = (page: Page) => section(page, 'What is left');
const settled = (page: Page) => expect(page.locator('[aria-busy=false]')).toBeVisible();
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Every amount in a text, in cents and in order. */
const amountsIn = (text: string) =>
  [...text.matchAll(/(-?)\$([\d,]+\.\d\d)/g)].map(
    ([, sign, digits]) => Number(`${sign}${digits?.replace(/[,.]/g, '')}`) || 0,
  );
const amountsOf = async (locator: Locator) => amountsIn((await locator.textContent()) ?? '');
const inTotal = async (page: Page, name: string) =>
  (await amountsOf(section(page, name).locator('header')))[0];

/** What the page says of itself: every section is in the sum, and the sum is right. */
async function checkSum(page: Page) {
  const [income = 0, bills = 0, goals = 0, planned = 0, other = 0, left] = await amountsOf(
    summary(page).getByRole('table'),
  );
  expect(left).toBe(income + bills + goals + planned + other);
  expect(await inTotal(page, 'Income')).toBe(income);
  expect(await inTotal(page, 'Bills')).toBe(0 - bills);
  expect(await inTotal(page, 'Goals')).toBe(0 - goals);
  expect(await inTotal(page, 'Planned spending')).toBe(0 - planned);
  expect(await inTotal(page, 'Other spending')).toBe(0 - other);
  return { income, bills, goals, planned, other };
}

/** Something to spend on Dining in a month that is over and in this one, whatever day it is. */
function addDining(databasePath: string, spent: Record<string, number>) {
  const db = openDatabase(databasePath);
  try {
    const dining = db.select().from(categories).where(eq(categories.name, 'Dining')).get();
    const account = db.select().from(accounts).where(eq(accounts.name, 'Everyday Chequing')).get();
    for (const [date, amount] of Object.entries(spent)) {
      const values = { accountId: account?.id ?? '', categoryId: dining?.id, date, amount };
      addTransaction(db, values);
    }
    /** What was spent on Dining in a month, read from the lines and not from the plan. */
    return (key: string) =>
      -ledgerSum(databasePath, { ...periodRange(key), categoryId: dining?.id ?? '' });
  } finally {
    closeDatabase(db);
  }
}
function ledgerSum(
  path: string,
  { categoryId, ...range }: Record<'from' | 'to' | 'categoryId', string>,
) {
  const db = openDatabase(path);
  try {
    const lines = ledgerLines(db, { scope: 'plan', categoryIds: [categoryId], ...range });
    return lines.reduce((sum, { amount }) => sum + amount, 0);
  } finally {
    closeDatabase(db);
  }
}

const item = (page: Page, name: string) =>
  section(page, 'Planned spending').getByRole('listitem').filter({ hasText: name });
const act = async (page: Page, name: string, action: string) => {
  await page.getByRole('button', { name: `Actions for ${name}`, exact: true }).click();
  await page.getByRole('menuitem', { name: action }).click();
};

test('the five sections of the month add up to what is left, in every month', async ({ page }) => {
  await page.goto('/plan');
  await expect(summary(page)).toBeVisible();
  const { income, bills, goals, planned } = await checkSum(page);
  expect(income).toBeGreaterThan(0);
  for (const amount of [bills, goals, planned]) expect(amount).toBeLessThan(0);
  await expect(summary(page).getByText(/ a day for /)).toBeVisible();
  expect(await overflow(page)).toBe(0);

  await page.getByRole('button', { name: 'Previous month' }).click();
  await expect(page).toHaveURL(new RegExp(`month=${addPeriods(month, -1)}`));
  await settled(page);
  await expect(summary(page).getByText('This month is over.')).toBeVisible();
  expect((await checkSum(page)).other).toBeLessThan(0);

  await page.goto(`/plan?month=${addPeriods(month, 1)}`);
  await expect(section(page, 'Other spending')).toContainText('on average');
  expect((await checkSum(page)).other).toBeLessThan(0);
});

test('an item for dining takes what was spent there, and brings it along once it rolls over', async ({
  page,
  freshApp,
}) => {
  const before = addPeriods(month, -1);
  const spentIn = addDining(freshApp.databasePath, {
    [`${before}-10`]: -90_000,
    [`${month}-01`]: -4_500,
  });
  await page.goto(`${freshApp.url}/plan?month=${before}`);
  await expect(summary(page)).toBeVisible();
  const other = (await checkSum(page)).other;

  await page.getByRole('button', { name: 'Plan spending' }).click();
  const form = page.getByRole('dialog', { name: 'Plan spending' });
  await form.getByRole('button', { name: 'Add to plan' }).click();
  await expect(form.getByText('Choose a category')).toBeVisible();
  await form.getByRole('combobox', { name: 'Category' }).click();
  await page.getByRole('option', { name: /^Dining/ }).click();
  await form.getByRole('textbox', { name: 'Amount a month' }).fill('600');
  await form.getByRole('button', { name: 'Add to plan' }).click();
  await expect(form).toBeHidden();

  // What was other spending is that of the item now.
  await expect(item(page, 'Dining')).toBeVisible();
  const [spent] = await amountsOf(item(page, 'Dining'));
  expect(spent).toBe(spentIn(before));
  expect((await checkSum(page)).other).toBe(other + spentIn(before));

  // Without rollover, this month starts afresh.
  await page.getByRole('button', { name: 'Next month' }).click();
  await settled(page);
  await expect(item(page, 'Dining')).toBeVisible();
  expect((await amountsOf(item(page, 'Dining')))[0]).toBe(spentIn(month));

  await page.getByRole('button', { name: 'Previous month' }).click();
  await settled(page);
  await act(page, 'Dining', 'Edit…');
  const edit = page.getByRole('dialog', { name: 'Edit Dining' });
  await edit.getByRole('switch', { name: 'Roll over to the next month' }).click();
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(edit).toBeHidden();
  await checkSum(page);
  await page.getByRole('button', { name: 'Next month' }).click();
  await settled(page);
  await expect(item(page, 'Dining')).toContainText('was already spent last month');
  const short = spentIn(before) - 60_000;
  expect((await amountsOf(item(page, 'Dining')))[0]).toBe(spentIn(month) + short);
  await checkSum(page);
});

test('a figure opens its lines, and exactly those in the register', async ({ page }) => {
  await page.goto(`/plan?month=${addPeriods(month, -1)}`);
  const row = section(page, 'Other spending').getByRole('listitem').first();
  const [amount = 0] = await amountsOf(row);
  await row.getByRole('button').click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByRole('link', { name: 'Open in Transactions' })).toBeVisible();
  expect((await amountsOf(panel))[0]).toBe(amount);
  await expect(page).toHaveURL(/open=other/);
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toBeHidden();
  await expect(row.getByRole('button')).toBeFocused();

  await row.getByRole('button').click();
  await panel.getByRole('link', { name: 'Open in Transactions' }).click();
  await expect(page).toHaveURL(/\/transactions\?/);
});

test('a link to lines that are not there says so', async ({ page, consoleErrors }) => {
  await page.goto('/plan?open=other&key=bogus');
  const panel = page.getByRole('dialog');
  await expect(panel.getByRole('heading', { name: 'Nothing is under this link' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Try again' })).toHaveCount(0);
  expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('a status of 400')]);
});

test('a one-off counts once the owner says so, and an amount of their own wins', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/plan?month=${addPeriods(month, -1)}`);
  await expect(summary(page)).toBeVisible();
  const { income } = await checkSum(page);
  const incomes = section(page, 'Income');
  await incomes.getByText(/^Not counted/).click();
  const count = page.getByRole('button', { name: /^Count .* as income$/ });
  const oneOff = incomes.getByRole('listitem').filter({ has: count }).first();
  const [extra = 0] = await amountsOf(oneOff);
  await oneOff.getByRole('button', { name: /^Count / }).click();
  await expect.poll(async () => await inTotal(page, 'Income')).toBe(income + extra);
  await checkSum(page);

  await incomes.getByRole('button', { name: 'Use another amount' }).click();
  const form = page.getByRole('dialog', { name: /^Income of / });
  await form.getByRole('textbox', { name: 'Income to plan with' }).fill('1000');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toBeHidden();
  await expect.poll(async () => await inTotal(page, 'Income')).toBe(100_000);
  await expect(incomes).toContainText('An amount of your own');
  await checkSum(page);
});

test('says that names could not load instead of calling everything uncategorised', async ({
  page,
  consoleErrors,
}) => {
  const error = { code: 'down', message: 'The names could not be read' };
  await page.route('**/api/reference*', (route) => route.fulfill({ status: 400, json: { error } }));
  await page.goto('/plan');
  await expect(page.getByRole('alert')).toContainText(error.message);
  await expect(page.getByText('Uncategorised')).toHaveCount(0);
  // The browser logs each refusal.
  const refused = expect.stringContaining('a status of 400');
  await expect.poll(() => consoleErrors.splice(0)).toContainEqual(refused);
  await page.unroute('**/api/reference*');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(summary(page)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
