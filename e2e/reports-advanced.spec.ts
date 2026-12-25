import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { closeDatabase, openDatabase } from '../src/db/client';
import { ledgerLines } from '../src/server/lib/ledger';
import { addPeriods, periodOf, periodRange, today } from '../src/shared/dates';
import { filterFromParams, toLedgerFilter } from '../src/shared/filters';
import type { LedgerLine } from '../src/shared/ledger';
import { formatMoney } from '../src/shared/money';
import { expect, test } from './test';

const thisMonth = periodOf(today(), 'month');
const months = Array.from({ length: 12 }, (_, index) => addPeriods(thisMonth, index - 11));

/** Canadian spending of the last 12 months, straight from the database. */
function readSpending(databasePath: string): LedgerLine[] {
  const db = openDatabase(databasePath);
  try {
    const from = periodRange(months[0] as string).from;
    return ledgerLines(db, { scope: 'reports', from, to: today() }).filter(
      ({ currency, countsAs }) => currency === 'CAD' && countsAs === 'expense',
    );
  } finally {
    closeDatabase(db);
  }
}
const spent = (lines: LedgerLine[]) => lines.reduce((sum, { amount }) => sum - amount, 0);
const inMonth = (lines: LedgerLine[], month?: string) =>
  lines.filter(({ date }) => month && date.startsWith(month));
const money = (amount: number) => formatMoney(amount, 'CAD');

const matrix = (page: Page) => page.getByRole('grid', { name: /per month, CAD$/ });
const matrixRow = (page: Page, key: string) => matrix(page).locator(`tr[data-row="${key}"]`);
const settled = (page: Page) => expect(page.locator('[aria-busy=false]')).toBeVisible();
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('a table of categories by month adds up to the ledger', async ({ page, app }) => {
  const lines = readSpending(app.databasePath);
  await page.goto('/reports');
  await page.getByRole('radio', { name: 'By period' }).press('Space');
  await expect(page.getByRole('button', { name: 'Dates: Recent 12 months' })).toBeVisible();
  await expect(matrix(page).getByRole('columnheader')).toHaveCount(4 + 12);

  const roots = [...new Set(lines.map(({ rootCategoryId }) => rootCategoryId ?? 'none'))];
  const largest = roots
    .map((key) => ({ key, own: lines.filter((line) => (line.rootCategoryId ?? 'none') === key) }))
    .sort((a, b) => spent(b.own) - spent(a.own))
    .slice(0, 3);
  for (const { key, own } of [...largest, { key: 'total-row', own: lines }]) {
    const cell = (column: number) => matrixRow(page, key).locator(`[data-column="${column}"]`);
    await expect(cell(1)).toHaveText(money(spent(own)));
    // The month in progress is not in the average.
    const past = own.filter(({ date }) => !date.startsWith(thisMonth));
    await expect(cell(2)).toHaveText(money(Math.round(spent(past) / 11)));
    for (const [index, month] of months.entries()) {
      const inIt = inMonth(own, month);
      await expect(cell(4 + index)).toHaveText(inIt.length > 0 ? money(spent(inIt)) : '–');
    }
  }

  // It scrolls sideways inside its frame, with the names in place, and the page does not.
  const [first] = largest;
  await matrixRow(page, 'total-row').locator('[data-column="15"]').scrollIntoViewIfNeeded();
  await expect(matrixRow(page, 'total-row').getByRole('rowheader')).toBeInViewport();
  expect(await overflow(page)).toBe(0);
  // Its headings, which stay in place, go under the bar of the app and not over it.
  await matrix(page).evaluate((grid) => grid.scrollIntoView({ block: 'start' }));
  const isCovered = await page.evaluate(() => {
    const bar = document.querySelector('header.sticky');
    return bar?.checkVisibility() && !bar.contains(document.elementFromPoint(40, 10));
  });
  expect(isCovered).toBeFalsy();

  const last = inMonth(first?.own ?? [], months[10]);
  const figure = matrixRow(page, first?.key ?? '').locator('[data-column="14"] button');
  await figure.press('Enter');
  await expect(page.getByRole('dialog')).toContainText(
    `${money(spent(last))}${last.length} line${last.length === 1 ? '' : 's'}`,
  );
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(figure).toBeFocused();
  await page.keyboard.press('Control+End');
  await expect(matrixRow(page, 'total-row').locator('[data-column="15"] button')).toBeFocused();
});

