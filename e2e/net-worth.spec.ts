import type { Page } from '@playwright/test';
import { closeDatabase, openDatabase } from '../src/db/client';
import { addAccount } from '../src/server/lib/testing';
import { addMonths, today } from '../src/shared/dates';
import { type Currency, formatMoney } from '../src/shared/money';
import { askedDay } from '../src/shared/net-worth';
import { formatDate } from '../src/web/lib/date-text';
import { expect, test } from './test';

/** The seeded accounts all have a balance to begin with, so a later balance is that plus what moved. */
function netFromSql(path: string, day: string, currency: Currency, without = ''): number {
  const db = openDatabase(path);
  try {
    return db.$client
      .prepare(
        `select sum(
           (select balance from account_balance_anchors where account_id = a.id order by date limit 1)
           + (select coalesce(sum(amount), 0) from transactions t
              where t.account_id = a.id and t.parent_id is null and t.deleted_at is null
                and t.date <= :day))
         from accounts a
         where a.currency = :currency and a.name <> :without and a.exclude_from_net_worth = 0
           and exists (select 1 from account_balance_anchors where account_id = a.id)`,
      )
      .pluck()
      .get({ day, currency, without }) as number;
  } finally {
    closeDatabase(db);
  }
}

const cad = (amount: number) => formatMoney(amount, 'CAD');
const section = (page: Page, name = 'Canadian dollars') =>
  page.getByRole('region', { name, exact: true });
/** The headline figure with its change. */
const net = (page: Page, currency: Currency = 'CAD') =>
  page.getByText(`Net worth today, ${currency}`).locator('..');
const chart = (page: Page, name = 'Net worth over time, CAD') => page.getByRole('figure', { name });
const choose = (page: Page, name: string) =>
  page.getByRole('radio', { name, exact: true }).press('Space');
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('the net of all records is drawn over 24 months, per currency', async ({
  page,
  freshApp: { url, databasePath },
}) => {
  await page.goto(`${url}/net-worth?range=all`);
  const names = { CAD: 'Canadian dollars', USD: 'US dollars' } as const;
  for (const currency of ['CAD', 'USD'] as const) {
    await expect(net(page, currency)).toContainText(
      formatMoney(netFromSql(databasePath, today(), currency), currency),
    );
    const drawn = section(page, names[currency]).getByRole('figure');
    await expect(drawn.locator('.recharts-line-curve')).toHaveCount(1);
    const rows = drawn.getByRole('row');
    // The heading, the opening balances, the ends of the months between, and today.
    expect(await rows.count()).toBeGreaterThanOrEqual(25);
    for (const row of [rows.nth(1), rows.nth(13), rows.last()]) {
      const [label = '', amount] = await row.locator('th, td').allInnerTexts();
      const day = new Date(`${label} 12:00 UTC`).toISOString().slice(0, 10);
      expect(formatDate(day)).toBe(label);
      expect(amount, label).toBe(formatMoney(netFromSql(databasePath, day, currency), currency));
    }
  }
  expect(await overflow(page)).toBe(0);
});

test('each range starts where it says, and the URL keeps it', async ({
  page,
  freshApp: { url, databasePath },
}) => {
  await page.goto(`${url}/net-worth`);
  for (const [name, range] of [
    ['Past month', '1m'],
    ['Year to date', 'ytd'],
    ['Past year', '1y'],
  ] as const) {
    await choose(page, name);
    const from = askedDay(range, today()) as string;
    await expect(net(page)).toContainText(`since ${formatDate(from)}`);
    const [start, end] = [from, today()].map((day) => netFromSql(databasePath, day, 'CAD'));
    await expect(net(page)).toContainText(cad(Math.abs((end ?? 0) - (start ?? 0))));
    await expect(chart(page).getByRole('row').nth(1)).toContainText(
      `${formatDate(from)}${cad(start ?? 0)}`,
    );
  }
  await choose(page, 'Past 5 years');
  await expect(section(page).getByText(/^Records begin on /)).toBeVisible();
  await expect(section(page)).not.toContainText('%');
  await choose(page, 'Assets and debts');
  await expect(
    chart(page, 'Assets and debts over time, CAD').locator('.recharts-line'),
  ).toHaveCount(2);
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Past 5 years' })).toBeChecked();
  await expect(chart(page, 'Assets and debts over time, CAD')).toBeVisible();
  expect(await overflow(page)).toBe(0);
});

