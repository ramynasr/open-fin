import type { Locator, Page } from '@playwright/test';
import { closeDatabase, type Database, openDatabase } from '../src/db/client';
import { addAccount, addPayee, addTransaction } from '../src/server/lib/testing';
import { addMonths, today } from '../src/shared/dates';
import { formatMoney } from '../src/shared/money';
import { expect, test } from './test';

function withDatabase<T>(path: string, work: (db: Database) => T): T {
  const db = openDatabase(path);
  try {
    return work(db);
  } finally {
    closeDatabase(db);
  }
}

const register = (page: Page) => page.getByRole('treegrid', { name: 'Transactions' });
const row = (page: Page, text: string) =>
  register(page).locator('tr[data-row]').filter({ hasText: text });
const editor = (page: Page) => page.getByRole('dialog', { name: 'Edit transaction' });

/** Presses Tab until this has the focus, as someone without a mouse has to. */
async function tabTo(page: Page, target: Locator, key: 'Tab' | 'Shift+Tab' = 'Tab') {
  for (let presses = 0; presses < 60; presses += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  await expect(target).toBeFocused();
}

/** With the focus on a picker: opens it, searches and takes the first match. */
async function pick(page: Page, label: string, query: string) {
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: `Search: ${label}`, exact: true })).toBeFocused();
  await page.keyboard.type(query);
  await expect(page.getByRole('option').first()).toHaveAttribute('data-highlighted');
  await page.keyboard.press('Enter');
}

/** Neither the page nor anything inside `area` that scrolls does so sideways. */
const expectNoSidewaysScroll = async (page: Page, area?: Locator) => {
  const overflow = (element: Element) => element.scrollWidth - element.clientWidth;
  expect(await page.locator('html').evaluate(overflow)).toBeLessThanOrEqual(0);
  if (!area) return;
  const widths = await area.evaluate((element) =>
    [...element.querySelectorAll('*')]
      .filter((inner) => /auto|scroll/.test(getComputedStyle(inner).overflowX))
      .map((inner) => inner.scrollWidth - inner.clientWidth),
  );
  expect(widths.length).toBeGreaterThan(0);
  expect(Math.max(...widths)).toBeLessThanOrEqual(0);
};

/** What each category has in this account, from the tables: a split counts by its parts. */
const spentByCategory = (path: string, accountId: string) =>
  withDatabase(path, (db) =>
    db.$client
      .prepare(
        `select c.name, -sum(t.amount) as amount from transactions t
         join categories c on c.id = t.category_id
         where t.account_id = ? and t.deleted_at is null
           and not exists (select 1 from transactions part where part.parent_id = t.id)
         group by c.name order by amount desc`,
      )
      .all(accountId),
  ) as { name: string; amount: number }[];

