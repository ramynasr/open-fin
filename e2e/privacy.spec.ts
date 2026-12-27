import type { Page } from '@playwright/test';
import { closeDatabase, openDatabase } from '../src/db/client';
import { addAccount, addPayee, addTransaction } from '../src/server/lib/testing';
import { addressOf, appPages, settle, uploadStatement } from './pages';
import { quiet } from './quiet';
import { expect, test } from './test';

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 640;

/** The amounts that anyone could read on the page or hear from it, wherever they are written. */
const amountsOn = (page: Page) =>
  page.evaluate(() => {
    const money = /(?:US)?\$\s?\d[\d,.]*|(?<![\d.,-])\d[\d,]*\.\d\d(?![\d%.])/g;
    const texts = [document.title];
    for (const element of document.querySelectorAll('body *')) {
      if (element.closest('script, style')) continue;
      // Joined, because React writes a figure and the text after it, such as a "%", apart.
      const own = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE);
      texts.push(own.map((node) => node.textContent).join(''));
      for (const name of ['aria-label', 'aria-valuetext', 'aria-description', 'title', 'alt']) {
        texts.push(element.getAttribute(name) ?? '');
      }
      if (element instanceof HTMLInputElement) texts.push(element.value);
      if (element instanceof HTMLTextAreaElement) texts.push(element.value);
    }
    return [...new Set(texts.flatMap((text) => text.match(money) ?? []))];
  });

/** What the filter, the grouping and the view can do to pages with figures. */
const views = [
  '/calendar?view=month',
  '/transactions?amount=1000..500000',
  '/transactions?category=none',
  '/transactions/print?amount=1000..500000&date=recent-2-month',
  '/spending?view=shares',
  '/spending?view=flow',
  '/spending?view=grid',
  '/spending?view=list',
  '/spending?by=tag&compare=average-3',
  '/reports/category/none',
  '/reports?date=recent-6-month&view=matrix',
  '/reports?date=recent-6-month&type=net',
  '/reports?date=recent-1-month&compare=prior',
  '/reports?date=recent-1-month&compare=last-year&view=matrix',
  '/reports/print?date=recent-1-month&compare=prior',
  '/reports?date=recent-6-month&by=payee&refunds=separate&amount=1000..500000',
  '/reports/print?date=recent-6-month&view=matrix&amount=1000..500000',
];

test('no page shows an amount while amounts are hidden', async ({ page, freshApp }) => {
  test.setTimeout(240_000);
  await uploadStatement(page, freshApp.url);
  const transactions = `${freshApp.url}/api/transactions`;
  const { items } = await (await page.request.get(transactions)).json();
  expect((await page.request.delete(`${transactions}/${items[0].id}`)).ok()).toBe(true);
  const pages = appPages().map((one) => addressOf(one, freshApp.databasePath).path);
  const all = [...pages, ...views];
  const hide = (hideAmounts: boolean) =>
    page.request.patch(`${freshApp.url}/api/data/preferences`, { data: { hideAmounts } });

  // First that amounts are found where there are some. Else a page that is empty would pass.
  const withAmounts = [
    '/',
    '/transactions',
    '/transactions/transfers',
    '/transactions/deleted',
    '/accounts',
    '/trackers',
    '/calendar',
    '/recurring',
    '/net-worth',
    '/goals',
    '/spending',
    '/reports',
    '/reports/summary',
    ...views,
  ];
  for (const path of withAmounts) {
    await page.goto(freshApp.url + path);
    await settle(page);
    expect((await amountsOn(page)).length, `amounts on ${path}`).toBeGreaterThan(0);
  }

  await hide(true);
  for (const path of all) {
    await page.goto(freshApp.url + path);
    await settle(page);
    // How a file is read, with examples from it.
    if (path.startsWith('/settings/import/')) {
      await expect(page.getByRole('region', { name: 'Rows', exact: true })).toContainText('••••');
      await page.getByRole('button', { name: 'Change this' }).click();
    }
    const shown = await amountsOn(page);
    // How to write numbers is told with an example, which is nobody's amount.
    const example = path.startsWith('/settings/import/') ? '1,234.56' : null;
    expect(
      shown.filter((text) => text !== example),
      path,
    ).toEqual([]);

    // The tooltip and the line under the pointer of each chart.
    for (const chart of await page.locator('main .recharts-surface:visible').all()) {
      if (isPhone(page)) break;
      await chart.hover({ force: true });
      expect(await amountsOn(page), `chart on ${path}`).toEqual([]);
    }
  }
});

