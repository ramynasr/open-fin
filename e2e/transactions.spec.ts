import type { Page } from '@playwright/test';
import { setOpeningBalance } from '../src/server/lib/anchors';
import { accountBalance } from '../src/server/lib/ledger';
import { addAccount, addPayee, addTransaction } from '../src/server/lib/testing';
import { addDays, addMonths, today } from '../src/shared/dates';
import { formatMoney } from '../src/shared/money';
import { holdFades, letGo } from './fade';
import { changeDatabase, expectNoSidewaysScroll, tabTo, withDatabase } from './register';
import { desktopOnly, expect, test } from './test';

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
  const account = changeDatabase(app.databasePath, (db) => {
    const { id } = addAccount(db, { name: `Lantern Account ${test.info().project.name}` });
    setOpeningBalance(db, id, today(), 50_000);
    return { id, name: `Lantern Account ${test.info().project.name}` };
  });
  const balance = () =>
    withDatabase(app.databasePath, (db) => accountBalance(db, account.id, today()));
  expect(balance()).toBe(50_000);

  // The new row can be far down the whole register, below everything that is pending.
  const payee = `Lantern Books ${test.info().project.name}`;
  await page.goto(`/transactions?q=${encodeURIComponent(payee)}`);
  await expect(page.getByText('Nothing matches')).toBeVisible();
  await page.getByRole('button', { name: 'Add transaction' }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Add a transaction' });
  await expect(dialog.getByLabel('Payee')).toBeFocused();
  await page.keyboard.type(payee);
  await dialog.getByLabel('Amount', { exact: true }).fill('24.95');
  await choose(page, 'Account', 'lantern');
  await choose(page, 'Category', 'groc');
  await dialog.getByLabel('Notes').fill('Read on the ferry');
  await dialog.getByLabel('Notes').press('Tab');
  await dialog.getByRole('button', { name: 'Add transaction' }).press('Enter');
  await expect(dialog).toHaveCount(0);

  await expect(row(page, payee)).toContainText('-$24.95');
  expect(balance()).toBe(47_505);

  // The register of this account alone, reached with a link.
  await page.goto(`/transactions?account=${account.id}`);
  await expect(totals(page)).toContainText('1 transaction');
  await row(page, payee).getByText(payee).click();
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
    await expect(totals(page)).toContainText(`Net ${formatMoney(net, currency)}`);
  }
});

test('a deleted transaction comes back with Undo', async ({ page, app }) => {
  const payee = `Bramble Lodge ${test.info().project.name}`;
  changeDatabase(app.databasePath, (db) => {
    const accountId = addAccount(db, { name: 'Bramble Account' }).id;
    addTransaction(db, { accountId, amount: -12_300, payeeId: addPayee(db, payee).id });
  });
  await page.goto('/transactions');
  await page.getByRole('combobox', { name: 'Search transactions' }).fill(payee.toLowerCase());
  await expect(totals(page)).toContainText('1 transaction');
  await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe(payee.toLowerCase());

  // The second click of a double click lands beside the editor, which stays open.
  await row(page, payee).getByText(payee).dblclick();
  await expect(page.getByRole('dialog', { name: 'Edit transaction' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('Nothing matches')).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(row(page, payee)).toContainText('-$123.00');
});

test('what was deleted waits in the bin, to be restored or deleted for good', async ({
  page,
  freshApp,
}) => {
  const long = `Marigold${'Hardware'.repeat(18)}`;
  const names = ['Marigold Books', 'Marigold Cinema', long];
  changeDatabase(freshApp.databasePath, (db) => {
    const accountId = addAccount(db, { name: 'Marigold Account' }).id;
    for (const name of names) {
      addTransaction(db, { accountId, amount: -12_300, payeeId: addPayee(db, name).id });
    }
  });
  const stored = () =>
    withDatabase(freshApp.databasePath, (db) =>
      db.$client
        .prepare(
          `select p.name from transactions t join payees p on p.id = t.payee_id
           where p.name like 'Marigold%' order by p.name`,
        )
        .pluck()
        .all(),
    );
  await page.goto(`${freshApp.url}/transactions?q=marigold`);
  await expect(totals(page)).toContainText('3 transactions');
  await page.getByRole('checkbox', { name: 'Select all loaded rows' }).click();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('You can also restore them later, under Deleted.')).toBeVisible();

  await page.getByRole('link', { name: 'Deleted' }).click();
  await expect(page).toHaveURL(`${freshApp.url}/transactions/deleted`);
  // Long after the message with Undo.
  await page.reload();
  await expect(rows(page)).toHaveCount(3);
  await expect(row(page, 'Marigold Books')).toContainText('-$123.00');
  await expect(row(page, 'Marigold Books')).toContainText('Marigold Account');
  const size = page.viewportSize() ?? { width: 1280, height: 800 };
  for (const width of [size.width, 768]) {
    await page.setViewportSize({ ...size, width });
    await expect(rows(page)).toHaveCount(3);
    await expectNoSidewaysScroll(page);
  }
  await page.setViewportSize(size);

  // With the keyboard alone: the table keeps the focus when the row is gone.
  await page.getByRole('grid', { name: 'Deleted transactions' }).focus();
  while (!(await row(page, 'Marigold Books').getAttribute('data-active'))) {
    await page.keyboard.press('ArrowDown');
  }
  await page.keyboard.press('m');
  await page.getByRole('menuitem', { name: 'Restore' }).press('Enter');
  await expect(page.getByText('Marigold Books is restored')).toBeVisible();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByRole('grid', { name: 'Deleted transactions' })).toBeFocused();

  await page.getByRole('button', { name: 'Empty the bin…' }).click();
  const question = page.getByRole('alertdialog', { name: 'Empty the bin?' });
  await expect(question).toContainText('This deletes 2 transactions for good.');
  expect(stored()).toHaveLength(3);
  await question.getByRole('button', { name: 'Empty the bin' }).click();
  await expect(page.getByRole('heading', { name: 'The bin is empty' })).toBeVisible();
  expect(stored()).toEqual(['Marigold Books']);

  await page.getByRole('link', { name: 'All transactions' }).click();
  await page.getByRole('combobox', { name: 'Search transactions' }).fill('marigold');
  await expect(row(page, 'Marigold Books')).toContainText('-$123.00');
  await expect(totals(page)).toContainText('1 transaction');
});

