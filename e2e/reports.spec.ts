import type { Page } from '@playwright/test';
import { closeDatabase, openDatabase } from '../src/db/client';
import { ledgerLines } from '../src/server/lib/ledger';
import { addPeriods, periodOf, periodRange, today } from '../src/shared/dates';
import type { LedgerLine } from '../src/shared/ledger';
import { type Currency, formatMoney } from '../src/shared/money';
import { expect, test } from './test';

const thisMonth = periodOf(today(), 'month');
const lastMonth = addPeriods(thisMonth, -1);

/** The lines that count in reports, straight from the database and not through the reports API. */
function readLines(databasePath: string, range: { from: string; to: string }): LedgerLine[] {
  const db = openDatabase(databasePath);
  try {
    return ledgerLines(db, { scope: 'reports', ...range });
  } finally {
    closeDatabase(db);
  }
}
const spent = (lines: LedgerLine[]) =>
  lines.reduce((sum, { amount, countsAs }) => (countsAs === 'expense' ? sum - amount : sum), 0);
const earned = (lines: LedgerLine[]) =>
  lines.reduce((sum, { amount, countsAs }) => (countsAs === 'income' ? sum + amount : sum), 0);
const inCurrency = (lines: LedgerLine[], currency: Currency) =>
  lines.filter((line) => line.currency === currency);
/** What was spent for each key a line has, largest first. */
function spentBy(lines: LedgerLine[], keysOf: (line: LedgerLine) => string[]) {
  const keys = [...new Set(lines.flatMap(keysOf))];
  return keys
    .map((key) => ({ key, amount: spent(lines.filter((line) => keysOf(line).includes(key))) }))
    .sort((a, b) => b.amount - a.amount);
}

const names = { CAD: 'Canadian dollars', USD: 'US dollars' };
const section = (page: Page, currency: Currency) =>
  page.getByRole('region', { name: names[currency], exact: true });
const table = (page: Page, currency: Currency) =>
  section(page, currency).locator('[role=grid], [role=treegrid]');
const row = (page: Page, key: string, currency: Currency = 'CAD') =>
  table(page, currency).locator(`tr[data-row="${key}"]`);
const total = (page: Page, currency: Currency) =>
  section(page, currency)
    .getByText(/^Total (spending|income)$/)
    .locator('..');
const panel = (page: Page) => page.getByRole('dialog');

/** Checks the first rows, which are in view on every screen. */
async function expectRows(page: Page, groups: { key: string; amount: number }[]) {
  for (const { key, amount } of groups.slice(0, 5)) {
    await expect(row(page, key)).toContainText(formatMoney(amount, 'CAD'));
  }
}

test('spending adds up to the ledger, by category, payee and tag', async ({ page, app }) => {
  const all = readLines(app.databasePath, periodRange(lastMonth));
  const lines = inCurrency(all, 'CAD').filter(({ countsAs }) => countsAs === 'expense');
  const expected = formatMoney(spent(lines), 'CAD');

  await page.goto('/reports');
  await expect(total(page, 'CAD')).toContainText(expected);
  await expectRows(
    page,
    spentBy(lines, ({ rootCategoryId }) => [rootCategoryId ?? 'none']),
  );

  await page.getByRole('radio', { name: 'Payee' }).press('Space');
  await expectRows(
    page,
    spentBy(lines, ({ payeeId }) => [payeeId ?? 'none']),
  );
  await expect(total(page, 'CAD')).toContainText(expected);

  await page.getByRole('radio', { name: 'Tag' }).press('Space');
  const tags = spentBy(lines, ({ tagIds }) => (tagIds.length > 0 ? tagIds : ['none']));
  expect(tags.length).toBeGreaterThan(2);
  await expectRows(page, tags);
  // Every line once, however many tags it has.
  await expect(total(page, 'CAD')).toContainText(expected);
  await expect(section(page, 'CAD').getByText(/counts once in the total/)).toBeVisible();
});

