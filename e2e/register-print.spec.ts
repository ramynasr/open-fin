import type { Page } from '@playwright/test';
import { formatMoney } from '../src/shared/money';
import type { TransactionPage, TransactionTotals } from '../src/shared/transactions';
import { settle } from './pages';
import { register, withDatabase } from './register';
import { desktopOnly, expect, test } from './test';

const sheet = (page: Page) => page.getByRole('article');
const totals = (page: Page) => page.getByRole('group', { name: 'Totals' });

/** What the API gives for this search, page by page: the payee and the balance of each row, and the sums. */
async function fromApi(page: Page, search: string, url = '') {
  const balances: (number | null)[] = [];
  const payees: (string | null)[] = [];
  let cursor: string | null = null;
  do {
    const next: string = cursor ? `&cursor=${cursor}` : '';
    const answer = await page.request.get(`${url}/api/transactions?${search}&limit=200${next}`);
    const { items, nextCursor }: TransactionPage = await answer.json();
    payees.push(...items.map((row) => row.payeeName ?? row.originalDescription));
    balances.push(...items.map((row) => row.balance));
    cursor = nextCursor;
  } while (cursor);
  const answer = await page.request.get(`${url}/api/transactions/totals?${search}`);
  return { payees, balances, totals: (await answer.json()) as TransactionTotals };
}

test(
  'the print view of a filtered register has every row, on sheets without the app',
  desktopOnly,
  async ({ page }) => {
    const search = 'direction=out&date=recent-12-month&sort=payee&order=asc';
    const expected = await fromApi(page, search);
    // More than the register loads at first, and than one table of the sheet holds.
    expect(expected.payees.length).toBeGreaterThan(1000);

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(`/transactions?${search}`);
    await expect(totals(page)).toContainText('transactions');
    const shown = await totals(page).innerText();
    // The app stays, and with it a message that something can be undone.
    await page.evaluate(() => Object.assign(window, { isSameApp: true }));
    await page.getByRole('link', { name: 'Print', exact: true }).press('Enter');
    await expect(page).toHaveURL(/\/transactions\/print\?/);
    expect(await page.evaluate(() => 'isSameApp' in window)).toBe(true);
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
  },
);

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
  await expect(totals(page)).toContainText('transactions');
  const countOf = async () => (await totals(page).innerText()).split('\n')[0] ?? '';
  const all = await countOf();
  const box = page.getByRole('combobox', { name: 'Search transactions' });
  await box.fill('amount:>=50 is:cleared');
  await box.press('Enter');
  const link = page.getByRole('link', { name: 'Print', exact: true });
  await expect(link).toHaveAttribute('href', /status=cleared/);
  await expect.poll(countOf).not.toBe(all);
  const count = await countOf();
  await link.press('Enter');
  await settle(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Transactions in ${name}`);
  await expect(sheet(page)).toContainText('Amount: 50.00 or more. Status: Cleared. Printed ');
  expect(await countOf()).toBe(count);
  await expect(sheet(page).getByRole('columnheader', { name: 'Balance' }).first()).toBeVisible();
  await expect(sheet(page).locator('tbody td:last-child').first()).toHaveText(/\$/);
});

test(
  'a change while the sheet is read leaves no mix of before and after on it',
  desktopOnly,
  async ({ page, freshApp: { url, databasePath } }) => {
    const account = withDatabase(databasePath, (db) =>
      db.$client
        .prepare('select account_id from transactions group by 1 order by count(*) desc limit 1')
        .pluck()
        .get(),
    );
    const search = `account=${account}`;
    const first = await (
      await page.request.get(`${url}/api/transactions?${search}&limit=20`)
    ).json();
    const moved = first.items.find(({ status }: { status: string }) => status === 'cleared');
    let changes = 0;
    await page.route(/\/api\/transactions\?.*cursor=/, async (route) => {
      // A row of the page that was read moves below it, so the count and the sums stay the same.
      if (changes++ === 0) {
        const data = { date: '2020-01-01' };
        const change = await page.request.patch(`${url}/api/transactions/${moved.id}`, { data });
        expect(change.ok()).toBe(true);
      }
      await route.continue();
    });
    await page.goto(`${url}/transactions/print?${search}`);
    await settle(page);
    const expected = await fromApi(page, search, url);
    expect(expected.payees.length).toBeGreaterThan(500);
    const column = (number: number) =>
      sheet(page).locator(`tbody td:nth-child(${number})`).allTextContents();
    expect(await column(2)).toEqual(expected.payees);
    expect(await column(5)).toEqual(
      expected.balances.map((balance) => formatMoney(balance ?? 0, first.items[0].currency)),
    );
    await expect(sheet(page).locator('tbody tr').last()).toContainText('Jan 1, 2020');
  },
);