test(
  'the bin is worked by key, and the focus stays with what is left',
  desktopOnly,
  async ({ page, freshApp }) => {
    changeDatabase(freshApp.databasePath, (db) => {
      const accountId = addAccount(db, { name: 'Marigold Account' }).id;
      // The last deleted comes first.
      const names = ['Aster', 'Birch', 'Clover', 'Daisy', 'Elder', 'Fern', 'Gorse'];
      for (const [index, name] of names.entries()) {
        const deletedAt = `${addDays(today(), -index)}T12:00:00.000Z`;
        addTransaction(db, { accountId, amount: -100, payeeId: addPayee(db, name).id, deletedAt });
      }
    });
    await page.goto(`${freshApp.url}/transactions/deleted`);
    await expect(rows(page)).toHaveCount(7);
    const grid = page.getByRole('grid', { name: 'Deleted transactions' });
    const focused = page.locator(':focus');
    const press = async (...keys: string[]) => {
      for (const key of keys) await page.keyboard.press(key);
    };
    const expectActive = (name: string) => expect(row(page, name)).toHaveAttribute('data-active');

    const stops = [
      page.getByRole('link', { name: 'All transactions' }),
      page.getByRole('button', { name: 'Empty the bin…' }),
      grid,
      page.getByRole('checkbox', { name: 'Select all loaded rows' }),
      ...['Date', 'Payee', 'Amount', 'Account', 'Deleted'].map((name) =>
        grid.getByRole('button', { name, exact: true }),
      ),
    ];
    await page.locator('main').focus();
    for (const stop of stops) {
      await press('Tab');
      await expect(stop).toBeFocused();
    }
    await press('Tab');
    await expect(page.locator('main').locator(':focus'), 'no row is a stop').toHaveCount(0);

    await grid.focus();
    await press('ArrowDown', 'ArrowDown');
    await expectActive('Clover');
    const question = page.getByRole('alertdialog', { name: 'Delete Clover for good?' });
    const askAbout = async () => {
      await press('m');
      await expect(page.getByRole('menuitem', { name: 'Restore' })).toBeFocused();
      await press('End', 'Enter');
      await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
    };
    await askAbout();
    await press('Escape');
    await expect(question).toHaveCount(0);
    await expect(grid).toBeFocused();
    await expectActive('Clover');
    await askAbout();
    await press('Tab');
    await expect(focused).toHaveText('Delete for good');
    await press('Enter');
    await expect(rows(page)).toHaveCount(6);
    await expect(question).toHaveCount(0);
    await expect(grid).toBeFocused();
    // The keys go on from the rows in view.
    await expectActive('Aster');

    const restore = async () => {
      await press('m');
      await expect(page.getByRole('menuitem', { name: 'Restore' })).toBeFocused();
      await press('Enter');
    };
    // The row can be gone before its menu has faded out, and takes that along.
    const fades = await holdFades(page);
    await restore();
    await expect(rows(page)).toHaveCount(5);
    await expect(page.locator('[role=menu]')).toHaveCount(0);
    await expect(grid).toBeFocused();
    await expectActive('Birch');
    await fades.evaluate((style) => style.parentNode?.removeChild(style));

    // Or after it, when the server takes its time. Then the next key shows a row, and does nothing to it.
    let answer = () => {};
    const isAnswered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const isChange = (url: URL) => url.pathname.startsWith('/api/transactions');
    await page.route(isChange, async (route) => {
      if (route.request().method() !== 'GET') await isAnswered;
      await route.continue();
    });
    await restore();
    await expect(page.locator('[role=menu]')).toHaveCount(0);
    await expect(grid).toBeFocused();
    await expect(rows(page)).toHaveCount(5);
    answer();
    await expect(rows(page)).toHaveCount(4);
    await expect(grid).toBeFocused();
    await expect(page.locator('tr[data-active]')).toHaveCount(0);
    await press('Space');
    await expectActive('Daisy');
    await expect(row(page, 'Daisy')).toHaveAttribute('aria-selected', 'false');

    // The buttons for a selection go along with its rows.
    await press('Space', 'ArrowDown', 'Space');
    await tabTo(page, page.getByRole('button', { name: 'Restore', exact: true }));
    await press('Enter');
    await expect(rows(page)).toHaveCount(2);
    await expect(grid).toBeFocused();
    await expectActive('Fern');
    await press('Space');
    const purge = page.getByRole('button', { name: 'Delete for good…', exact: true });
    await tabTo(page, purge);
    await press('Enter');
    await expect(focused).toHaveText('Cancel');
    await press('Escape');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(purge).toBeFocused();
    await press('Enter');
    await expect(focused).toHaveText('Cancel');
    await press('Tab', 'Enter');
    await expect(rows(page)).toHaveCount(1);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(grid).toBeFocused();

    // Without a table, what is around it has the focus.
    await restore();
    await expect(page.getByRole('heading', { name: 'The bin is empty' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'The bin' })).toBeFocused();
  },
);

