import type { Page } from '@playwright/test';
import { closeDatabase, type Database, openDatabase } from '../src/db/client';
import { setOpeningBalance } from '../src/server/lib/anchors';
import { accountBalance } from '../src/server/lib/ledger';
import { addAccount, addPayee, addTransaction } from '../src/server/lib/testing';
import { addMonths, today } from '../src/shared/dates';
import { formatMoney } from '../src/shared/money';
import { expect, test } from './test';

/** Reads or prepares records beside the running server. */
function withDatabase<T>(path: string, work: (db: Database) => T): T {
  const db = openDatabase(path);
  try {
    return work(db);
  } finally {
    closeDatabase(db);
  }
}

const rows = (page: Page) => page.locator('tr[data-row]');
const row = (page: Page, text: string) => rows(page).filter({ hasText: text });
const totals = (page: Page) => page.getByRole('group', { name: 'Totals' });
const picker = (page: Page, label: string) =>
  page.getByRole('dialog').getByRole('combobox', { name: new RegExp(`^${label}: `) });

/** Opens a picker, searches and takes the first match, all with the keyboard. */
async function choose(page: Page, label: string, query: string) {
  await picker(page, label).press('Enter');
  await expect(page.getByRole('combobox', { name: `Search: ${label}`, exact: true })).toBeFocused();
  await page.keyboard.type(query);
  await expect(page.getByRole('option').first()).toHaveAttribute('data-highlighted');
  await page.keyboard.press('Enter');
}

test('an expense is added with the keyboard and changes the balance', async ({ page, app }) => {
  const account = withDatabase(app.databasePath, (db) => {
    const { id } = addAccount(db, { name: `Lantern Account ${test.info().project.name}` });
    setOpeningBalance(db, id, today(), 50_000);
    return { id, name: `Lantern Account ${test.info().project.name}` };
  });
  const balance = () =>
    withDatabase(app.databasePath, (db) => accountBalance(db, account.id, today()));
  expect(balance()).toBe(50_000);

  await page.goto('/transactions');
  await page.getByRole('button', { name: 'Add transaction' }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Add a transaction' });
  await expect(dialog.getByLabel('Payee')).toBeFocused();
  await page.keyboard.type('Lantern Books');
  await dialog.getByLabel('Amount', { exact: true }).fill('24.95');
  await choose(page, 'Account', 'lantern');
  await choose(page, 'Category', 'groc');
  await dialog.getByLabel('Notes').fill('Read on the ferry');
  await dialog.getByLabel('Notes').press('Tab');
  await dialog.getByRole('button', { name: 'Add transaction' }).press('Enter');
  await expect(dialog).toHaveCount(0);

  await expect(row(page, 'Lantern Books').first()).toContainText('-$24.95');
  expect(balance()).toBe(47_505);

  // The register of this account alone, reached with a link.
  await page.goto(`/transactions?account=${account.id}`);
  await expect(totals(page)).toContainText('1 transaction');
  await row(page, 'Lantern Books').click();
  const editor = page.getByRole('dialog', { name: 'Edit transaction' });
  await expect(editor.getByLabel('Amount', { exact: true })).toHaveValue('24.95');
  await editor.getByRole('button', { name: 'Money out, change to in' }).click();
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor).toHaveCount(0);
  await expect(totals(page)).toContainText(/In\s*\$24\.95/);
  expect(balance()).toBe(52_495);
});

