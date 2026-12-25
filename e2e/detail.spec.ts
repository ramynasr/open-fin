import type { Page } from '@playwright/test';
import { addPeriods, periodOf, periodRange, today } from '../src/shared/dates';
import type { LedgerLine } from '../src/shared/ledger';
import { formatMoney } from '../src/shared/money';
import { earned, inCurrency, readLines, rowCount, spent, spentBy } from './ledger';
import { expect, test } from './test';

const thisMonth = periodOf(today(), 'month');
const lastMonth = addPeriods(thisMonth, -1);
const cad = (amount: number) => formatMoney(amount, 'CAD');
/** Rounded once, to a tenth of a percent, halves up. The numbers are whole, so nothing is lost. */
const share = (part: number, whole: number) =>
  `${(Math.floor((part * 2000 + whole) / (whole * 2)) / 10).toFixed(1)}%`;

const section = (page: Page) => page.getByRole('region', { name: 'Canadian dollars', exact: true });
const card = (page: Page, label: RegExp) =>
  section(page)
    .locator('.bg-card', { has: page.getByText(label) })
    .first();
const chart = (page: Page) => section(page).getByRole('figure');
const row = (page: Page, key: string) => section(page).locator(`tr[data-row="${key}"]`);
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const settled = (page: Page) => expect(page.locator('[aria-busy=false]')).toBeVisible();
/** All of the page, once nothing on it is loading. */
async function readText(page: Page): Promise<string> {
  await settled(page);
  const main = page.getByRole('main');
  await expect(main).not.toContainText(/Loading/);
  return main.innerText();
}
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const inMonth = (lines: LedgerLine[], month: string) =>
  lines.filter(({ date }) => date.startsWith(month));
/** The spending of the last thirteen months, this one among them. */
function readSpending(databasePath: string) {
  const { from } = periodRange(addPeriods(thisMonth, -12));
  return inCurrency(readLines(databasePath, { from, to: today() }), 'CAD').filter(
    ({ countsAs }) => countsAs === 'expense',
  );
}
/** The main category with sub-categories in which the most was spent last month. */
function largestCategory(lines: LedgerLine[]): string {
  const [first] = spentBy(
    inMonth(lines, lastMonth).filter(({ categoryPath }) => categoryPath.length > 1),
    ({ rootCategoryId }) => [rootCategoryId as string],
  );
  if (!first) throw new Error('Nothing was spent last month');
  return first.key;
}

test('a category opens from a report, with twelve monthly bars and its top payees', async ({
  page,
  app,
}) => {
  const all = readSpending(app.databasePath);
  const key = largestCategory(all);
  const lines = all.filter(({ rootCategoryId }) => rootCategoryId === key);
  const own = inMonth(lines, lastMonth);

  await page.goto('/reports');
  await row(page, key).click();
  await expect(page).toHaveURL(new RegExp(`/reports/category/${key}\\?`));
  await expect(card(page, /^Spent, /)).toContainText(cad(spent(own)));
  await expect(card(page, /^Share of all spending/)).toContainText(
    share(spent(own), spent(inMonth(all, lastMonth))),
  );

  const months = Array.from({ length: 12 }, (_, index) => addPeriods(lastMonth, index - 11));
  const amounts = months.map((month) => spent(inMonth(lines, month)));
  const average = Math.round(amounts.reduce((sum, amount) => sum + amount, 0) / 12);
  await expect(card(page, /^Average per month/)).toContainText(cad(average));
  await expect(chart(page).locator('.recharts-bar-rectangle')).toHaveCount(12);
  await expect(chart(page).getByRole('cell')).toHaveText([...amounts, average].map(cad));

  for (const payee of spentBy(own, ({ payeeId }) => [payeeId ?? 'none']).slice(0, 5)) {
    await expect(row(page, payee.key)).toContainText(cad(payee.amount));
  }
  const largest = own.map(({ amount }) => -amount).sort((a, b) => b - a);
  await expect(page.getByRole('list', { name: 'Largest lines, CAD' })).toContainText(
    cad(largest[0] as number),
  );
  const list = section(page).getByRole('grid', { name: /^Lines of / });
  await expect(list).toHaveAttribute('aria-rowcount', rowCount(own.length));
  expect(await overflow(page)).toBe(0);

  await page.getByRole('link', { name: 'Back to the report' }).click();
  await expect(page).toHaveURL('/reports');
});

