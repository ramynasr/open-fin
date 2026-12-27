import type { Locator, Page } from '@playwright/test';
import { addressOf, appPages, settle, uploadStatement } from './pages';
import { changeDatabase, expectNoSidewaysScroll, register } from './register';
import { desktopOnly, expect, test } from './test';

// A name may be 80 characters without one space, and has to fit wherever it is written.
const tables = [
  ...['accounts', 'payees', 'categories', 'tags', 'goals', 'recurring_series', 'rules', 'trackers'],
  ...['saved_reports', 'saved_filters', 'planned_items', 'sync_connections'],
];

/** Gives every record of the demo data such a name. */
const lengthenNames = (databasePath: string) =>
  changeDatabase(databasePath, (db) => {
    for (const table of tables) {
      const columns = db.$client.prepare(`select name from pragma_table_info('${table}')`).pluck();
      db.$client
        .prepare(`update ${table} set name = substr('N' || rowid || ?, 1, 80)`)
        .run('W'.repeat(80));
      if (columns.all().includes('name_key')) {
        db.$client.prepare(`update ${table} set name_key = lower(name)`).run();
      }
    }
    db.$client.prepare('update transactions set original_description = ?').run('D'.repeat(80));
  });

const isPhone = () => test.info().project.name === 'phone';