test('an account is left out with the keyboard, which changes the total and lasts', async ({
  page,
  freshApp: { url, databasePath },
}) => {
  const name = 'Rainy Day Savings';
  await page.goto(`${url}/net-worth`);
  const all = cad(netFromSql(databasePath, today(), 'CAD'));
  const less = cad(netFromSql(databasePath, today(), 'CAD', name));
  await expect(net(page)).toContainText(all);
  const counts = page.getByRole('switch', { name: `Count ${name} in net worth` });
  const isPhone = (page.viewportSize()?.width ?? 0) < 640;
  const press = async () => {
    // Cards have the switch itself as a Tab stop, the table a key for it.
    if (isPhone) {
      await expect(counts).toHaveAttribute('tabindex', '0');
      return counts.press('Space');
    }
    const table = page.getByRole('grid', { name: 'Accounts in net worth, CAD' });
    await table.focus();
    await page.keyboard.press('Home');
    const row = page.locator('tr', { has: counts });
    await expect(async () => {
      const active = await table.getAttribute('aria-activedescendant');
      if (active !== (await row.getAttribute('id'))) await page.keyboard.press('ArrowDown');
      expect(await table.getAttribute('aria-activedescendant')).toBe(await row.getAttribute('id'));
    }).toPass();
    await page.keyboard.press('c');
  };

  await press();
  await expect(net(page)).toContainText(less);
  await expect(counts).not.toBeChecked();
  await page.reload();
  await expect(net(page)).toContainText(less);

  await page.goto(`${url}/accounts`);
  await page.getByRole('button', { name: `Actions for ${name}` }).press('Enter');
  await expect(page.getByRole('menuitemcheckbox', { name: 'Net worth' })).toBeChecked();
  await page.goto(`${url}/net-worth`);
  await expect(counts).not.toBeChecked();
  await press();
  await expect(net(page)).toContainText(all);
});

test('a transfer out of the accounts that count lowers the total, one between them does not', async ({
  page,
  freshApp: { url, databasePath },
}) => {
  const db = openDatabase(databasePath);
  const ids = new Map(
    db.query.accounts
      .findMany()
      .sync()
      .map(({ name, id }) => [name, id]),
  );
  const away = addAccount(db, { name: 'Harbour jar', excludeFromNetWorth: true });
  closeDatabase(db);
  const move = async (toAccountId: string | undefined, amount: number) => {
    for (const [accountId, sign] of [
      [ids.get('Everyday Chequing'), -1],
      [toAccountId, 1],
    ] as const) {
      const response = await page.request.post(`${url}/api/transactions`, {
        data: { accountId, date: today(), amount: sign * amount, payeeName: 'Between accounts' },
      });
      expect(response.ok()).toBe(true);
    }
  };
  const before = netFromSql(databasePath, today(), 'CAD');
  await move(ids.get('Rainy Day Savings'), 300_00);
  await page.goto(`${url}/net-worth`);
  await expect(net(page)).toContainText(cad(before));
  await move(away.id, 45_00);
  await page.reload();
  await expect(net(page)).toContainText(cad(before - 45_00));
});

test('a closed account counts for the days it was open', async ({
  page,
  freshApp: { url, databasePath },
}) => {
  const db = openDatabase(databasePath);
  const card = db.query.accounts
    .findMany()
    .sync()
    .find(({ name }) => name === 'Travel Card');
  closeDatabase(db);
  if (!card) throw new Error('No such account');
  await page.goto(`${url}/net-worth?range=1m`);
  const start = netFromSql(databasePath, addMonths(today(), -1), 'CAD');
  await expect(chart(page).getByRole('row').nth(1)).toContainText(cad(start));
  const closed = await page.request.patch(`${url}/api/accounts/${card.id}`, {
    data: { closed: true },
  });
  expect(closed.ok()).toBe(true);
  await page.reload();
  await expect(section(page).getByText(`Closed on ${formatDate(today())}`)).toBeVisible();
  await expect(chart(page).getByRole('row').nth(1)).toContainText(cad(start));
  await expect(net(page)).toContainText(
    cad(netFromSql(databasePath, today(), 'CAD', 'Travel Card')),
  );
});

test('figures that could not be refreshed stay, and say so until they are', async ({
  page,
  consoleErrors,
  freshApp: { url, databasePath },
}) => {
  let isBroken = false;
  await page.route('**/api/net-worth?*', (route) => {
    if (!isBroken) return route.continue();
    const error = { code: 'validation', message: 'Refused by the test' };
    return route.fulfill({ status: 400, json: { error } });
  });
  await page.goto(`${url}/net-worth`);
  const before = netFromSql(databasePath, today(), 'CAD');
  await expect(net(page)).toContainText(cad(before));
  const notice = page.getByText(
    'These figures could not be refreshed, so they may be out of date.',
  );
  await expect(notice).toHaveCount(0);

  // A change from elsewhere, which the page learns of when the owner comes back to it.
  const db = openDatabase(databasePath);
  const everyday = db.query.accounts
    .findMany()
    .sync()
    .find(({ name }) => name === 'Everyday Chequing');
  closeDatabase(db);
  const added = await page.request.post(`${url}/api/transactions`, {
    data: { accountId: everyday?.id, date: today(), amount: -45_00, payeeName: 'Harbour Bakery' },
  });
  expect(added.ok()).toBe(true);
  isBroken = true;
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  );
  await expect(notice).toBeVisible();
  await expect(net(page)).toContainText(cad(before));
  expect(await overflow(page)).toBe(0);

  const again = page.getByRole('button', { name: 'Try again' });
  await again.focus();
  const asked = page.waitForResponse('**/api/net-worth?*');
  await page.keyboard.press('Enter');
  await asked;
  await expect(again).toBeEnabled();
  await expect(again).toBeFocused();
  await expect(notice).toBeVisible();

  isBroken = false;
  await page.keyboard.press('Enter');
  await expect(notice).toHaveCount(0);
  await expect(again).toHaveCount(0);
  await expect(page.getByRole('main')).toBeFocused();
  await expect(net(page)).toContainText(cad(before - 45_00));
  const refused = expect.stringContaining('a status of 400');
  expect(consoleErrors.splice(0)).toEqual([refused, refused]);
});