test('a figure opens exactly its lines, from the chart and from the table', async ({
  page,
  app,
}) => {
  const all = inCurrency(readLines(app.databasePath, periodRange(lastMonth)), 'CAD');
  const [largest] = spentBy(
    all.filter(({ countsAs }) => countsAs === 'expense'),
    ({ rootCategoryId }) => [rootCategoryId ?? 'none'],
  );
  if (!largest) throw new Error('Nothing was spent last month');
  const lines = all.filter(({ rootCategoryId }) => rootCategoryId === largest.key);
  const amount = formatMoney(largest.amount, 'CAD');
  const expectLines = async () => {
    await expect(panel(page)).toContainText(`${amount}${lines.length} lines`);
    for (const { id } of lines.toReversed().slice(0, 5)) {
      await expect(panel(page).locator(`tr[data-row="${id}"]`)).toBeVisible();
    }
    // The heading of the columns is a row as well.
    const grid = panel(page).getByRole('grid');
    await expect(grid).toHaveAttribute('aria-rowcount', String(lines.length + 1));
  };

  await page.goto('/reports');
  const chart = page.getByRole('figure', { name: 'Spending by category, CAD' });
  await chart.locator('.recharts-bar-rectangle').first().click();
  await expectLines();
  const sum = await page.evaluate(async () => {
    const query = new URL(location.href).searchParams;
    query.set('date', 'last-1-month');
    query.set('limit', '200');
    const answer = await fetch(`/api/reports/lines?${query}`);
    const { items } = (await answer.json()) as { items: { amount: number }[] };
    return items.reduce((sum, { amount }) => sum + amount, 0);
  });
  expect(-sum).toBe(largest.amount);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);

  // The keyboard gets there through the figures of the chart, and through the table.
  await chart.getByRole('button', { name: amount, exact: true }).press('Enter');
  await expectLines();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await table(page, 'CAD').focus();
  await page.keyboard.press('Enter');
  await expectLines();

  await panel(page).getByRole('link', { name: 'Open in Transactions' }).press('Enter');
  await expect(page).toHaveURL(/\/transactions\?/);
  const params = new URL(page.url()).searchParams;
  expect(params.get('category')).toBe(largest.key);
  expect(params.get('date')).toBe('last-1-month');
});

test('a category opens into its sub-categories', async ({ page, app }) => {
  const all = inCurrency(readLines(app.databasePath, periodRange(lastMonth)), 'CAD');
  const food = all.filter(({ categoryPath }) => categoryPath.length > 1);
  const [first] = spentBy(
    food.filter(({ countsAs }) => countsAs === 'expense'),
    ({ rootCategoryId }) => [rootCategoryId as string],
  );
  const parent = first?.key as string;
  const parts = spentBy(
    food.filter(({ rootCategoryId }) => rootCategoryId === parent),
    ({ categoryPath }) => [categoryPath[1] as string],
  );
  await page.goto('/reports');
  await row(page, parent)
    .getByRole('button', { name: /^Show parts of/ })
    .click();
  await expectRows(page, parts);
});

test('net income has income, spending and net for the last 12 months', async ({ page, app }) => {
  await page.goto('/reports');
  await page.getByRole('radio', { name: 'Net income' }).press('Space');
  await expect(row(page, thisMonth)).toBeAttached();
  await expect(page.getByRole('button', { name: 'Dates: Recent 12 months' })).toBeVisible();
  const chart = page.getByRole('figure', { name: 'Income, spending and net income, CAD' });
  await expect(chart.getByRole('row')).toHaveCount(13);

  const from = periodRange(addPeriods(thisMonth, -11)).from;
  const lines = inCurrency(readLines(app.databasePath, { from, to: today() }), 'CAD');
  for (let back = 0; back < 12; back += 1) {
    const month = addPeriods(thisMonth, back - 11);
    const own = lines.filter(({ date }) => date.startsWith(month));
    const figures = [earned(own), spent(own), earned(own) - spent(own)];
    const cells = chart
      .getByRole('row')
      .nth(back + 1)
      .getByRole('cell');
    await expect(cells).toHaveText(figures.map((amount) => formatMoney(amount, 'CAD')));
  }

  // From the keyboard, each figure of the chart opens its own lines.
  const own = lines.filter(({ date }) => date.startsWith(lastMonth));
  for (const [index, title, amount, count] of [
    [0, 'Income', earned(own), own.filter(({ countsAs }) => countsAs === 'income').length],
    [1, 'Spending', spent(own), own.filter(({ countsAs }) => countsAs === 'expense').length],
    [2, 'Net income', earned(own) - spent(own), own.length],
  ] as const) {
    const figure = chart.getByRole('row').nth(11).getByRole('cell').nth(index);
    await figure.getByRole('button').press('Enter');
    await expect(page.getByRole('dialog', { name: title, exact: true })).toContainText(
      `${formatMoney(amount, 'CAD')}${count} lines`,
    );
    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
  }
});