test('two categories and a date range add up in the footer', async ({ page, app }) => {
  await page.goto('/transactions');
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Filters' });
  await choose(page, 'Category', 'groceries');
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('dining');
  await expect(page.getByRole('option', { name: /^Dining/ })).toHaveAttribute('data-highlighted');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await panel.getByRole('button', { name: /^Date: / }).click();
  await page.getByRole('button', { name: 'Last quarter' }).click();
  await panel.getByRole('button', { name: 'Apply' }).click();
  await expect(panel).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).searchParams.get('date')).toBe('last-1-quarter');

  // Straight from the tables: the first and last day of the quarter before this one.
  const thisQuarter = `${today().slice(0, 5)}${String(Math.floor((Number(today().slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, '0')}-01`;
  const expected = withDatabase(app.databasePath, (db) =>
    db.$client
      .prepare(
        `select a.currency, count(distinct coalesce(t.parent_id, t.id)) as count, sum(t.amount) as net
         from transactions t
         join accounts a on a.id = t.account_id
         join categories c on c.id = t.category_id
         left join transactions p on p.id = t.parent_id
         where c.name in ('Groceries', 'Dining') and t.date >= ? and t.date < ?
           and t.deleted_at is null and p.deleted_at is null
         group by a.currency order by a.currency`,
      )
      .all(addMonths(thisQuarter, -3), thisQuarter),
  ) as { currency: 'CAD' | 'USD'; count: number; net: number }[];
  const count = expected.reduce((sum, part) => sum + part.count, 0);
  expect(count).toBeGreaterThan(20);
  await expect(totals(page)).toContainText(`${count} transactions`);
  for (const { currency, net } of expected) {
    await expect(totals(page)).toContainText(`Net${formatMoney(net, currency)}`);
  }
});

test('a deleted transaction comes back with Undo', async ({ page, app }) => {
  const payee = `Bramble Lodge ${test.info().project.name}`;
  withDatabase(app.databasePath, (db) => {
    const accountId = addAccount(db, { name: 'Bramble Account' }).id;
    addTransaction(db, { accountId, amount: -12_300, payeeId: addPayee(db, payee).id });
  });
  await page.goto('/transactions');
  await page.getByRole('searchbox').fill(payee.toLowerCase());
  await expect(totals(page)).toContainText('1 transaction');
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe(payee.toLowerCase());

  // The second click of a double click lands beside the editor, which stays open.
  await row(page, payee).dblclick();
  await expect(page.getByRole('dialog', { name: 'Edit transaction' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('Nothing matches')).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(row(page, payee)).toContainText('-$123.00');
});

test('every seeded row can be scrolled to, and few are drawn at once', async ({ page }) => {
  await page.goto('/transactions?order=asc');
  await expect(rows(page).first()).toBeVisible();
  await expect(totals(page)).toContainText(/\d transactions/);
  const text = (await totals(page).innerText()).replaceAll(',', '');
  const count = Number(/^\d+/.exec(text)?.[0]);
  expect(count).toBeGreaterThan(5000);
  const grid = page.getByRole('grid', { name: 'Transactions' });
  await expect(async () => {
    await grid.evaluate((table) => {
      const frame = table.parentElement as HTMLElement;
      frame.scrollTop = frame.scrollHeight;
    });
    // Unknown, so -1, for as long as there are more rows to load.
    expect(Number(await grid.getAttribute('aria-rowcount'))).toBeGreaterThan(count);
  }).toPass({ intervals: [50] });
  await expect(rows(page).last()).toBeVisible();
  expect(await rows(page).count()).toBeLessThan(60);
});

test('a filter with many accounts does not make the page scroll sideways', async ({
  page,
  app,
}) => {
  const ids = withDatabase(app.databasePath, (db) =>
    db.$client.prepare('select id from accounts order by sort_order limit 6').pluck().all(),
  );
  await page.goto(`/transactions?account=${ids.join('.')}`);
  await expect(page.getByRole('button', { name: /^Remove Account: / })).toBeVisible();
  await expect(rows(page).first()).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

test('the order and the search live in the URL', async ({ page }) => {
  await page.goto('/transactions?sort=amount&q=parsnip');
  await expect(page.getByRole('searchbox')).toHaveValue('parsnip');
  const amounts = async () => {
    const texts = await rows(page).allInnerTexts();
    return texts.map((text) => Number(/-?\$[\d,.]+/.exec(text)?.[0].replaceAll(/[$,]/g, '')));
  };
  await expect(rows(page).first()).toBeVisible();
  const found = await amounts();
  expect(found).toEqual(found.toSorted((a, b) => b - a));
  await page.getByRole('button', { name: 'Remove Text: “parsnip”' }).click();
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await expect.poll(() => new URL(page.url()).search).toBe('?sort=amount');
});