test('a report is saved, and opened again from the list', async ({ page, freshApp }) => {
  await page.goto(`${freshApp.url}/reports?view=matrix&by=payee`);
  await page.getByRole('button', { name: 'Save…' }).press('Enter');
  await page.getByRole('textbox', { name: 'Name' }).fill('Payees by month');
  await page.getByRole('checkbox', { name: /^Pin it/ }).press('Space');
  await page.getByRole('button', { name: 'Save', exact: true }).press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Payees by month');
  const menuButton = page.getByRole('button', { name: 'This report' });
  await expect(menuButton).toBeFocused();

  await page.goto(`${freshApp.url}/reports`);
  await page.getByRole('link', { name: 'Saved reports' }).press('Enter');
  const listed = page.locator('[data-row]').filter({ hasText: 'Payees by month' });
  await expect(listed).toContainText('Spending by payee, per month');
  await page.getByRole('link', { name: 'Payees by month' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Payees by month');
  await expect(matrix(page).getByRole('columnheader').first()).toHaveText('Payee');
  // The rule is kept, not the dates.
  await expect(page).toHaveURL(/date=recent-12-month/);

  await page.getByRole('radio', { name: 'Year' }).press('Space');
  await page.getByRole('button', { name: 'Save changes' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
  await expect(menuButton).toBeFocused();
  // A copy, to delete while it is open.
  await menuButton.press('Enter');
  await page.getByRole('menuitem', { name: 'Save as new…' }).press('Enter');
  await page.getByRole('button', { name: 'Save', exact: true }).press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Payees by month copy');
  // The focus comes back while the dialog is still closing. A menu opened by then can lose it again.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(menuButton).toBeFocused();
  await menuButton.press('Enter');
  await page.getByRole('menuitem', { name: 'Delete…' }).press('Enter');
  await page.getByRole('button', { name: 'Delete report' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Reports');
  await expect(page.getByRole('button', { name: 'Save…' })).toBeFocused();
  await page.goto(`${freshApp.url}/reports/saved`);
  await expect(page.getByText('Spending by payee, per year')).toBeVisible();
  // The other one is from the demo data.
  for (const name of ['Payees by month', 'Eating out, month by month']) {
    await page.getByRole('button', { name: `Actions for ${name}` }).press('Enter');
    await page.getByRole('menuitem', { name: 'Delete…' }).press('Enter');
    await page.getByRole('button', { name: 'Delete report' }).press('Enter');
    await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);
  }
  await expect(page.getByRole('heading', { name: 'No saved reports yet' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your reports' })).toBeFocused();
  expect(await overflow(page)).toBe(0);
});

test('the export has the figures of the page', async ({ page, app }) => {
  const lines = readSpending(app.databasePath);
  await page.goto('/reports?view=matrix');
  await settled(page);
  await page.getByRole('button', { name: 'Export' }).press('Enter');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('menuitem', { name: /^CSV, a column per month/ }).press('Enter'),
  ]);
  expect(download.suggestedFilename()).toMatch(/^spending-by-category-.*\.csv$/);
  const rows = readFileSync(await download.path(), 'utf8').split('\r\n');
  expect(rows[0]).toMatch(/^\uFEFFCurrency,Row,Level,Group,Parent,Group id,Total,/);
  const total = rows.find((row) => row.startsWith('CAD,Total,'))?.split(',') ?? [];
  expect(total[6]).toBe((spent(lines) / 100).toFixed(2));
  expect(total.slice(-12)).toEqual(
    months.map((month) => (spent(inMonth(lines, month)) / 100).toFixed(2)),
  );
});

test('what is left out of reports can be counted, clearly marked', async ({ page }) => {
  await page.goto('/reports?date=recent-12-month');
  await settled(page);
  await expect(page.getByRole('note')).toHaveCount(0);
  await page.getByRole('switch', { name: 'Count what is left out of reports' }).press('Space');
  await expect(page.getByRole('note')).toContainText(
    /\d+ lines here are normally not in these figures\. A transfer counts/,
  );
  await expect(page).toHaveURL(/excluded=show/);
  await expect(page.getByText(/^Has \d+ lines? normally left out$/).first()).toBeAttached();
  // The lines behind a figure say so too, in the table and on the cards of a phone.
  await page.goto('/reports?date=recent-12-month&excluded=show&kind=transfer&currency=CAD');
  await expect(
    page.getByRole('dialog').getByText('Normally left out', { exact: true }).first(),
  ).toBeVisible();
});

test('the link to Transactions has the lines that are normally left out', async ({ page, app }) => {
  for (const params of ['&kind=expense', '&kind=expense&type=net', '']) {
    // The panel is open from the start, on the total.
    await page.goto(`/reports?date=recent-12-month&excluded=show&currency=CAD${params}`);
    const panel = page.getByRole('dialog');
    const link = panel.getByRole('link', { name: 'Open in Transactions' });
    const { searchParams } = new URL((await link.getAttribute('href')) ?? '', app.url);
    const filter = filterFromParams(Object.fromEntries(searchParams));
    const db = openDatabase(app.databasePath);
    const lines = ledgerLines(db, toLedgerFilter(filter, 'all', today()));
    closeDatabase(db);
    const text = await panel.getByText(/^[\d,]+ lines$/).textContent();
    const count = Number(text?.replace(/\D/g, ''));
    expect(lines.some(({ inReports }) => !inReports)).toBe(true);
    // It lists the same lines, or says that it has more.
    const isWider = await panel.getByText('cannot be narrowed to exactly these lines').isVisible();
    if (isWider) expect(lines.length).toBeGreaterThanOrEqual(count);
    else expect(lines.length).toBe(count);
    if (params) expect(isWider).toBe(false);
  }
});

test('the page itself prints no table with rows missing', async ({ page }) => {
  await page.goto('/reports?view=matrix&by=payee&amount=1000..');
  await settled(page);
  await page.getByRole('button', { name: 'Skip to the table' }).first().press('Enter');
  await expect(matrix(page).locator('[data-column="0"]').first()).toBeFocused();
  await matrixRow(page, 'total-row').locator('[data-column="1"] button').press('Enter');
  await expect(page.getByRole('dialog').getByRole('grid')).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('[data-slot=sheet-content]')).toBeHidden();
  await expect(page.locator('[data-slot=sheet-overlay]')).toBeHidden();
  await page.emulateMedia({ media: null });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.emulateMedia({ media: 'print' });
  await expect(matrix(page)).toBeHidden();
  await expect(page.getByRole('figure')).toHaveCount(0);
  await expect(
    page.getByText(
      /^Spending by payee, per month\. Recent 12 months: .* to .*\. Amount: 10\.00 or more\. .* then Print view/,
    ),
  ).toBeVisible();
  await expect(page.getByText('Total spending').first()).toBeVisible();
});

test('the print view is light, whole and without the app around it', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/reports?view=matrix');
  await settled(page);
  await page.getByRole('button', { name: 'Export' }).press('Enter');
  await page.getByRole('menuitem', { name: 'Print view' }).press('Enter');
  const sheet = page.getByRole('article');
  await expect(sheet.getByRole('table', { name: /, CAD, from / })).toBeVisible();
  await expect(sheet).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  expect(await overflow(page)).toBe(0);

  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('link', { name: 'Back to the report' })).toBeHidden();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
  await expect(sheet.locator('tbody tr').first()).toHaveCSS('break-inside', 'avoid');
  await page.emulateMedia({ media: null });
  const pdf = (await page.pdf({ preferCSSPageSize: true })).toString('latin1');
  // Every page is as wide as the sheet: none is left over after it.
  const boxes = [...pdf.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)];
  expect(boxes.length).toBeGreaterThan(1);
  for (const [, width, height] of boxes) expect(Number(width)).toBeGreaterThan(Number(height));
});
