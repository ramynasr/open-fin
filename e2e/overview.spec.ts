import type { Locator, Page } from '@playwright/test';
import { addPeriods, periodOf, periodRange, sameDays, today } from '../src/shared/dates';
import { formatMoney } from '../src/shared/money';
import { earned, inCurrency, readLines, spent, spentBy } from './ledger';
import { expect, test } from './test';

const month = periodOf(today(), 'month');
const cad = (amount: number) => formatMoney(amount, 'CAD');
const titles = [
  'Spending this month',
  'Top categories',
  'Spending by month',
  'Income by month',
  'Cash flow',
  'Recent transactions',
  'To review',
  'Account balances',
  'Trackers',
];
const card = (page: Page, title: string) => page.getByRole('region', { name: title, exact: true });
const shownCards = (page: Page) =>
  page
    .locator('main section[aria-label]:has(> div h2)')
    .evaluateAll((all) => all.map((section) => section.getAttribute('aria-label')));
const settled = async (page: Page) => {
  await expect(card(page, 'Account balances').getByRole('listitem').first()).toBeVisible();
  await expect(page.getByRole('main').getByRole('status')).toHaveCount(0);
};
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const openPage = (page: Page, title: string) =>
  card(page, title).getByRole('heading', { level: 2 }).getByRole('link').press('Enter');
const canadian = (page: Page) =>
  page.getByRole('region', { name: 'Canadian dollars', exact: true });

test('has nine cards with the figures of the ledger', async ({ page, app }) => {
  const { from } = periodRange(addPeriods(month, -11));
  const lines = inCurrency(readLines(app.databasePath, { from, to: today() }), 'CAD');
  const own = lines.filter(({ date }) => date.startsWith(month));
  const days = sameDays(addPeriods(month, -1), today(), today());
  const before = lines.filter(({ date }) => date >= days.from && date <= days.to);
  await page.goto('/');
  await settled(page);
  expect(await shownCards(page)).toEqual(titles);

  const thisMonth = card(page, 'Spending this month');
  await expect(thisMonth).toContainText(cad(spent(own)));
  await expect(thisMonth).toContainText(`${cad(spent(before))} by this day`);
  const top = spentBy(
    own.filter(({ countsAs }) => countsAs === 'expense'),
    ({ rootCategoryId }) => [rootCategoryId ?? 'none'],
  ).filter(({ amount }) => amount > 0);
  const rows = card(page, 'Top categories').getByRole('listitem');
  await expect(rows).toHaveCount(Math.min(5, top.length));
  for (const [index, { amount }] of top.slice(0, 5).entries()) {
    await expect(rows.nth(index)).toContainText(cad(amount));
  }
  await expect(card(page, 'Spending by month')).toContainText(cad(spent(lines)));
  await expect(card(page, 'Income by month')).toContainText(cad(earned(lines)));
  await expect(card(page, 'Cash flow')).toContainText(cad(earned(lines) - spent(lines)));
  await expect(card(page, 'Recent transactions').getByRole('listitem')).toHaveCount(5);
  expect(await overflow(page)).toBe(0);
});

test('each card leads to a page with the same figure', async ({ page }) => {
  await page.goto('/');
  await settled(page);
  const headline = (title: string) => card(page, title).locator('.text-2xl').first().innerText();
  const back = async () => {
    await page.goBack();
    await settled(page);
  };

  const spentNow = await headline('Spending this month');
  await openPage(page, 'Spending this month');
  await expect(page).toHaveURL('/spending');
  await expect(canadian(page).locator('.bg-card').first()).toContainText(spentNow);
  await back();

  for (const [title, type] of [
    ['Spending by month', 'spending'],
    ['Income by month', 'income'],
  ] as const) {
    const total = await headline(title);
    await openPage(page, title);
    await expect(page).toHaveURL(new RegExp(`/reports\\?.*type=${type}`));
    await expect(canadian(page)).toContainText(total);
    await back();
  }
  const net = await headline('Cash flow');
  await openPage(page, 'Cash flow');
  await expect(page).toHaveURL('/reports?type=net');
  await expect(canadian(page)).toContainText(net);
  await back();

  const count = (await headline('To review')).replace(/\D/g, '');
  await openPage(page, 'To review');
  await expect(page).toHaveURL('/transactions?view=review');
  await expect(page.getByRole('group', { name: 'Totals' })).toContainText(
    `${Number(count).toLocaleString('en-CA')} transactions`,
  );
  await back();

  const recent = card(page, 'Recent transactions').getByRole('listitem').first();
  const payee = (await recent.locator('p').first().innerText()).trim();
  await openPage(page, 'Recent transactions');
  await expect(page).toHaveURL('/transactions');
  await expect(page.locator('[data-row]').first()).toContainText(payee);
  await back();

  const account = card(page, 'Account balances').getByRole('listitem').first();
  const [name = '', balance = ''] = (await account.innerText()).split(/\n+/);
  await openPage(page, 'Account balances');
  await expect(page).toHaveURL('/accounts');
  await expect(page.locator('[data-row]', { hasText: name }).first()).toContainText(balance);
  await back();

  const tracker = card(page, 'Trackers').getByRole('listitem').first();
  const [spentThere = ''] = /\$[\d,.]+/.exec(await tracker.innerText()) ?? [];
  await openPage(page, 'Trackers');
  await expect(page).toHaveURL('/trackers');
  await expect(page.getByRole('article').first()).toContainText(spentThere);
});