test('every row can be scrolled to, and few are drawn at once', async ({ page, app }) => {
  await page.goto('/transactions?order=asc');
  await expect(rows(page).first()).toBeVisible();
  const count = withDatabase(app.databasePath, (db) =>
    db.$client
      .prepare('select count(*) from transactions where deleted_at is null and parent_id is null')
      .pluck()
      .get(),
  ) as number;
  // Far more than a screen holds, and well under what the seed gives on any date.
  expect(count).toBeGreaterThan(1000);
  await expect(totals(page)).toContainText(`${count.toLocaleString('en-CA')} transactions`);
  const grid = page.getByRole('treegrid', { name: 'Transactions' });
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
  await expect(page.getByRole('combobox', { name: 'Search transactions' })).toHaveValue('parsnip');
  const amounts = async () => {
    const texts = await rows(page).allInnerTexts();
    return texts.map((text) => Number(/-?\$[\d,.]+/.exec(text)?.[0].replaceAll(/[$,]/g, '')));
  };
  await expect(rows(page).first()).toBeVisible();
  const found = await amounts();
  expect(found).toEqual(found.toSorted((a, b) => b - a));
  await page.getByRole('button', { name: 'Remove Text: “parsnip”' }).click();
  await expect(page.getByRole('combobox', { name: 'Search transactions' })).toHaveValue('');
  await expect.poll(() => new URL(page.url()).search).toBe('?sort=amount');
});

/** Adds rows of a payee of this test's own, and an account to find them by. */
const addRows = (path: string, payee: string, count: number) =>
  changeDatabase(path, (db) => {
    const accountId = addAccount(db, { name: `${payee} account` }).id;
    const payeeId = addPayee(db, payee).id;
    db.transaction((tx) => {
      for (let index = 0; index < count; index += 1) {
        addTransaction(tx, { accountId, payeeId, amount: -100 - index });
      }
    });
    return accountId;
  });

/** How many rows there are for each value of an expression, straight from the tables. */
const counts = (path: string, expression: string, where: string) =>
  withDatabase(path, (db) =>
    Object.fromEntries(
      db.$client
        .prepare(
          `select ${expression} as value, count(*) as count
           from transactions t left join categories c on c.id = t.category_id
           where t.deleted_at is null and ${where} group by 1`,
        )
        .raw()
        .all() as [string, number][],
    ),
  );
const selectRow = (page: Page, index: number) =>
  rows(page).nth(index).getByRole('checkbox').click();
const clickIn = (page: Page, button: string) =>
  page.getByRole('dialog').getByRole('button', { name: button, exact: true }).click();

const isPhone = () => test.info().project.name === 'phone';

/**
 * The message on screen, once it has stopped moving, covers none of these buttons. This compares
 * places, because a click would scroll the page until the button is free.
 */
async function expectClearOfMessage(page: Page, buttons: (string | RegExp)[]) {
  const message = page.locator('[data-sonner-toast]').first();
  await message.evaluate((toast) => Promise.all(toast.getAnimations().map((a) => a.finished)));
  const box = await message.boundingBox();
  for (const name of buttons) {
    const other = await page.getByRole('button', { name, exact: true }).first().boundingBox();
    if (!box || !other) throw new Error(`The message or ${name} is not on screen`);
    const isClear =
      box.y >= other.y + other.height ||
      other.y >= box.y + box.height ||
      box.x >= other.x + other.width ||
      other.x >= box.x + box.width;
    expect(isClear, `${name} is not covered`).toBe(true);
  }
}