test('a view is the same again from its URL, after a reload and with Back', async ({
  page,
  context,
}) => {
  const content = (of: Page) => of.getByRole('main').innerText();
  const settled = (of: Page) => expect(of.locator('[aria-busy=false]')).toBeVisible();

  await page.goto('/reports');
  await settled(page);
  const start = await content(page);
  await page.getByRole('button', { name: /^Dates: / }).press('Enter');
  await page.getByRole('radio', { name: 'Full periods' }).press('Space');
  await page.getByRole('spinbutton', { name: 'How many' }).fill('5');
  await page.getByRole('button', { name: 'Use this range' }).press('Enter');
  await expect(page).toHaveURL(/date=last-5-month/);
  // While it fades out, the list of dates has a choice of quarters too.
  await expect(page.getByRole('button', { name: 'Use this range' })).toHaveCount(0);
  await page.getByRole('radio', { name: 'Sub-categories' }).press('Space');
  await page.getByRole('radio', { name: 'Quarter', exact: true }).press('Space');
  await page.getByRole('radio', { name: 'Shown apart' }).press('Space');
  // Only the new report has a figure for them.
  await expect(section(page, 'CAD').getByText('Refunds', { exact: true }).first()).toBeVisible();
  await expect(page).toHaveURL(/refunds=separate/);
  await settled(page);
  const view = await content(page);
  expect(view).not.toBe(start);

  await page.reload();
  await settled(page);
  await expect.poll(() => content(page)).toBe(view);
  const copy = await context.newPage();
  await copy.goto(page.url());
  await settled(copy);
  await expect.poll(() => content(copy)).toBe(view);
  await copy.close();

  for (const left of [/bucket=quarter/, /level=2/, /date=last-5/]) {
    await page.goBack();
    await expect(page).toHaveURL(left);
  }
  await page.goBack();
  await expect(page).toHaveURL('/reports');
  await expect.poll(() => content(page)).toBe(start);
});

test('filters narrow a report, and leave its dates alone', async ({ page, app }) => {
  const lines = inCurrency(readLines(app.databasePath, periodRange(lastMonth)), 'CAD');
  const uncategorised = lines.filter(({ categoryId }) => categoryId === null);
  await page.goto('/reports?category=none');
  await expect(page.getByText('Category: Uncategorised')).toBeVisible();
  await expect(total(page, 'CAD')).toContainText(formatMoney(spent(uncategorised), 'CAD'));
  await page.goto('/reports?category=not.none');
  await expect(total(page, 'CAD')).toContainText(
    formatMoney(spent(lines) - spent(uncategorised), 'CAD'),
  );
  await page.goto('/reports?q=nothing-is-called-this');
  await expect(page.getByRole('heading', { name: 'Nothing to report' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear all' }).press('Enter');
  await expect(total(page, 'CAD')).toContainText(formatMoney(spent(lines), 'CAD'));
});

test('Canadian and US dollars are never added together', async ({ page, app }) => {
  const lines = readLines(app.databasePath, { from: '0000-01-01', to: today() });
  const own = (currency: Currency) => formatMoney(spent(inCurrency(lines, currency)), currency);
  await page.goto('/reports?date=all');
  await expect(total(page, 'CAD')).toContainText(own('CAD'));
  await expect(total(page, 'USD')).toContainText(own('USD'));
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(Object.values(names));
  await expect(section(page, 'USD').getByText(/(?<!US)\$\d/)).toHaveCount(0);
  await expect(section(page, 'CAD').getByText('US$')).toHaveCount(0);

  await table(page, 'USD').focus();
  await page.keyboard.press('Enter');
  await expect(panel(page).locator('tr[data-row]').first()).toContainText('US$');
  await expect(panel(page).getByText(/(?<!US)\$\d/)).toHaveCount(0);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});