test('a category on its card opens the lines behind it', async ({ page }) => {
  await page.goto('/');
  await settled(page);
  const first = card(page, 'Top categories').getByRole('listitem').first();
  const amount = /\$[\d,.]+/.exec(await first.innerText())?.[0] as string;
  await first.getByRole('link').press('Enter');
  await expect(page).toHaveURL(/\/reports\/category\//);
  await expect(page.locator('main .bg-card', { hasText: /^Spent, / }).first()).toContainText(
    amount,
  );
});

async function openPanel(page: Page): Promise<Locator> {
  const button = page.getByRole('button', { name: 'Arrange cards' });
  await button.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('dialog', { name: 'Arrange cards' });
  await expect(panel).toBeVisible();
  return panel;
}
const saved = (page: Page) =>
  page.waitForResponse(
    (response) => response.request().method() === 'PUT' && response.url().endsWith('/layout'),
  );

test('hiding one and moving two by keyboard alone is kept', async ({ page, freshApp }) => {
  await page.goto(freshApp.url);
  await settled(page);
  const panel = await openPanel(page);

  await panel.getByRole('switch', { name: 'Show Cash flow' }).focus();
  let stored = saved(page);
  await page.keyboard.press('Space');
  await stored;

  await panel.getByRole('button', { name: 'Move Account balances' }).focus();
  for (let place = 7; place >= 1; place -= 1) {
    stored = saved(page);
    await page.keyboard.press('ArrowUp');
    await expect(panel.getByText(`Account balances is now ${place} of 9`)).toBeAttached();
    await stored;
  }
  await expect(panel.getByRole('button', { name: 'Move Account balances' })).toBeFocused();
  await panel.getByRole('button', { name: 'Move Spending this month' }).focus();
  stored = saved(page);
  await page.keyboard.press('ArrowDown');
  await stored;
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Arrange cards' })).toBeFocused();

  const expected = [
    'Account balances',
    'Top categories',
    'Spending this month',
    'Spending by month',
    'Income by month',
    'Recent transactions',
    'To review',
    'Trackers',
  ];
  expect(await shownCards(page)).toEqual(expected);
  await page.reload();
  await settled(page);
  expect(await shownCards(page)).toEqual(expected);

  const again = await openPanel(page);
  await again.getByRole('button', { name: 'Put everything back' }).press('Enter');
  await expect.poll(() => shownCards(page)).toEqual(titles);
});

test('a card can be dragged, with a finger on a phone', async ({ page, freshApp, hasTouch }) => {
  await page.goto(freshApp.url);
  await settled(page);
  const panel = await openPanel(page);
  const middle = async (name: string) => {
    const box = await panel.getByRole('button', { name: `Move ${name}` }).boundingBox();
    if (!box) throw new Error(`No handle for ${name}`);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  // The panel slides in.
  await expect
    .poll(async () => (await panel.boundingBox())?.x)
    .toBe((page.viewportSize()?.width ?? 0) - ((await panel.boundingBox())?.width ?? 0));
  const [start, end] = [await middle('To review'), await middle('Top categories')];
  const steps = [0.3, 0.6, 1].map((part) => ({
    x: start.x,
    y: start.y + (end.y - start.y) * part,
  }));
  const stored = saved(page);
  if (hasTouch) {
    const touch = await page.context().newCDPSession(page);
    const send = (
      type: 'touchStart' | 'touchMove' | 'touchEnd',
      points: { x: number; y: number }[],
    ) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: points });
    await send('touchStart', [start]);
    for (const step of steps) await send('touchMove', [step]);
    await send('touchEnd', []);
  } else {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (const step of steps) await page.mouse.move(step.x, step.y);
    await page.mouse.up();
  }
  await stored;
  await expect(panel.getByText('To review is now 2 of 9')).toBeAttached();
  await page.reload();
  await settled(page);
  expect((await shownCards(page)).slice(0, 3)).toEqual([
    'Spending this month',
    'To review',
    'Top categories',
  ]);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`fits the screen with the panel open and closed: ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto('/');
    await settled(page);
    expect(await overflow(page)).toBe(0);
    const panel = await openPanel(page);
    await expect(panel.getByRole('switch')).toHaveCount(9);
    expect(await overflow(page)).toBe(0);
  });
}