test('a message in the dialog leaves its title and buttons free', async ({ page }) => {
  await page.goto('/transactions');
  await page.getByRole('button', { name: 'Add transaction' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a transaction' });
  await dialog.getByLabel('Amount').fill('4.20');
  await choose(page, 'Account', 'everyday');
  await dialog.getByRole('button', { name: 'Save and add another' }).click();
  await expect(page.getByText('The transaction is added')).toBeVisible();
  await expectClearOfMessage(page, ['Close', 'Cancel', 'Save and add another']);
  const title = await dialog.getByRole('heading').first().boundingBox();
  const message = await page.locator('[data-sonner-toast]').boundingBox();
  expect(message?.y).toBeGreaterThan((title?.y ?? 0) + (title?.height ?? 0));
});

test(
  'messages below a bar stay where they are when the mouse is on them',
  desktopOnly,
  async ({ page, app }) => {
    const others = Array.from({ length: 8 }, (_, index) => `Number ${index}`);
    const account = changeDatabase(app.databasePath, (db) => {
      const accountId = addAccount(db, { name: 'Hover Account' }).id;
      for (const name of ['Alder', 'Birch', 'Cedar', ...others]) {
        const payeeId = addPayee(db, `${name} Hover`).id;
        addTransaction(db, { accountId, amount: -500, payeeId, date: today() });
      }
      return accountId;
    });
    await page.goto(`/transactions?account=${account}`);
    await expect(rows(page)).toHaveCount(11);
    for (const name of ['Alder', 'Birch']) {
      await row(page, name).getByRole('checkbox').click();
      await page.getByRole('button', { name: 'More' }).click();
      await page.getByRole('menuitem', { name: 'Delete' }).click();
      await expect(row(page, name)).toHaveCount(0);
    }
    await row(page, 'Cedar').getByRole('checkbox').click();

    const messages = page.locator('[data-sonner-toast]');
    const settled = () =>
      messages.evaluateAll((all) =>
        Promise.all(all.flatMap((one) => one.getAnimations().map((a) => a.finished))),
      );
    await expect(messages).toHaveCount(2);
    await settled();
    // The messages fit under the bar while they are stacked, and not once they are spread.
    const bar = await page.locator('[data-bottom-bar]').boundingBox();
    const front = await messages.first().boundingBox();
    if (!bar || !front) throw new Error('The bar or the message is not on screen');
    const spread = 2 * (front.height + 14);
    expect(bar.y + bar.height).toBeLessThan(800 - 16 - front.height - 14);
    expect(bar.y + bar.height).toBeGreaterThan(800 - 16 - spread);

    await page.mouse.move(front.x + 20, front.y + front.height / 2);
    const places = await messages.first().evaluate(async (message) => {
      const seen = new Set<number>();
      const until = performance.now() + 700;
      while (performance.now() < until) {
        await new Promise(requestAnimationFrame);
        seen.add(Math.round(message.getBoundingClientRect().bottom));
      }
      return [...seen];
    });
    expect(places).toEqual([Math.round(front.y + front.height)]);
    // The older one is further up, and both take a click where they are.
    for (const left of [1, 0]) {
      // The last one fits under the bar, and only goes there in the frame after the other one is gone.
      const rests = left === 1 ? front.y + front.height : 800 - 16;
      await expect
        .poll(async () => {
          await settled();
          const box = await messages.first().boundingBox();
          return box && Math.round(box.y + box.height);
        })
        .toBe(Math.round(rests));
      const undo = await messages.last().getByRole('button', { name: 'Undo' }).boundingBox();
      if (!undo) throw new Error('There is no Undo');
      await page.mouse.move(undo.x + undo.width / 2, undo.y + undo.height / 2, { steps: 5 });
      await page.mouse.down();
      await page.mouse.up();
      await expect(messages).toHaveCount(left);
    }
    await expect(rows(page)).toHaveCount(11);
  },
);

test('three rows get another category and a tag in bulk', async ({ page, app }) => {
  // More rows than fit, so that the selection bar is at the bottom of the screen.
  const account = addRows(app.databasePath, `Pebble Stop ${test.info().project.name}`, 40);
  await page.goto(`/transactions?account=${account}`);
  for (const index of [0, 1, 3]) await selectRow(page, index);
  await expect(page.getByText('3 rows selected')).toBeVisible();

  await page.getByRole('button', { name: 'Category', exact: true }).click();
  await choose(page, 'Category', 'groceries');
  await clickIn(page, 'Change category');
  await expect(page.getByText('3 transactions changed')).toBeVisible();
  await expectClearOfMessage(page, [
    ...['Category', 'Tags', 'Mark reviewed', 'More', 'Clear selection'],
    ...(isPhone() ? ['Open menu', /^Use .* theme$/] : []),
  ]);
  await expect(rows(page).filter({ hasText: 'Groceries' })).toHaveCount(3);

  await page.getByRole('button', { name: 'Tags', exact: true }).click();
  await choose(page, 'Tags to add', 'cottage');
  await page.keyboard.press('Escape');
  await clickIn(page, 'Change tags');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const own = `t.account_id = '${account}'`;
  expect(counts(app.databasePath, "coalesce(c.name, 'none')", own)).toEqual({
    Groceries: 3,
    none: 37,
  });
  const tags = `(select group_concat(g.name) from transaction_tags tt
    join tags g on g.id = tt.tag_id where tt.transaction_id = t.id)`;
  expect(
    counts(app.databasePath, `c.name || ' ' || ${tags}`, `${own} and c.id is not null`),
  ).toEqual({ 'Groceries Cottage': 3 });
});

test('everything that matches is changed, also what is not loaded, and nothing else', async ({
  page,
  app,
}) => {
  const payee = `Quill Post ${test.info().project.name}`;
  const account = addRows(app.databasePath, payee, 450);
  const isOwn = `t.account_id = '${account}'`;
  const others = () => counts(app.databasePath, 't.flag', `not ${isOwn}`);
  const before = others();

  await page.goto(`/transactions?q=${encodeURIComponent(payee)}`);
  await expect(totals(page)).toContainText('450 transactions');
  await page.getByRole('checkbox', { name: 'Select all loaded rows' }).click();
  await page.getByRole('button', { name: 'Select all 450 matching rows' }).click();
  await selectRow(page, 2);
  await expect(page.getByText('All matching rows selected, except 1')).toBeVisible();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Purple flag' }).click();
  await expect(page.getByText('449 transactions changed')).toBeVisible();
  expect(counts(app.databasePath, "coalesce(t.flag, 'none')", isOwn)).toEqual({
    purple: 449,
    none: 1,
  });
  expect(others()).toEqual(before);

  // The selection is gone with the action, so all of it is selected again.
  await expect(page.getByText('selected', { exact: false })).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Select all loaded rows' }).click();
  await page.getByRole('button', { name: 'Select all 450 matching rows' }).click();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('Nothing matches')).toBeVisible();
  expect(counts(app.databasePath, "'left'", isOwn)).toEqual({});
  // The message about the flags may still be there, with an Undo of its own.
  await page
    .locator('[data-sonner-toast]')
    .filter({ hasText: '450 transactions deleted' })
    .getByRole('button', { name: 'Undo' })
    .click();
  await expect(totals(page)).toContainText('450 transactions');
  expect(others()).toEqual(before);
});

test('a filter that finds one part of a split changes that part only', async ({ page, app }) => {
  const name = test.info().project.name;
  const [account, groceries] = changeDatabase(app.databasePath, (db) => {
    const categoryOf = (wanted: string) =>
      db.$client.prepare('select id from categories where name = ?').pluck().get(wanted) as string;
    const { id } = addAccount(db, { name: `Heron Hardware ${name}` });
    const [food, fuel] = [categoryOf('Groceries'), categoryOf('Fuel')];
    const parts = [
      { amount: -3000, categoryId: food },
      { amount: -2000, categoryId: fuel },
    ];
    const payeeId = addPayee(db, `Heron Hardware ${name}`).id;
    addTransaction(db, { accountId: id, amount: -5000, date: today(), payeeId, parts });
    return [id, food] as const;
  });
  const left = () =>
    counts(
      app.databasePath,
      'c.name',
      `t.account_id = '${account}' and t.exclude_from_reports = 1`,
    );
  const act = async (item: string) => {
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: item }).click();
    await expect(page.getByRole('menu')).toHaveCount(0);
  };
  const said = page.getByText('1 split changed only in the parts that match.').first();

  await page.goto(`/transactions?account=${account}&category=${groceries}`);
  await expect(totals(page)).toContainText('1 transaction');
  await page.getByRole('checkbox', { name: 'Select all loaded rows' }).click();
  await expect(page.getByText('The matching row is selected')).toBeVisible();
  await act('Leave out of reports');
  await expect(said).toBeVisible();
  expect(left()).toEqual({ Groceries: 1 });

  // The same with the row picked by hand.
  await expect(page.getByText('selected', { exact: false })).toHaveCount(0);
  await selectRow(page, 0);
  await act('Count in reports');
  await expect.poll(left).toEqual({});
  await expect(page.getByRole('button', { name: 'More' })).toBeEnabled();
  await act('Delete');
  const dialog = page.getByRole('alertdialog', { name: 'Delete 1 transaction?' });
  await expect(dialog).toContainText('1 split goes with all parts');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(rows(page)).toHaveCount(1);
});