test('a purchase is split three ways with the keyboard, and reports count each part', async ({
  page,
  app,
}) => {
  const payee = `Quayside Stores ${test.info().project.name}`;
  const account = withDatabase(app.databasePath, (db) => {
    const { id } = addAccount(db, { name: `Quayside ${test.info().project.name}` });
    const date = `${addMonths(today(), -1).slice(0, 7)}-10`;
    addTransaction(db, {
      accountId: id,
      date,
      amount: -10_000,
      payeeId: addPayee(db, payee).id,
    });
    return id;
  });
  await page.goto(`/transactions?account=${account}`);
  await expect(row(page, payee)).toBeVisible();
  await register(page).focus();
  await page.keyboard.press('Enter');
  const dialog = editor(page);
  await expect(dialog).toBeVisible();
  const amount = (part: number) => dialog.getByLabel(`Amount of part ${part}`, { exact: true });
  const category = (part: number) =>
    dialog.getByRole('combobox', { name: new RegExp(`^Category of part ${part}: `) });

  await tabTo(page, dialog.getByRole('button', { name: 'Split into parts' }));
  await page.keyboard.press('Enter');
  await expect(category(1)).toBeFocused();
  await pick(page, 'Category of part 1', 'groceries');
  await tabTo(page, amount(1));
  await page.keyboard.type('60');
  await tabTo(page, dialog.getByRole('button', { name: 'Add a part' }));
  await page.keyboard.press('Enter');
  await expect(category(3)).toBeFocused();
  await pick(page, 'Category of part 3', 'fuel');
  await tabTo(page, amount(3));
  await page.keyboard.type('15.51');
  await tabTo(page, category(2), 'Shift+Tab');
  await pick(page, 'Category of part 2', 'dining');
  // Not before the parts add up.
  await tabTo(page, amount(1), 'Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(dialog.getByText('Enter an amount')).toBeVisible();
  await expect(amount(2)).toBeFocused();
  await tabTo(page, dialog.getByRole('button', { name: 'Put the rest in the empty part' }));
  await page.keyboard.press('Enter');
  await expect(amount(2)).toHaveValue('24.49');
  await expect(amount(2)).toBeFocused();
  await expectNoSidewaysScroll(page, dialog);
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);

  // The keyboard is back in the table, where the parts open and close.
  await expect(register(page)).toBeFocused();
  await expect(row(page, payee)).toContainText('Split: ');
  await page.keyboard.press('ArrowRight');
  for (const [name, value] of [
    ['Groceries', '-$60.00'],
    ['Dining', '-$24.49'],
    ['Fuel', '-$15.51'],
  ] as const) {
    await expect(row(page, name).filter({ hasNotText: payee })).toContainText(value);
  }
  await expectNoSidewaysScroll(page);
  await expect(page.getByRole('group', { name: 'Totals' })).toContainText('1 transaction');
  await expect(page.getByRole('group', { name: 'Totals' })).toContainText('Net-$100.00');

  const parts = spentByCategory(app.databasePath, account);
  expect(parts.map(({ amount }) => amount)).toEqual([6000, 2449, 1551]);
  await page.goto(`/reports?account=${account}`);
  const report = page.getByRole('region', { name: 'Canadian dollars' });
  const opened = report.getByRole('button', { name: /^Hide parts of/ });
  const closed = report.getByRole('button', { name: /^Show parts of/ });
  // The categories are inside their main categories.
  await expect(closed).toHaveCount(2);
  await closed.first().click();
  await expect(opened).toHaveCount(1);
  await closed.first().click();
  for (const { name, amount } of parts) {
    const line = report.locator('tr[aria-level="2"]').filter({ hasText: name });
    await expect(line).toContainText(formatMoney(amount, 'CAD'));
  }
  await expect(page.getByText('Total spending').locator('..')).toContainText('$100.00');
});

test('a split gets another total, and is made whole again', async ({ page, app }) => {
  const payee = `Tidewater Supply ${test.info().project.name}`;
  const account = withDatabase(app.databasePath, (db) => {
    const accountId = addAccount(db, { name: `Tidewater ${test.info().project.name}` }).id;
    addTransaction(db, { accountId, amount: -9000, payeeId: addPayee(db, payee).id });
    return accountId;
  });
  await page.goto(`/transactions?account=${account}`);
  const open = () => row(page, payee).getByText(payee).click();
  const dialog = editor(page);
  const totals = page.getByRole('group', { name: 'Totals' });

  await open();
  await dialog.getByRole('button', { name: 'Split into parts' }).click();
  await dialog.getByLabel('Amount of part 1', { exact: true }).fill('100');
  // A discount: a part can go the other way.
  await dialog.getByRole('button', { name: 'Put the rest in the empty part' }).click();
  await expect(dialog.getByLabel('Amount of part 2', { exact: true })).toHaveValue('10.00');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(totals).toContainText(/In\s*\$10\.00/);
  await expect(totals).toContainText('Net-$90.00');

  await open();
  await dialog.getByLabel('Amount of part 1', { exact: true }).fill('120');
  await dialog.getByRole('button', { name: 'Make the amount -$110.00' }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(totals).toContainText('Net-$110.00');

  await open();
  await dialog.getByRole('button', { name: 'Remove the split' }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(page, payee)).not.toContainText('Split');
  await expect(totals).toContainText('Net-$110.00');
  const stored = withDatabase(app.databasePath, (db) =>
    db.$client.prepare('select amount from transactions where account_id = ?').all(account),
  );
  expect(stored).toEqual([{ amount: -11_000 }]);
});