test('the keyboard alone gets from a report to a month, the lines and the register', async ({
  page,
  app,
}) => {
  const all = readSpending(app.databasePath);
  const key = largestCategory(all);
  const lines = all.filter(({ rootCategoryId }) => rootCategoryId === key);
  const own = inMonth(lines, lastMonth);

  await page.goto(`/spending?period=${lastMonth}`);
  await settled(page);
  await section(page)
    .getByRole('treegrid', { name: /^Spending by category/ })
    .focus();
  // The rows are sorted by amount, and the first with sub-categories may not be on top.
  const place = spentBy(inMonth(all, lastMonth), (line) => [line.rootCategoryId ?? 'none']);
  for (let step = place.findIndex((group) => group.key === key); step > 0; step -= 1) {
    await page.keyboard.press('ArrowDown');
  }
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/reports/category/${key}\\?`));
  await expect(page.locator('main')).toBeFocused();
  await settled(page);

  // Tab goes on from the top of the page, to its way back first.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Back to Spending' })).toBeFocused();

  const month = addPeriods(lastMonth, -1);
  const before = inMonth(lines, month);
  await chart(page).getByRole('region').focus();
  await chart(page).getByRole('row').nth(11).getByRole('button').press('Enter');
  const panel = page.getByRole('dialog');
  await expect(panel).toContainText(cad(spent(before)));
  await expect(panel).toContainText(before.length === 1 ? '1 line' : `${before.length} lines`);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);

  await page.getByRole('button', { name: /^See the / }).press('Enter');
  await expect(section(page).getByRole('grid', { name: /^Lines of / })).toBeFocused();
  await page.getByRole('link', { name: 'Open in Transactions' }).press('Enter');
  await expect(page).toHaveURL(/\/transactions\?/);
  const params = new URL(page.url()).searchParams;
  const { from, to } = periodRange(lastMonth);
  expect([params.get('category'), params.get('date')]).toEqual([key, `${from}..${to}`]);
  await page.goBack();
  await page.getByRole('link', { name: 'Back to Spending' }).press('Enter');
  await expect(page).toHaveURL(`/spending?period=${lastMonth}`);
  await expect(page.getByRole('main')).toBeFocused();
  expect(own.length).toBeGreaterThan(0);
});

test('one sub-category, a payee in it and a tag each have their own figures', async ({
  page,
  app,
}) => {
  const all = readSpending(app.databasePath);
  const key = largestCategory(all);
  const last = inMonth(all, lastMonth);
  const [part] = spentBy(
    last.filter(({ rootCategoryId }) => rootCategoryId === key),
    ({ categoryPath }) => [categoryPath[1] ?? `own_${key}`],
  );
  if (!part) throw new Error('No sub-category');
  await page.goto(`/reports/category/${key}?date=last-1-month`);
  // Until the names are there the heading is a general one.
  await expect(row(page, part.key)).toBeVisible();
  const name = await heading(page).innerText();
  await row(page, part.key).click();
  await expect(page).toHaveURL(new RegExp(`/reports/category/${part.key}\\?`));
  await expect(card(page, /^Spent, /)).toContainText(cad(part.amount));
  await expect(page.getByRole('link', { name, exact: true })).toBeVisible();

  // A payee with spending in another category as well, so that the filter makes a difference.
  const pairs = last.flatMap(({ payeeId, categoryId }) => {
    if (!payeeId || !categoryId) return [];
    const whole = last.filter((line) => line.payeeId === payeeId);
    const here = whole.filter(({ categoryPath }) => categoryPath.includes(categoryId));
    return [{ payeeId, categoryId, whole: spent(whole), here: spent(here) }];
  });
  const payee = pairs.find(({ whole, here }) => here > 0 && whole > 0 && whole !== here);
  if (!payee) throw new Error('No payee has spending in two categories');
  await page.goto(`/reports/category/${payee.categoryId}?date=last-1-month`);
  await row(page, payee.payeeId).click();
  await expect(page).toHaveURL(new RegExp(`/reports/payee/${payee.payeeId}\\?`));
  // Only its part in the category, as the filter says.
  await expect(card(page, /^Spent, /)).toContainText(cad(payee.here));
  await page.getByRole('button', { name: 'Clear all' }).press('Enter');
  await expect(card(page, /^Spent, /)).toContainText(cad(payee.whole));

  const [tag] = spentBy(
    all.filter(({ tagIds }) => tagIds.length > 0),
    ({ tagIds }) => tagIds,
  );
  if (!tag) throw new Error('No tag');
  await page.goto(`/reports/tag/${tag.key}`);
  await expect(card(page, /^Spent, /)).toContainText(cad(tag.amount));
  await expect(chart(page).getByRole('row')).toHaveCount(15);
});

test('income has its own words and signs', async ({ page, app }) => {
  const { from } = periodRange(addPeriods(thisMonth, -12));
  const income = inCurrency(readLines(app.databasePath, { from, to: today() }), 'CAD').filter(
    ({ countsAs, rootCategoryId }) => countsAs === 'income' && rootCategoryId,
  );
  const key = income[0]?.rootCategoryId;
  if (!key) throw new Error('Nothing was earned');
  const own = income.filter(({ rootCategoryId }) => rootCategoryId === key);
  await page.goto(`/reports/category/${key}`);
  await expect(card(page, /^Received, /)).toContainText(cad(earned(own)));
  await expect(section(page).getByRole('figure', { name: /^Income by month/ })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Largest lines, CAD' })).not.toContainText('-');
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`fits the screen, and is the same after a reload: ${colorScheme}`, async ({ page, app }) => {
    await page.emulateMedia({ colorScheme });
    const all = readSpending(app.databasePath);
    const key = largestCategory(all);
    const [payee] = spentBy(all, ({ payeeId }) => [payeeId ?? 'none']);
    for (const path of [
      `category/${key}`,
      `category/${key}?date=all`,
      `payee/${payee?.key}?date=recent-1-year`,
      'category/none?type=income&excluded=show',
    ]) {
      await page.goto(`/reports/${path}`);
      const before = await readText(page);
      await expect(page.locator('html')).toHaveClass(
        colorScheme === 'dark' ? /dark/ : /^((?!dark).)*$/,
      );
      expect(await overflow(page), path).toBe(0);
      await page.reload();
      expect(await readText(page)).toBe(before);
    }
  });
}
