import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import {
  addDays,
  addPeriods,
  daysInRange,
  periodOf,
  periodRange,
  today,
} from '../src/shared/dates';
import type { LedgerLine } from '../src/shared/ledger';
import { formatMoney } from '../src/shared/money';
import { earned, inCurrency, readLines, rowCount, spent, spentBy } from './ledger';
import { expect, test } from './test';

const thisMonth = periodOf(today(), 'month');
const lastMonth = addPeriods(thisMonth, -1);
const cad = (amount: number) => formatMoney(amount, 'CAD');

const section = (page: Page) => page.getByRole('region', { name: 'Canadian dollars', exact: true });
const card = (page: Page, label: string) =>
  section(page)
    .locator('.bg-card', { has: page.getByText(label, { exact: true }) })
    .first();
const row = (page: Page, key: string) => section(page).locator(`tr[data-row="${key}"]`);
const panel = (page: Page) => page.getByRole('dialog');
const settled = (page: Page) => expect(page.locator('[aria-busy=false]')).toBeVisible();
async function compareWith(page: Page, name: string) {
  await page.getByRole('combobox', { name: 'Compare with' }).click();
  await page.getByRole('option', { name, exact: true }).click();
  await expect(page.getByRole('option')).toHaveCount(0);
}
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const changeText = (now: number, before: number) => {
  const change = now - before;
  const words = change > 0 ? 'Up ' : change < 0 ? 'Down ' : 'No change, ';
  return `${words}${cad(Math.abs(change))}`;
};

/** Canadian lines of a month, or of its first days only. */
function linesOf(databasePath: string, month: string, days = 31): LedgerLine[] {
  const { from, to } = periodRange(month);
  const lines = inCurrency(readLines(databasePath, { from, to }), 'CAD');
  return lines.filter(({ date }) => date < addDays(from, days));
}
const expenses = (lines: LedgerLine[]) => lines.filter(({ countsAs }) => countsAs === 'expense');
const rootOf = ({ rootCategoryId }: LedgerLine) => rootCategoryId ?? 'none';

test('a month is compared with the one before it and with a year earlier', async ({
  page,
  app,
}) => {
  const now = expenses(linesOf(app.databasePath, lastMonth));
  const [largest] = spentBy(now, (line) => [rootOf(line)]);
  if (!largest) throw new Error('Nothing was spent last month');
  await page.goto('/reports');
  for (const [name, back] of [
    ['Prior period', 1],
    ['Same period last year', 12],
  ] as const) {
    const month = addPeriods(lastMonth, -back);
    const before = expenses(linesOf(app.databasePath, month));
    const own = before.filter((line) => rootOf(line) === largest.key);
    await compareWith(page, name);
    await expect(card(page, name)).toContainText(cad(spent(before)));
    await expect(card(page, 'Total spending')).toContainText(changeText(spent(now), spent(before)));
    await expect(row(page, largest.key)).toContainText(cad(largest.amount));
    await expect(row(page, largest.key)).toContainText(changeText(largest.amount, spent(own)));
    expect(await overflow(page)).toBe(0);

    // The figure of the other month opens its lines, and no others.
    await row(page, largest.key)
      .getByRole('button', { name: cad(spent(own)), exact: true })
      .last()
      .click();
    await expect(panel(page)).toContainText(`${cad(spent(own))}${own.length} line`);
    await expect(panel(page).getByRole('grid')).toHaveAttribute(
      'aria-rowcount',
      rowCount(own.length),
    );
    await expect(panel(page).locator(`tr[data-row="${own.at(-1)?.id}"]`)).toBeVisible();
    const { from, to } = periodRange(month);
    const link = panel(page).getByRole('link', { name: 'Open in Transactions' });
    await expect(link).toHaveAttribute('href', new RegExp(`date=${from}\\.\\.${to}`));
    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
  }
  // The largest category of this month, from the chart.
  const figures = section(page).getByRole('figure', { name: /^Spending by category, compared/ });
  await expect(figures.locator('.recharts-bar-rectangle').first()).toBeVisible();
  await figures
    .getByRole('button', { name: cad(largest.amount) })
    .first()
    .press('Enter');
  await expect(panel(page)).toContainText(cad(largest.amount));
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await compareWith(page, 'Nothing');
  await expect(card(page, 'Total spending')).not.toContainText(/Up |Down |No change/);
});