/** The dialog and all its buttons can be seen and pressed. */
async function expectFits(page: Page, dialog: Locator) {
  await expect(dialog).toBeVisible();
  await expectNoSidewaysScroll(page, dialog);
  const outside = await dialog.evaluate((element) => {
    const { left, right } = element.getBoundingClientRect();
    return [element, ...element.querySelectorAll('button, h2, p, label')]
      .map((inner) => ({ text: inner.textContent, box: inner.getBoundingClientRect() }))
      .filter(({ box }) => box.left < Math.max(left, 0) - 1 || box.right > right + 1)
      .map(({ text }) => text);
  });
  expect(outside, 'outside the dialog').toEqual([]);
  const { x, y, width, height } = (await dialog.boundingBox()) ?? {
    x: -1,
    y: -1,
    width: 0,
    height: 0,
  };
  expect(x).toBeGreaterThanOrEqual(0);
  expect(x + width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
  expect(y).toBeGreaterThanOrEqual(0);
  expect(y + height).toBeLessThanOrEqual(page.viewportSize()?.height ?? 0);
}

test('no page scrolls sideways because of a long name', async ({ page, freshApp }) => {
  test.slow();
  await uploadStatement(page, freshApp.url);
  const paths = appPages().map((appPage) => addressOf(appPage, freshApp.databasePath).path);
  lengthenNames(freshApp.databasePath);
  await page.goto(`${freshApp.url}/reports/saved`);
  await settle(page);
  const saved = await page.locator('main a[href*="saved="]').first().getAttribute('href');
  paths.push(saved ?? '', '/reports?by=payee&chart=bars', '/reports?by=account&chart=bars');
  for (const path of paths) {
    await page.goto(freshApp.url + path);
    await settle(page);
    for (const width of isPhone() ? [390] : [1280, 768]) {
      await page.setViewportSize({ width, height: 800 });
      const overflow = () =>
        page.locator('html').evaluate((html) => html.scrollWidth - html.clientWidth);
      await expect.poll(overflow, `${path} at ${width} px`).toBe(0);
    }
  }
});

/** The dialogs that the menu of the first record on a page opens. */
const menus: Record<string, string[]> = {
  '/accounts': ['Edit…', 'Correct the balance…', 'Close…', 'Delete…'],
  '/goals': ['Withdraw…', 'Complete…', 'Delete…'],
  '/plan': ['Edit…', 'Change this month only…', 'Take out of the plan…'],
  '/recurring': ['Change this date only…', 'Link a transaction…'],
  '/trackers': ['Delete…'],
  '/reports/saved': ['Delete…'],
  '/settings/categories': [
    'Add one under it…',
    'Move elsewhere…',
    'Merge into another…',
    'Delete…',
  ],
  '/settings/payees': ['Merge into another…', 'Delete…'],
  '/settings/rules': ['Run on transactions so far…', 'Delete…'],
  '/settings/tags': ['Merge into another…', 'Delete…'],
  '/settings/connections': ['Delete…'],
};

test('every dialog that says a long name keeps its buttons in reach', async ({
  page,
  freshApp,
}) => {
  test.slow();
  lengthenNames(freshApp.databasePath);
  for (const [path, items] of Object.entries(menus)) {
    await page.goto(freshApp.url + path);
    await settle(page);
    for (const item of items) {
      await test.step(`${path}: ${item}`, async () => {
        // Not every row has every action: a date that is paid cannot be linked, for example.
        const buttons = page.locator('main').getByRole('button', { name: /^Actions for / });
        const choice = page.getByRole('menuitem', { name: item, exact: true });
        await expect(async () => {
          const count = await buttons.count();
          for (let index = 0; index < count; index += 1) {
            await buttons.nth(index).click();
            await expect(page.getByRole('menu')).toBeVisible();
            if (await choice.isVisible()) return;
            await page.keyboard.press('Escape');
            await expect(page.getByRole('menu')).toHaveCount(0);
          }
          throw new Error(`No row of ${path} offers ${item}`);
        }).toPass();
        await choice.click();
        const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog'));
        await expect(dialog).toHaveCount(1);
        await expect(dialog.getByRole('status').filter({ hasText: /loading/i })).toHaveCount(0);
        await expectFits(page, dialog);
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
      });
    }
  }
});

test('a long question can be answered on a low screen', async ({ page, freshApp }) => {
  lengthenNames(freshApp.databasePath);
  await page.setViewportSize({ width: page.viewportSize()?.width ?? 0, height: 260 });
  await page.goto(`${freshApp.url}/accounts`);
  await page
    .getByRole('button', { name: /^Actions for / })
    .first()
    .press('Enter');
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  const question = page.getByRole('alertdialog');
  await expectFits(page, question);
  // It is longer than the screen, and scrolls down to its buttons.
  expect(await question.evaluate((box) => box.scrollHeight - box.clientHeight)).toBeGreaterThan(0);
  const cancel = question.getByRole('button', { name: 'Cancel' });
  await cancel.scrollIntoViewIfNeeded();
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await cancel.click();
  await expect(question).toHaveCount(0);
});

test(
  'on a tablet, the date, payee and amount of the register are in sight',
  desktopOnly,
  async ({ page, freshApp }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    const account = appPages().find(({ record }) => record === 'account');
    if (!account) throw new Error('There is no page for an account');
    for (const path of ['/transactions', addressOf(account, freshApp.databasePath).path]) {
      await page.goto(freshApp.url + path);
      const headings = register(page).getByRole('columnheader');
      for (const name of ['Date', 'Payee', 'Amount']) {
        await expect(headings.filter({ hasText: name })).toBeInViewport({ ratio: 1 });
      }
    }

    // The owner can have the names back, and they stay.
    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
  },
);

test(
  'the print view keeps every column on the paper beside a long name',
  desktopOnly,
  async ({ page, freshApp }) => {
    lengthenNames(freshApp.databasePath);
    const reports = ['compare=prior', 'view=matrix', 'refunds=separate&compare=prior'].map(
      (search) => `/reports/print?by=payee&date=recent-12-month&${search}`,
    );
    for (const path of [...reports, '/transactions/print?date=recent-2-month']) {
      await page.goto(freshApp.url + path);
      await settle(page);
      const sheet = page.getByRole('article');
      await expect(sheet.getByRole('table').first()).toBeVisible();
      const overflow = await sheet.evaluate((paper) => paper.scrollWidth - paper.clientWidth);
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
  },
);

for (const by of ['payee', 'account']) {
  test(`every bar by ${by} has its name under it`, async ({ page }) => {
    await page.goto(`/reports?by=${by}&chart=bars&date=recent-12-month`);
    await settle(page);
    const chart = page.getByRole('figure').first();
    const bars = chart.locator('.recharts-bar-rectangle');
    await expect(bars.first()).toBeVisible();
    const labels = chart.locator('.recharts-xAxis-tick-labels text');
    await expect(labels).toHaveCount(await bars.count());
    // The table of the chart has the names in full, in the order of the bars.
    const names = await chart.locator('tbody th').allTextContents();
    for (const [index, label] of (await labels.allTextContents()).entries()) {
      const start = label.replace(/…$/, '');
      expect(start).not.toBe('');
      expect(names[index]?.startsWith(start), `“${label}” for “${names[index]}”`).toBe(true);
    }
    const drawing = await chart.locator('svg.recharts-surface').first().boundingBox();
    for (const label of await labels.all()) {
      const box = await label.boundingBox();
      expect(box?.x).toBeGreaterThanOrEqual(drawing?.x ?? 0);
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(
        (drawing?.y ?? 0) + (drawing?.height ?? 0) + 1,
      );
    }
  });
}