test('panels and forms keep hidden amounts to themselves', async ({ page, freshApp }) => {
  await page.request.patch(`${freshApp.url}/api/data/preferences`, { data: { hideAmounts: true } });
  const opened = async (what: string) => {
    await expect(page.getByRole('dialog')).toBeVisible();
    await quiet(page);
    expect(await amountsOn(page), what).toEqual([]);
  };

  const db = openDatabase(freshApp.databasePath);
  const card = { name: 'Card', type: 'credit_card', creditLimit: 500_000 } as const;
  const { id: accountId } = addAccount(db, card);
  addTransaction(db, { accountId, amount: -9000, payeeId: addPayee(db, 'Tidewater').id });
  closeDatabase(db);
  await page.goto(`${freshApp.url}/transactions?account=${accountId}`);
  await settle(page);
  await page.getByRole('treegrid', { name: 'Transactions' }).focus();
  await page.keyboard.press('Enter');
  await opened('editing a transaction');
  await page.getByRole('button', { name: 'Split into parts' }).click();
  // Parts that do not add up are told in figures too.
  const part = page.getByLabel('Amount of part 1', { exact: true });
  await part.fill('1.23');
  await part.blur();
  await opened('a split that does not add up');

  await page.goto(`${freshApp.url}/reports?date=recent-6-month&currency=CAD`);
  await expect(page.getByRole('dialog').getByRole('grid')).toBeVisible();
  await opened('the lines behind a figure');

  await page.goto(`${freshApp.url}/transactions?amount=1050..500050`);
  await settle(page);
  await expect(page.getByRole('combobox', { name: 'Search transactions' })).toHaveValue(
    'amount:••••',
  );

  await page.getByRole('button', { name: 'Saved', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Save this filter…' }).click();
  await expect(page.getByRole('dialog').getByText('amount:')).toHaveText('amount:••••');
  await page.keyboard.press('Escape');
  // Typing takes the place of the amounts that focus brings back, and a space hides nothing less.
  const search = page.getByRole('combobox', { name: 'Search transactions' });
  await search.fill('amount:> 1234');
  await expect(search).toHaveValue('amount:> 1234');
  await search.blur();
  await expect(search).toHaveValue('amount:••••');

  // The rules of the seed data have no amounts.
  const compare = { is: 'greater', value: 1234 };
  const rule = {
    name: 'Larger ones',
    conditions: { amount: { direction: 'out', compare } },
    actions: { reviewed: true },
  };
  const added = await page.request.post(`${freshApp.url}/api/rules`, { data: rule });
  expect(added.ok()).toBe(true);
  await page.goto(`${freshApp.url}/settings/rules`);
  await settle(page);
  await expect(page.getByText('Money out of more than ••••').first()).toBeVisible();
  expect(await amountsOn(page), 'a rule about amounts').toEqual([]);
  await page.getByRole('button', { name: 'Actions for Larger ones' }).click();
  await page.getByRole('menuitem', { name: /^Edit/ }).click();
  await expect(page.getByRole('list', { name: 'Some of the matches' })).toBeVisible();
  await opened('editing a rule, with its matches');

  // What a bank sent, with its balance.
  await page.goto(`${freshApp.url}/settings/connections`);
  await settle(page);
  await page
    .getByRole('button', { name: /^(Check|See) \d+ rows? of/ })
    .first()
    .click();
  const sent = page.getByRole('dialog').getByRole('region', { name: 'Balance' });
  await expect(sent).toContainText('••••');
  await opened('what a bank sent');

  await page.goto(`${freshApp.url}/accounts/${accountId}`);
  await settle(page);
  await page
    .getByRole('button', { name: /^Actions for/ })
    .first()
    .click();
  await page.getByRole('menuitem', { name: /^Edit/ }).click();
  await opened('editing an account');
  const limit = page.getByLabel('Credit limit');
  await expect(limit).toHaveValue('••••');
  await limit.focus();
  await expect(limit).toHaveValue('5,000.00');
  await page.keyboard.type('75');
  await expect(limit).toHaveValue('75');
});

test('the switch hides amounts at once, stays after a reload, and shows them again', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/accounts`);
  await settle(page);
  expect((await amountsOn(page)).length).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Hide amounts' }).press('Enter');
  await expect(page.getByText('Amount hidden').first()).toBeAttached();
  expect(await amountsOn(page)).toEqual([]);
  await page.reload();
  await settle(page);
  expect(await amountsOn(page)).toEqual([]);

  // Files are for the owner. The page that offers them says that they have the amounts.
  const text = await (await page.request.get(`${freshApp.url}/api/data/export`)).text();
  expect(text).toMatch(/"amount":-?\d+/);
  await page.getByRole('button', { name: 'Show amounts' }).press('Enter');
  await expect(page.getByText('Amount hidden')).toHaveCount(0);
});

test('amounts stay hidden while a choice from before is still being saved', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/accounts`);
  await settle(page);
  expect((await amountsOn(page)).length).toBeGreaterThan(0);
  const holds = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const waiting = holds.map(({ promise }) => promise);
  await page.route('**/api/data/preferences', async (route) => {
    await waiting.shift();
    await route.continue();
  });
  await page.getByRole('button', { name: 'Use dark theme' }).click();
  await page.getByRole('button', { name: 'Hide amounts' }).click();
  await expect(page.getByText('Amount hidden').first()).toBeAttached();
  for (const { resolve } of holds) {
    const saved = page.waitForResponse('**/api/data/preferences');
    resolve();
    await (await saved).finished();
    await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
    expect(await amountsOn(page)).toEqual([]);
  }
  await page.reload();
  await settle(page);
  expect(await amountsOn(page)).toEqual([]);
});

test('another open browser hides and shows amounts too, without being touched', async ({
  page,
  browser,
  freshApp,
}) => {
  const context = await browser.newContext();
  await context.clock.install();
  const other = await context.newPage();
  await other.goto(`${freshApp.url}/accounts`);
  await settle(other);
  expect((await amountsOn(other)).length).toBeGreaterThan(0);

  await page.goto(`${freshApp.url}/accounts`);
  for (const [button, count] of [
    ['Hide amounts', 0],
    ['Show amounts', 1],
  ] as const) {
    const saved = page.waitForResponse(
      (answer) =>
        answer.url().endsWith('/api/data/preferences') && answer.request().method() === 'PATCH',
    );
    await page.getByRole('button', { name: button }).click();
    await saved;
    await context.clock.fastForward(15_000);
    await expect.poll(async () => Math.min((await amountsOn(other)).length, 1), button).toBe(count);
  }
  await context.close();
});