test('a month in progress is compared by the same days', async ({ page, app }) => {
  const days = daysInRange({ from: `${thisMonth}-01`, to: today() });
  const now = linesOf(app.databasePath, thisMonth, days);
  const before = linesOf(app.databasePath, lastMonth, days);
  await page.goto('/reports?type=net&date=recent-1-month&compare=prior');
  for (const [label, amountOf] of [
    ['Income', earned],
    ['Spending', spent],
    ['Net income', (lines: LedgerLine[]) => earned(lines) - spent(lines)],
  ] as const) {
    await expect(card(page, label)).toContainText(cad(amountOf(now)));
    await expect(card(page, label)).toContainText(changeText(amountOf(now), amountOf(before)));
  }
  expect(await overflow(page)).toBe(0);
});

test('two dates of choice are compared, in order only', async ({ page, app }) => {
  const [first, second] = [addPeriods(lastMonth, -3), addPeriods(lastMonth, -2)];
  await page.goto('/reports');
  await settled(page);
  await compareWith(page, 'Other dates');
  await page.getByRole('button', { name: /^Dates to compare with/ }).click();
  const [from, to] = [periodRange(first).from, periodRange(second).to];
  const field = (name: string) => panel(page).getByRole('textbox', { name, exact: true });
  await field('From').fill(to);
  await field('To').fill(from);
  await panel(page).getByRole('button', { name: 'Use this range' }).click();
  await expect(panel(page).getByRole('alert')).toHaveText('The range ends before it starts.');
  await field('From').fill(from);
  await field('To').fill(to);
  await panel(page).getByRole('button', { name: 'Use this range' }).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`compare=${from}\\.\\.${to}`));
  const before = [first, second].flatMap((month) => expenses(linesOf(app.databasePath, month)));
  await expect(card(page, 'Other dates')).toContainText(cad(spent(before)));
  await expect(page.getByRole('note')).toContainText('These are not equally long');
  expect(await overflow(page)).toBe(0);
});

test('a comparison is saved, opened again, exported and printed', async ({ page, freshApp }) => {
  const now = expenses(linesOf(freshApp.databasePath, lastMonth));
  const before = expenses(linesOf(freshApp.databasePath, addPeriods(lastMonth, -1)));
  await page.goto(`${freshApp.url}/reports?date=last-1-month&compare=prior`);
  await page.getByRole('button', { name: 'Save…' }).press('Enter');
  await page.getByRole('textbox', { name: 'Name' }).fill('Month by month');
  await page.getByRole('button', { name: 'Save', exact: true }).press('Enter');
  await expect(panel(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Month by month');

  await page.goto(`${freshApp.url}/reports/saved`);
  await page.getByRole('link', { name: 'Month by month', exact: true }).press('Enter');
  await expect(page).toHaveURL(/date=last-1-month.*compare=prior/);
  await expect(card(page, 'Prior period')).toContainText(cad(spent(before)));

  await page.getByRole('button', { name: 'Export' }).press('Enter');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('menuitem', { name: 'CSV, both periods in a row' }).press('Enter'),
  ]);
  expect(download.suggestedFilename()).toMatch(/^spending-by-category-.*-against-.*\.csv$/);
  const rows = readFileSync(await download.path(), 'utf8').split('\r\n');
  const total = rows.find((text) => text.startsWith('CAD,Total,'))?.split(',') ?? [];
  const [mine, theirs] = [spent(now), spent(before)];
  expect(total.slice(6, 9)).toEqual(
    [mine, theirs, mine - theirs].map((amount) => (amount / 100).toFixed(2)),
  );
  await page.getByRole('button', { name: 'Export' }).press('Enter');
  await page.getByRole('menuitem', { name: 'Print view' }).press('Enter');
  const sheet = page.getByRole('article');
  await expect(sheet.getByRole('row', { name: /^Total/ }).first()).toContainText(cad(theirs));
  await expect(sheet.getByRole('columnheader', { name: 'In percent' }).first()).toBeVisible();
});
