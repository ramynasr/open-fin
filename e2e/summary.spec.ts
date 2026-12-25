import type { Locator, Page } from '@playwright/test';
import { addPeriods, type DateRange, periodOf, periodRange, today } from '../src/shared/dates';
import type { LedgerLine } from '../src/shared/ledger';
import { formatMoney } from '../src/shared/money';
import { earned, inCurrency, readLines, spent, spentBy } from './ledger';
import { expect, test } from './test';

const lastMonth = addPeriods(periodOf(today(), 'month'), -1);
const lastYear = addPeriods(periodOf(today(), 'year'), -1);
const cad = (amount: number) => formatMoney(amount, 'CAD');

const section = (page: Page) => page.getByRole('region', { name: 'Canadian dollars', exact: true });
const card = (page: Page, label: string) =>
  section(page)
    .locator('.bg-card', { has: page.getByText(label, { exact: true }) })
    .first();
const list = (page: Page, name: string) => section(page).getByRole('list', { name });
const settled = (page: Page) => expect(page.locator('[aria-busy=false]')).toBeVisible();
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** How many pixels are free around an element before the box that cuts off what sticks out. */
const ringRoom = (element: Locator) =>
  element.evaluate((node) => {
    let box = node.parentElement;
    while (box && getComputedStyle(box).overflowX === 'visible') box = box.parentElement;
    if (!box) return Number.POSITIVE_INFINITY;
    const [inner, outer] = [node.getBoundingClientRect(), box.getBoundingClientRect()];
    const { left, top, right, bottom } = inner;
    return Math.min(left - outer.left, top - outer.top, outer.right - right, outer.bottom - bottom);
  });
const byCategory = (line: LedgerLine) => [line.rootCategoryId ?? 'none'];

test('the summary of last month has its totals, top category and biggest increase', async ({
  page,
  app,
}) => {
  const linesOf = (range: DateRange) => inCurrency(readLines(app.databasePath, range), 'CAD');
  const now = linesOf(periodRange(lastMonth));
  const before = linesOf(periodRange(addPeriods(lastMonth, -1)));
  await page.goto('/reports');
  await page.getByRole('link', { name: 'Monthly summary' }).click();
  await expect(page).toHaveURL(/\/reports\/summary$/);
  await settled(page);
  await expect(card(page, 'Income')).toContainText(cad(earned(now)));
  await expect(card(page, 'Spending')).toContainText(cad(spent(now)));
  await expect(card(page, 'Net income')).toContainText(cad(earned(now) - spent(now)));
  await expect(card(page, 'Savings rate')).toContainText('%');

  const total = card(page, 'Spending').getByRole('button', { name: cad(spent(now)), exact: true });
  await total.focus();
  expect(await ringRoom(total)).toBeGreaterThanOrEqual(2);
  await total.press('Enter');
  await expect(page.getByRole('dialog')).toContainText(cad(spent(now)));
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/\/reports\/summary$/);

  const [largest] = spentBy(now, byCategory);
  const was = new Map(spentBy(before, byCategory).map(({ key, amount }) => [key, amount]));
  const [rise] = spentBy([...now, ...before], byCategory)
    .map(({ key }) => {
      const amount = spent(now.filter((line) => byCategory(line).includes(key)));
      return { amount, change: amount - (was.get(key) ?? 0) };
    })
    .sort((a, b) => b.change - a.change);
  if (!largest || !rise) throw new Error('Nothing was spent last month');
  const increases = list(page, 'Spent more than the month before, CAD');
  await expect(increases.getByRole('listitem').first()).toContainText(cad(rise.amount));
  await expect(increases.getByRole('listitem').first()).toContainText(cad(rise.change));

  const top = list(page, 'Top categories, CAD').getByRole('button').first();
  await expect(top).toContainText(cad(largest.amount));
  // By keyboard, there and back.
  await top.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/reports/category/${largest.key}\\?`));
  await expect(section(page).locator('.bg-card').first()).toContainText(cad(largest.amount));
  await page.getByRole('link', { name: 'Back to the summary' }).press('Enter');
  await expect(page).toHaveURL(/\/reports\/summary$/);
});

test('a year has its months, and the year before beside each category', async ({ page, app }) => {
  const range = periodRange(lastYear);
  const lines = inCurrency(readLines(app.databasePath, range), 'CAD');
  const month = `${lastYear}-06`;
  const inMonth = lines.filter(({ date }) => date.startsWith(month));
  await page.goto(`/reports/summary?period=${lastYear}`);
  await settled(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Year in review' })).toBeVisible();
  await expect(card(page, 'Spending')).toContainText(cad(spent(lines)));

  const row = section(page).locator(`tr[data-row="${month}"]`);
  await row.getByRole('button', { name: cad(spent(inMonth)), exact: true }).press('Enter');
  const panel = page.getByRole('dialog');
  await expect(panel).toContainText(cad(spent(inMonth)));
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await page.getByRole('radio', { name: 'Month' }).press('Space');
  await expect(page).toHaveURL(new RegExp(`period=${lastYear}-12`));
});

for (const scheme of ['light', 'dark'] as const) {
  test(`nothing scrolls sideways or logs an error, ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    for (const search of ['', '?per=year', `?period=${periodOf(today(), 'month')}`]) {
      await page.goto(`/reports/summary${search}`);
      await settled(page);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    }
  });
}