test(
  'category, tags and review are changed in the table with the keyboard',
  desktopOnly,
  async ({ page, app }) => {
    const account = addRows(app.databasePath, `Finch Garden ${test.info().project.name}`, 2);
    await page.goto(`/transactions?account=${account}`);
    await expect(rows(page)).toHaveCount(2);
    const grid = page.getByRole('treegrid', { name: 'Transactions' });
    await grid.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('c');
    await expect(page.getByRole('combobox', { name: 'Search: Category' })).toBeFocused();
    await page.keyboard.type('groc');
    await expect(page.getByRole('option').first()).toHaveAttribute('data-highlighted');
    await page.keyboard.press('Enter');
    await expect(rows(page).nth(1)).toContainText('Groceries');
    await expect(grid).toBeFocused();

    await page.keyboard.press('t');
    await expect(page.getByRole('combobox', { name: 'Search: Tags' })).toBeFocused();
    await page.keyboard.type('cott');
    await expect(page.getByRole('option').first()).toHaveAttribute('data-highlighted');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expect(rows(page).nth(1)).toContainText('Cottage');
    await expect(grid).toBeFocused();

    await page.keyboard.press('r');
    await expect(rows(page).nth(1)).toContainText('Reviewed');
    const state = "c.name || ' ' || t.reviewed";
    await expect
      .poll(() =>
        counts(app.databasePath, state, `t.account_id = '${account}' and c.id is not null`),
      )
      .toEqual({ 'Groceries 1': 1 });
  },
);

test('what is reviewed leaves the list of what is left to review', async ({ page, app }) => {
  const account = addRows(app.databasePath, `Moss Tailor ${test.info().project.name}`, 3);
  changeDatabase(app.databasePath, (db) =>
    db.$client
      .prepare(
        "update transactions set category_id = (select id from categories where name = 'Groceries') where account_id = ?",
      )
      .run(account),
  );
  await page.goto('/transactions');
  const button = page.getByRole('button', { name: /^To review/ }).first();
  await expect(button).toHaveText(/\d/);
  await button.click();
  await expect.poll(() => new URL(page.url()).search).toBe('?view=review');

  await page.goto(`/transactions?view=review&account=${account}`);
  await expect(rows(page)).toHaveCount(3);
  await selectRow(page, 0);
  await selectRow(page, 1);
  await page.getByRole('button', { name: 'Mark reviewed' }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByText(/rows? selected/)).toHaveCount(0);
  await expect(totals(page)).toContainText('1 transaction');
});

test(
  'Shift and a click from elsewhere leave the list where it is',
  desktopOnly,
  async ({ page }) => {
    await page.goto('/transactions');
    await selectRow(page, 0);
    await expect(page.getByText('1 row selected')).toBeVisible();
    const frame = page.getByRole('treegrid', { name: 'Transactions' }).locator('..');
    const place = () => frame.evaluate((element) => element.scrollTop);
    await frame.evaluate((element) => element.scrollTo(0, 1500));
    await page.getByRole('combobox', { name: 'Search transactions' }).click();
    /** The row in the middle of what is in sight, once the rows of this place are drawn. */
    const inMiddle = () =>
      frame.evaluate((element) => {
        const { left, top, height } = element.getBoundingClientRect();
        const row = document.elementFromPoint(left + 200, top + height / 2)?.closest('tr');
        return row?.dataset.row ?? '';
      });
    await expect.poll(inMiddle).not.toBe('');
    await page
      .locator(`tr[data-row="${await inMiddle()}"]`)
      .getByRole('checkbox')
      .click({ modifiers: ['Shift'] });
    await expect(page.getByText(/^\d\d rows selected/)).toBeVisible();
    expect(await place()).toBe(1500);
  },
);

test('in a low window the keyboard acts on no row under the bars at the bottom', async ({
  page,
}) => {
  const width = page.viewportSize()?.width ?? 1280;
  await page.setViewportSize({ width, height: 520 });
  await page.goto('/transactions');
  const list = page.getByRole('treegrid', { name: 'Transactions' });
  await expect(list.locator('[data-row]').first()).toBeVisible();
  await list.focus();
  await page.keyboard.press('Space');
  await expect(page.getByText('1 row selected')).toBeVisible();
  for (let row = 2; row <= 12; row += 1) {
    await page.keyboard.press('ArrowDown');
    const { bottom, covered } = await list.evaluate((table) => {
      const active = document.getElementById(table.getAttribute('aria-activedescendant') ?? '');
      const bar = document.querySelector('[data-bottom-bar]');
      return {
        bottom: active?.getBoundingClientRect().bottom ?? Number.NaN,
        covered: bar?.getBoundingClientRect().top ?? Number.NaN,
      };
    });
    expect(bottom, `row ${row}`).toBeLessThanOrEqual(covered + 1);
    await page.keyboard.press('Space');
    await expect(page.getByText(`${row} rows selected`)).toBeVisible();
  }
});

