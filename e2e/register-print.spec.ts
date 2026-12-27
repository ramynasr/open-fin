import type { Page } from '@playwright/test';
import type { TransactionPage, TransactionTotals } from '../src/shared/transactions';
import { settle } from './pages';
import { register } from './register';
import { expect, test } from './test';

const isPhone = () => test.info().project.name === 'phone';
const sheet = (page: Page) => page.getByRole('article');
const totals = (page: Page) => page.getByRole('group', { name: 'Totals' });

/** What the API gives for this search, page by page: the payee of each row, and the sums. */
async function fromApi(page: Page, search: string) {
  const payees: (string | null)[] = [];
  let cursor: string | null = null;
  do {
    const next: string = cursor ? `&cursor=${cursor}` : '';
    const answer = await page.request.get(`/api/transactions?${search}&limit=200${next}`);
    const { items, nextCursor }: TransactionPage = await answer.json();
    payees.push(...items.map((row) => row.payeeName ?? row.originalDescription));
    cursor = nextCursor;
  } while (cursor);
  const answer = await page.request.get(`/api/transactions/totals?${search}`);
  return { payees, totals: (await answer.json()) as TransactionTotals };
}

test('the print view of a filtered register has every row, on sheets without the app', async ({
  page,
}) => {
  test.skip(isPhone(), 'The paper is the same on every screen.');
  const search = 'direction=out&date=recent-12-month&sort=payee&order=asc';
  const expected = await fromApi(page, search);
  // More than the register loads at first, and than one table of the sheet holds.
  expect(expected.payees.length).toBeGreaterThan(1000);

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(`/transactions?${search}`);
  await expect(totals(page)).toContainText('transactions');
  const shown = await totals(page).innerText();
  await page.getByRole('link', { name: 'Print', exact: true }).press('Enter');
  await expect(page).toHaveURL(/\/transactions\/print\?/);
  await settle(page);

  await expect(totals(page)).toHaveText(shown, { useInnerText: true });
  expect(expected.payees).toHaveLength(expected.totals.count);
  expect(await sheet(page).locator('tbody td:nth-child(2)').allTextContents()).toEqual(
    expected.payees,
  );
  await expect(sheet(page)).toContainText('Recent 12 months: ');
  await expect(sheet(page)).toContainText('Payee, A to Z. ');
  await expect(sheet(page)).toContainText('Money out. Printed ');
  await expect(sheet(page)).toHaveCSS('background-color', 'rgb(255, 255, 255)');

  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('link', { name: 'Back to the transactions' })).toBeHidden();
  await expect(page.getByRole('button')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
  await expect(sheet(page).locator('tbody tr').first()).toHaveCSS('break-inside', 'avoid');
  await expect(sheet(page).locator('thead').first()).toHaveCSS('display', 'table-header-group');
  await page.emulateMedia({ media: null });
  const pdf = (await page.pdf({ preferCSSPageSize: true })).toString('latin1');
  const boxes = [...pdf.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)];
  // Some 30 rows fit on a sheet.
  expect(boxes.length).toBeGreaterThan(expected.payees.length / 40);
  for (const [, width, height] of boxes) expect(Number(width)).toBeGreaterThan(Number(height));

  await page.getByRole('link', { name: 'Back to the transactions' }).press('Enter');
  await expect(register(page)).toBeVisible();
  await expect(totals(page)).toHaveText(shown, { useInnerText: true });
});

test('the register says on its own paper that it has only the rows on screen', async ({ page }) => {
  await page.goto('/transactions');
  await settle(page);
  const note = page.getByText(
    'This page prints only the rows that are on screen. For every transaction of this list, choose Print beside Export.',
  );
  await expect(note).toBeHidden();
  await page.emulateMedia({ media: 'print' });
  await expect(note).toBeVisible();
  // Before the list.
  const top = async (part: ReturnType<typeof register>) => (await part.boundingBox())?.y ?? 0;
  expect(await top(note)).toBeLessThan(await top(register(page)));
});

test('the register of one account prints as it is narrowed there, with its balances', async ({
  page,
}) => {
  const { accounts } = await (await page.request.get('/api/reference')).json();
  const [{ id, name }] = accounts;
  await page.goto(`/accounts/${id}`);
  const box = page.getByRole('combobox', { name: 'Search transactions' });
  await box.fill('is:cleared');
  await box.press('Enter');
  const link = page.getByRole('link', { name: 'Print', exact: true });
  await expect(link).toHaveAttribute('href', /status=cleared/);
  const count = (await totals(page).innerText()).split('\n')[0] ?? '';
  await link.press('Enter');
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Transactions in ${name}`);
  await expect(sheet(page)).toContainText('Status: Cleared. Printed ');
  await expect(totals(page)).toContainText(count);
  await expect(sheet(page).getByRole('columnheader', { name: 'Balance' }).first()).toBeVisible();
  await expect(sheet(page).locator('tbody td:last-child').first()).toHaveText(/\$/);
});