test('a payee changed in bulk is put back with Undo', async ({ page, app }) => {
  const payee = `Thistle Dairy ${test.info().project.name}`;
  const account = addRows(app.databasePath, payee, 3);
  await page.goto(`/transactions?account=${account}`);
  await selectRow(page, 0);
  await selectRow(page, 1);
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Change payee' }).click();
  const form = page.getByRole('dialog', { name: 'Change payee' });
  await form.getByRole('combobox', { name: 'Payee' }).fill('Wrong Shop');
  await clickIn(page, 'Change payee');
  await expect(page.getByText('2 transactions changed')).toBeVisible();
  await expect(row(page, 'Wrong Shop')).toHaveCount(2);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(row(page, payee)).toHaveCount(3);
  await expect(row(page, 'Wrong Shop')).toHaveCount(0);
});

test(
  'with the oldest first, the balances run on into what is pending',
  desktopOnly,
  async ({ page, app }) => {
    const account = changeDatabase(app.databasePath, (db) => {
      const { id } = addAccount(db, { name: 'Juniper Account' });
      setOpeningBalance(db, id, addMonths(today(), -3), 100_000);
      const add = (months: number, status: 'pending' | 'cleared') =>
        addTransaction(db, {
          accountId: id,
          amount: -1000,
          date: addMonths(today(), months),
          status,
        });
      add(-2, 'cleared');
      add(-1, 'cleared');
      add(0, 'pending');
      return id;
    });
    await page.goto(`/transactions?account=${account}&order=asc`);
    await page.getByRole('button', { name: 'Columns' }).click();
    await page.getByRole('checkbox', { name: 'Balance' }).click();
    await page.keyboard.press('Escape');
    await expect(rows(page)).toHaveCount(3);
    const lines = await page.getByRole('treegrid').getByRole('row').allInnerTexts();
    const balances = lines.flatMap((line) => /\$9\d\d\.00/.exec(line) ?? []);
    expect(balances.map(String)).toEqual(['$990.00', '$980.00', '$970.00']);
    expect(lines.at(-2)?.trim()).toBe('Pending');
  },
);

test('nothing can be done with the rows of the filter before while the next ones load', async ({
  page,
  app,
}) => {
  const name = test.info().project.name;
  addRows(app.databasePath, `Sorrel Stop ${name}`, 3);
  addRows(app.databasePath, `Teasel Stop ${name}`, 2);
  await page.goto(`/transactions?q=${encodeURIComponent(`sorrel stop ${name}`)}`);
  await expect(rows(page)).toHaveCount(3);
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  await page.route('**/api/transactions?*q=teasel*', async (route) => {
    await held;
    await route.continue();
  });
  await page.getByRole('combobox', { name: 'Search transactions' }).fill(`teasel stop ${name}`);
  await expect(page.locator('tbody[inert]')).toBeVisible();

  // The mouse reaches neither the box nor the row, and the keys do nothing.
  const box = await rows(page).first().locator('[role=checkbox]').boundingBox();
  const cell = await rows(page)
    .nth(1)
    .getByText(`Sorrel Stop ${name}`, { exact: true })
    .boundingBox();
  if (!box || !cell) throw new Error('The rows are not on screen');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.click(cell.x + 5, cell.y + cell.height / 2);
  await page.getByRole('treegrid').focus();
  for (const key of ['ArrowDown', 'Space', 'r', 'Enter']) await page.keyboard.press(key);
  await expect(rows(page)).toHaveCount(3);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Clear selection' })).toHaveCount(0);

  release();
  await expect(rows(page)).toHaveCount(2);
  await rows(page).first().getByRole('checkbox').click();
  await expect(page.getByText('1 row selected')).toBeVisible();
});

/** Shows an account that held 1,000.00, with 10.00 spent twice since, and the balance after each. */
async function openBalances(page: Page, path: string, name: string) {
  const [first, second] = [`${name} First`, `${name} Second`];
  const account = changeDatabase(path, (db) => {
    const { id } = addAccount(db, { name: `${name} Account` });
    setOpeningBalance(db, id, addMonths(today(), -3), 100_000);
    for (const [months, payee] of [
      [-2, first],
      [-1, second],
    ] as const) {
      const payeeId = addPayee(db, payee).id;
      addTransaction(db, {
        accountId: id,
        amount: -1000,
        date: addMonths(today(), months),
        payeeId,
      });
    }
    return id;
  });
  await page.goto(`/transactions?account=${account}`);
  await page.getByRole('button', { name: 'Columns' }).click();
  await page.getByRole('checkbox', { name: 'Balance' }).click();
  await page.keyboard.press('Escape');
  await expect(row(page, first)).toContainText('$990.00');
  await expect(row(page, second)).toContainText('$980.00');

  let held = Promise.resolve();
  await page.route('**/api/transactions?*', async (route) => {
    await held;
    await route.continue();
  });
  /** Holds back the rows from now on, until it is called. */
  const holdRows = () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    held = promise;
    return resolve;
  };
  return { first, second, holdRows };
}

test(
  'a balance that a save made wrong is gone until the new one is there',
  desktopOnly,
  async ({ page, app }) => {
    const { first, second, holdRows } = await openBalances(page, app.databasePath, 'Yarrow');
    const release = holdRows();
    await row(page, first).getByText(first).click();
    const editor = page.getByRole('dialog', { name: 'Edit transaction' });
    await editor.getByLabel('Amount', { exact: true }).fill('100');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor).toHaveCount(0);
    await expect(row(page, first)).toContainText('-$100.00');
    await expect(row(page, first)).not.toContainText('$990.00');
    await expect(row(page, second)).not.toContainText('$980.00');
    release();
    await expect(row(page, first)).toContainText('$900.00');
    await expect(row(page, second)).toContainText('$890.00');
  },
);

test(
  'a balance that a delete or its undo made wrong is gone until the new one is there',
  desktopOnly,
  async ({ page, app }) => {
    const { first, second, holdRows } = await openBalances(page, app.databasePath, 'Tansy');
    let release = holdRows();
    await row(page, first).getByText(first).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(row(page, first)).toHaveCount(0);
    await expect(row(page, second)).toContainText('-$10.00');
    await expect(row(page, second)).not.toContainText('$980.00');
    release();
    await expect(row(page, second)).toContainText('$990.00');

    release = holdRows();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(row(page, second)).not.toContainText('$990.00');
    await expect(row(page, second)).toContainText('-$10.00');
    release();
    await expect(row(page, first)).toContainText('$990.00');
    await expect(row(page, second)).toContainText('$980.00');
  },
);

test(
  'a balance that a delete in bulk or its undo made wrong is gone until the new one is there',
  desktopOnly,
  async ({ page, app }) => {
    const { first, second, holdRows } = await openBalances(page, app.databasePath, 'Sorrel');
    let release = holdRows();
    await row(page, first).getByRole('checkbox').click();
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await expect(row(page, first)).toHaveCount(0);
    await expect(row(page, second)).toContainText('-$10.00');
    await expect(row(page, second)).not.toContainText('$980.00');
    release();
    await expect(row(page, second)).toContainText('$990.00');

    release = holdRows();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(row(page, second)).not.toContainText('$990.00');
    await expect(row(page, second)).toContainText('-$10.00');
    release();
    await expect(row(page, first)).toContainText('$990.00');
    await expect(row(page, second)).toContainText('$980.00');
  },
);

/** How light a strip of the screen is, from 0 to 255. */
const lightness = async (
  page: Page,
  clip: { x: number; y: number; width: number; height: number },
) => {
  const image = (await page.screenshot({ clip })).toString('base64');
  return page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
    if (!context) throw new Error('There is no canvas');
    context.drawImage(bitmap, 0, 0);
    const { data: pixels } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    return pixels.reduce((sum, value) => sum + value, 0) / pixels.length;
  }, image);
};

test(
  'at 1280 by 800 only the list scrolls, and it shows that there are more columns',
  desktopOnly,
  async ({ page, app }) => {
    const account = addRows(app.databasePath, 'Larkspur Garden Centre and Nursery Supplies', 30);
    await page.goto(`/transactions?account=${account}`);
    await expect(rows(page).first()).toBeVisible();
    await expect(totals(page)).toContainText('30 transactions');
    const top = async (name: string) =>
      (await page.getByRole('button', { name, exact: true }).boundingBox())?.y;
    expect(await top('Columns')).toBe(await top('Filters'));
    const hidden = await page.evaluate(
      () => document.documentElement.scrollHeight - document.documentElement.clientHeight,
    );
    expect(hidden).toBe(0);
    await expect(totals(page)).toBeInViewport({ ratio: 1 });
    await expect(
      rows(page)
        .first()
        .getByTitle(/^Larkspur/),
    ).toHaveAttribute('title', 'Larkspur Garden Centre and Nursery Supplies');

    const frame = page.getByRole('treegrid').locator('..');
    const strip = async (side: 'left' | 'right') => {
      const box = await frame.boundingBox();
      if (!box) throw new Error('The list is not on screen');
      // Between the texts of the first two rows.
      const x = side === 'left' ? box.x : box.x + box.width - 6;
      return lightness(page, { x, y: box.y + 36 + 32 + 2, width: 6, height: 5 });
    };
    const plain = await strip('right');
    expect(await strip('left')).toBeCloseTo(plain, 0);

    await page.getByRole('button', { name: 'Columns' }).click();
    for (const name of ['Balance', 'Notes', 'Status', 'Flag']) {
      await page.getByRole('checkbox', { name, exact: true }).click();
    }
    await page.keyboard.press('Escape');
    await expect(page.getByRole('checkbox', { name: 'Notes' })).toHaveCount(0);
    await expect.poll(() => strip('right')).toBeLessThan(plain - 10);
    expect(await strip('left')).toBeCloseTo(plain, 0);
    await frame.evaluate((element) => element.scrollTo({ left: element.scrollWidth }));
    await expect.poll(() => strip('left')).toBeLessThan(plain - 10);
    expect(await strip('right')).toBeCloseTo(plain, 0);
  },
);

const listHeight = async (page: Page) =>
  (await page.getByRole('treegrid', { name: 'Transactions' }).locator('..').boundingBox())
    ?.height ?? 0;
/** How far the page scrolls. */
const hiddenOf = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollHeight - document.documentElement.clientHeight,
  );
/** Three rows of chips at every width of these tests. */
const manyFilters =
  '/transactions?date=2020-01-01..2030-12-31&amount=1..99999999&direction=out&flagged=no&files=no&kind=expense&counts=expense&reports=yes';

test(
  'with several filters the list is as high as the rows of chips leave it room',
  desktopOnly,
  async ({ page }) => {
    const height = () => listHeight(page);
    const hidden = () => hiddenOf(page);
    await page.goto('/transactions');
    await expect(rows(page).first()).toBeVisible();
    const usual = await height();

    await page.goto(manyFilters);
    await expect(rows(page).first()).toBeVisible();
    await expect(totals(page)).toBeInViewport({ ratio: 1 });
    expect(await hidden()).toBe(0);
    expect(await height()).toBeLessThan(usual);
    await rows(page).first().getByRole('checkbox').click();
    await expect(page.getByText('1 row selected')).toBeVisible();
    expect(await hidden(), 'with the bar of the selected rows').toBe(0);

    await page.getByRole('button', { name: 'Clear all' }).click();
    await expect.poll(height).toBe(usual);
  },
);

test(
  'in a low window only the list scrolls, also under three rows of chips',
  desktopOnly,
  async ({ page }) => {
    // With this many chips, the page itself scrolls below a height of 587 px at 1280, and 665 at 800.
    for (const size of [
      { width: 1280, height: 600 },
      { width: 800, height: 700 },
    ]) {
      await page.setViewportSize(size);
      await page.goto(manyFilters);
      await expect(rows(page).nth(2).getByRole('checkbox')).toBeInViewport({ ratio: 1 });
      await expect(totals(page)).toBeInViewport({ ratio: 1 });
      await expect.poll(() => hiddenOf(page), `${size.width} by ${size.height}`).toBe(0);
    }
    // Where it would scroll anyway, the list is not made lower for it.
    await page.setViewportSize({ width: 1280, height: 500 });
    await expect.poll(() => listHeight(page)).toBe(320);
  },
);

test(
  'the list follows what is above it, in a window that gets narrower and under a longer heading',
  desktopOnly,
  async ({ page }) => {
    const [wide, narrow] = [
      { width: 1280, height: 900 },
      { width: 800, height: 900 },
    ];
    await page.setViewportSize(narrow);
    await page.goto(manyFilters);
    await expect(rows(page).first()).toBeVisible();
    await expect.poll(() => hiddenOf(page)).toBe(0);
    const height = await listHeight(page);
    await page.setViewportSize(wide);
    await page.reload();
    await expect(rows(page).first()).toBeVisible();
    await expect.poll(() => listHeight(page)).toBeGreaterThan(height);
    // The sidebar folds in a moment, and the heading wraps for as long as that takes.
    await page.setViewportSize(narrow);
    await expect.poll(() => listHeight(page)).toBe(height);
    await expect.poll(() => hiddenOf(page)).toBe(0);

    // Nothing of the list is drawn again for this, as when a count in a button above it arrives late.
    await page.locator('main header p').evaluate((text) => {
      text.style.paddingBottom = '40px';
    });
    await expect.poll(() => listHeight(page)).toBe(height - 40);
  },
);

test('a flag is set in the form, and taken off in the table with the keyboard', async ({
  page,
  app,
}) => {
  const account = addRows(app.databasePath, `Sorrel Books ${test.info().project.name}`, 1);
  const flags = () =>
    counts(app.databasePath, "coalesce(t.flag, 'none')", `t.account_id = '${account}'`);
  await page.goto(`/transactions?account=${account}`);
  await row(page, 'Sorrel Books').getByText('Sorrel Books').click();
  const form = page.getByRole('dialog', { name: 'Edit transaction' });
  await form.getByRole('combobox', { name: 'Flag', exact: true }).click();
  await page.getByRole('option', { name: 'Purple' }).click();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toHaveCount(0);
  expect(flags()).toEqual({ purple: 1 });
  if (isPhone()) {
    await expect(row(page, 'Sorrel Books').getByRole('img', { name: 'Purple flag' })).toBeVisible();
    return;
  }

  await page.getByRole('button', { name: 'Columns' }).click();
  await page.getByRole('checkbox', { name: 'Flag', exact: true }).click();
  await page.keyboard.press('Escape');
  const grid = page.getByRole('treegrid', { name: 'Transactions' });
  await grid.focus();
  await page.keyboard.press('f');
  await page.getByRole('menuitem', { name: 'No flag' }).click();
  await expect.poll(flags).toEqual({ none: 1 });
  await expect(grid).toBeFocused();
});

test(
  'the menus of a row leave the focus to the menu that was opened meanwhile',
  desktopOnly,
  async ({ page, app }) => {
    const account = addRows(app.databasePath, 'Thistle Books', 2);
    await page.goto(`/transactions?account=${account}`);
    await page.getByRole('button', { name: 'Columns' }).click();
    await page.getByRole('checkbox', { name: 'Flag', exact: true }).click();
    await page.keyboard.press('Escape');
    await holdFades(page);
    const grid = page.getByRole('treegrid', { name: 'Transactions' });
    const menu = page.locator('[role=menu]');
    const button = (index: number, name: RegExp) =>
      rows(page).nth(index).getByRole('button', { name });
    for (const [name, other] of [
      [/^Change the flag/, /^Actions for/],
      [/^Actions for/, /^Change the flag/],
    ] as const) {
      await button(0, name).click();
      await expect(page.locator('[role=menu]:focus-within')).toHaveCount(1);
      await page.keyboard.press('Escape');
      await button(1, other).click();
      // A menu opened with the mouse has the focus itself, and none of its items.
      const next = page.locator('[role=menu][data-open]:focus-within');
      await expect(next).toHaveCount(1);
      await expect(menu, 'both are there').toHaveCount(2);
      await letGo(page.locator('[role=menu][data-closed]'));
      await expect(menu).toHaveCount(1);
      await expect(next).toHaveCount(1);
      // With nothing else opened, the keys of the table go on.
      await page.keyboard.press('Escape');
      await letGo(menu);
      await expect(grid).toBeFocused();
    }
  },
);

test(
  'the button of a menu in a row closes it too, and the keys go on from the row',
  desktopOnly,
  async ({ page, app }) => {
    const account = addRows(app.databasePath, 'Bramble Books', 2);
    await page.goto(`/transactions?account=${account}`);
    await page.getByRole('button', { name: 'Columns' }).click();
    await page.getByRole('checkbox', { name: 'Flag', exact: true }).click();
    await page.keyboard.press('Escape');
    const menu = page.locator('[role=menu]');
    for (const name of [/^Change the flag/, /^Actions for/]) {
      const button = rows(page).first().getByRole('button', { name });
      await button.click();
      await expect(page.locator('[role=menu]:focus-within')).toHaveCount(1);
      await button.click();
      await expect(menu).toHaveCount(0);
      await expect(page.getByRole('treegrid', { name: 'Transactions' })).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(rows(page).nth(1)).toHaveAttribute('data-active');
      await expect(menu).toHaveCount(0);
    }
  },
);
