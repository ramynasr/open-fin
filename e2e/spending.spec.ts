import type { Locator, Page } from '@playwright/test';
import { and, eq, isNull } from 'drizzle-orm';
import { categories } from '../src/db/schema';
import { addAccount, addPayee, addTransaction } from '../src/server/lib/testing';
import {
  addDays,
  addPeriods,
  daysInRange,
  periodOf,
  periodRange,
  today,
} from '../src/shared/dates';
import type { LedgerLine } from '../src/shared/ledger';
import { formatMoney } from '../src/shared/money';
import { earned, inCurrency, readLines, rowCount, spent, spentBy } from './ledger';
import { changeDatabase } from './register';
import { expect, test } from './test';

const thisMonth = periodOf(today(), 'month');
const lastMonth = addPeriods(thisMonth, -1);
const cad = (amount: number) => formatMoney(amount, 'CAD');

const section = (page: Page) => page.getByRole('region', { name: 'Canadian dollars', exact: true });
/** The card with a headline figure. */
const card = (page: Page, label: RegExp) =>
  section(page)
    .locator('.bg-card', { has: page.getByText(label) })
    .first();
const total = (page: Page) => card(page, /^Total spent, /);
const row = (page: Page, key: string) => section(page).locator(`tr[data-row="${key}"]`);
const panel = (page: Page) => page.getByRole('dialog');
const choose = (page: Page, name: string) =>
  page.getByRole('radio', { name, exact: true }).press('Space');
async function compareWith(page: Page, name: string) {
  await page.getByRole('combobox', { name: 'Compare with' }).click();
  await page.getByRole('option', { name, exact: true }).click();
  await expect(page.getByRole('option')).toHaveCount(0);
}
const settled = (page: Page) => expect(page.locator('[aria-busy=false]')).toBeVisible();
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const groupings = {
  category: { label: 'Category', keysOf: (line: LedgerLine) => [line.rootCategoryId ?? 'none'] },
  payee: { label: 'Payee', keysOf: (line: LedgerLine) => [line.payeeId ?? 'none'] },
  tag: {
    label: 'Tag',
    keysOf: ({ tagIds }: LedgerLine) => (tagIds.length > 0 ? tagIds : ['none']),
  },
};
const expenses = (lines: LedgerLine[]) =>
  inCurrency(lines, 'CAD').filter(({ countsAs }) => countsAs === 'expense');

test('a period has the total of the spending report, with the same filter', async ({
  page,
  app,
}) => {
  const quarter = addPeriods(periodOf(today(), 'quarter'), -1);
  const year = periodOf(today(), 'year');
  const cases = [
    { period: lastMonth, filter: '', keeps: () => true },
    {
      period: lastMonth,
      filter: '&category=not.none',
      keeps: (line: LedgerLine) => line.categoryId,
    },
    { period: thisMonth, filter: '', keeps: () => true },
    { period: quarter, filter: '', keeps: () => true },
    { period: year, filter: '', keeps: () => true },
  ];
  for (const { period, filter, keeps } of cases) {
    const { from, to: end } = periodRange(period);
    const [to = end] = [end, today()].sort();
    const lines = expenses(readLines(app.databasePath, { from, to })).filter(keeps);
    const expected = cad(spent(lines));
    await page.goto(`/spending?period=${period}${filter}`);
    await expect(total(page)).toContainText(expected);
    await page.goto(`/reports?date=${from}..${to}${filter}`);
    await expect(section(page).getByText('Total spending').locator('..')).toContainText(expected);
  }
});

for (const [by, { label, keysOf }] of Object.entries(groupings)) {
  test(`each view shows spending by ${by}, and a group opens its page`, async ({ page, app }) => {
    const from = periodRange(addPeriods(lastMonth, -11)).from;
    const { from: start, to } = periodRange(lastMonth);
    const history = expenses(readLines(app.databasePath, { from, to }));
    const lines = history.filter(({ date }) => date >= start);
    const [largest] = spentBy(lines, keysOf);
    if (!largest) throw new Error('Nothing was spent last month');
    const own = lines.filter((line) => keysOf(line).includes(largest.key));
    const amount = cad(largest.amount);
    const expectLines = async () => {
      await expect(panel(page)).toContainText(`${amount}${own.length} line`);
      const grid = panel(page).getByRole('grid');
      await expect(grid).toHaveAttribute('aria-rowcount', rowCount(own.length));
      for (const { id } of own.toReversed().slice(0, 3)) {
        await expect(panel(page).locator(`tr[data-row="${id}"]`)).toBeVisible();
      }
      await page.keyboard.press('Escape');
      await expect(panel(page)).toHaveCount(0);
    };

    const expectPage = async () => {
      await expect(page).toHaveURL(new RegExp(`/reports/${by}/${largest.key}\\?`));
      await expect(card(page, /^Spent, /)).toContainText(amount);
      await page.getByRole('link', { name: 'Back to Spending' }).press('Enter');
      await expect(page).toHaveURL(/\/spending\?/);
      await settled(page);
    };

    await page.goto(`/spending?period=${lastMonth}`);
    if (by !== 'category') await choose(page, label);
    const over = page.getByRole('figure', { name: `Spending by ${by} over time, CAD` });
    await expect(over.getByRole('row')).toHaveCount(13);
    await expect(over.locator('.recharts-bar-rectangle').first()).toBeVisible();
    await over.getByRole('row').last().getByRole('button', { name: amount }).first().press('Enter');
    await expectLines();
    await row(page, largest.key).click();
    await expectPage();
    expect(await overflow(page)).toBe(0);

    await choose(page, 'Shares');
    const shares = page.getByRole('figure', { name: `Spending by ${by}, CAD` });
    // Bars instead of a ring for tags, which overlap, and when more came back than was spent.
    const isRing = by !== 'tag' && spentBy(lines, keysOf).every(({ amount }) => amount >= 0);
    await expect(shares.locator('.recharts-pie')).toHaveCount(isRing ? 1 : 0);
    const mark = shares.locator('.recharts-pie-sector path, .recharts-bar-rectangle path').first();
    await mark.scrollIntoViewIfNeeded();
    // The middle of a large slice is in the hole of the ring.
    const point = await mark.evaluate((shape) => {
      const { left, top, width, height } = shape.getBoundingClientRect();
      for (let step = 0; step < 400; step += 1) {
        const x = left + (width * ((step % 20) + 0.5)) / 20;
        const y = top + (height * (Math.floor(step / 20) + 0.5)) / 20;
        if (document.elementFromPoint(x, y) === shape) return { x, y };
      }
      throw new Error('Nothing of the shape can be clicked');
    });
    await page.mouse.click(point.x, point.y);
    await expectPage();
    await shares.getByRole('button', { name: amount }).first().press('Enter');
    await expectPage();
    await expect(total(page)).toContainText(cad(spent(lines)));
    expect(await overflow(page)).toBe(0);

    await choose(page, 'List');
    const list = section(page).getByRole('grid', { name: /^Spending in / });
    await expect(list).toHaveAttribute('aria-rowcount', /\d/);
    await expect(row(page, lines.at(-1)?.id ?? '')).toBeVisible();
    expect(await overflow(page)).toBe(0);
  });
}

test('the flow relates the spending to the income', async ({ page, app }) => {
  const { from, to } = periodRange(lastMonth);
  const lines = inCurrency(readLines(app.databasePath, { from, to }), 'CAD');
  const [income, spending] = [earned(lines), spent(lines)];
  expect(income).toBeGreaterThan(0);
  const [largest] = spentBy(expenses(lines), groupings.category.keysOf);
  if (!largest) throw new Error('Nothing was spent last month');
  /** Rounded once, to a tenth of a percent, halves up. The numbers are whole, so nothing is lost. */
  const share = (amount: number) =>
    `${(Math.floor((amount * 2000 + income) / (income * 2)) / 10).toFixed(1)}%`;

  await page.goto(`/spending?period=${lastMonth}&view=flow`);
  const flow = page.getByRole('figure', { name: 'From income to spending by category, CAD' });
  const rest = income - spending;
  const side = flow.getByRole('list', { name: rest < 0 ? 'Came from' : 'Went to' });
  if (rest !== 0)
    await expect(side.getByRole('listitem').last()).toContainText(cad(Math.abs(rest)));
  await expect(section(page)).toContainText(`${share(spending)} of the ${cad(income)}`);
  const group = flow.getByRole('list', { name: 'Went to' }).getByRole('button').first();
  await expect(group).toContainText(`${cad(largest.amount)} ${share(largest.amount)}`);
  await group.press('Enter');
  await expect(card(page, /^Spent, /)).toContainText(cad(largest.amount));
  await page.getByRole('link', { name: 'Back to Spending' }).press('Enter');
  await settled(page);
  const source = flow.getByRole('list', { name: 'Came from' }).getByRole('button').first();
  const [amount = ''] = /\$[\d,.]+/.exec(await source.innerText()) ?? [];
  await flow.locator('svg g').first().click();
  await expect(card(page, /^Received, /)).toContainText(amount);
  await page.getByRole('link', { name: 'Back to Spending' }).press('Enter');
  await settled(page);

  await choose(page, 'Payee');
  // More can come back from a payee than was spent there, which has no place in a flow.
  const isFlow = spentBy(expenses(lines), groupings.payee.keysOf).every(
    ({ amount }) => amount >= 0,
  );
  const byPayee = isFlow ? 'From income to spending by payee, CAD' : 'Spending by payee, CAD';
  await expect(page.getByRole('figure', { name: byPayee })).toBeVisible();
  expect(await overflow(page)).toBe(0);
  // Tags overlap, so their bands would add up to more than the income.
  await choose(page, 'Tag');
  await expect(page.getByRole('figure', { name: 'Spending by tag, CAD' })).toBeVisible();
  await expect(section(page)).toContainText(`${share(spending)} of the ${cad(income)}`);
  expect(await overflow(page)).toBe(0);
});

for (const [by, { keysOf }] of Object.entries(groupings)) {
  test(`the grid has the last 12 months by ${by}`, async ({ page, app }) => {
    const months = Array.from({ length: 12 }, (_, index) => addPeriods(lastMonth, index - 11));
    const range = { from: `${months[0]}-01`, to: periodRange(lastMonth).to };
    const lines = expenses(readLines(app.databasePath, range));
    const [largest] = spentBy(lines, keysOf);
    if (!largest) throw new Error('Nothing was spent in twelve months');
    const own = lines.filter((line) => keysOf(line).includes(largest.key));
    const inMonth = (all: LedgerLine[], month: string) =>
      all.filter(({ date }) => date.startsWith(month));
    const row = (all: LedgerLine[]) => {
      const sums = months.map((month) => inMonth(all, month));
      return [...sums.map((some) => (some.length > 0 ? cad(spent(some)) : '–')), cad(spent(all))];
    };
    const difference = (all: LedgerLine[]) =>
      Math.abs(spent(inMonth(all, lastMonth)) - spent(inMonth(all, months[10] as string)));

    await page.goto(`/spending?period=${lastMonth}&view=grid&by=${by}`);
    const grid = page.getByRole('grid', { name: `Last 12 months by ${by}, CAD` });
    for (const [at, all] of [
      [1, own],
      [-1, lines],
    ] as const) {
      const cells = grid.getByRole('row').nth(at).getByRole('gridcell');
      await expect(cells).toHaveCount(15);
      const texts = await cells.allInnerTexts();
      expect(texts.slice(0, 13)).toEqual(row(all));
      expect(texts[13]).toContain(cad(difference(all)));
    }
    // It starts with the latest month in view beside the names. The older ones are a scroll away.
    const first = grid.getByRole('row').nth(1);
    const places = [
      grid.locator('..'),
      first.getByRole('rowheader'),
      first.getByRole('gridcell').nth(11),
    ];
    const [frame, names, latest] = await Promise.all(places.map((place) => place.boundingBox()));
    if (!frame || !names || !latest) throw new Error('The grid is not on screen');
    expect(latest.x).toBeGreaterThanOrEqual(names.x + names.width - 2);
    expect(latest.x + latest.width).toBeLessThanOrEqual(frame.x + frame.width);
    await first.getByRole('gridcell').nth(11).getByRole('button').press('Enter');
    await expect(panel(page)).toContainText(cad(spent(inMonth(own, lastMonth))));
    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
    // The arrow keys go on from there, and show the oldest month beside the names.
    const button = first.getByRole('rowheader').getByRole('button');
    await button.press('ArrowRight');
    const oldest = first.getByRole('gridcell').first();
    expect(await oldest.evaluate((cell) => cell.contains(document.activeElement))).toBe(true);
    const x = async () => (await oldest.boundingBox())?.x;
    // The browser takes a cell to be in view when no more than its edge is covered.
    await expect.poll(x).toBeGreaterThan(names.x + names.width - 16);
    await page.keyboard.press('Home');
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/reports/${by}/${largest.key}\\?`));
    await expect(card(page, /^Spent, /)).toContainText(cad(largest.amount));
    expect(await overflow(page)).toBe(0);
  });
}

test('the grid stays where it was scrolled to when the comparison changes', async ({ page }) => {
  await page.goto(`/spending?period=${lastMonth}&view=grid`);
  const grid = page.getByRole('grid', { name: 'Last 12 months by category, CAD' });
  const heads = grid.getByRole('columnheader');
  await expect(heads).toHaveCount(16);
  const position = () => grid.locator('..').evaluate((frame) => frame.scrollLeft);
  await expect.poll(position).toBeGreaterThan(60);
  await grid.locator('..').evaluate((frame) => {
    frame.scrollLeft = 60;
  });
  await compareWith(page, 'Nothing');
  await expect(heads).toHaveCount(15);
  await settled(page);
  expect(await position()).toBe(60);
  await compareWith(page, 'Prior month');
  await expect(heads).toHaveCount(16);
  await settled(page);
  expect(await position()).toBe(60);
});

test('the difference follows what the month is compared with', async ({ page, app }) => {
  const days = daysInRange({ from: `${thisMonth}-01`, to: today() });
  /** What was spent in the same days of the month so many months ago. */
  const soFar = (back: number) => {
    const { from, to } = periodRange(addPeriods(thisMonth, -back));
    const lines = expenses(readLines(app.databasePath, { from, to }));
    return spent(lines.filter(({ date }) => date < addDays(from, days)));
  };
  const average = (count: number) =>
    Math.round(
      Array.from({ length: count }, (_, i) => soFar(i + 1)).reduce((a, b) => a + b) / count,
    );
  const now = soFar(0);

  await page.goto('/spending');
  await expect(total(page)).toContainText(cad(now));
  const expectComparison = async (label: RegExp, before: number) => {
    await expect(card(page, label)).toContainText(cad(before));
    const change = now - before;
    const words = change > 0 ? 'Up ' : change < 0 ? 'Down ' : 'No change, ';
    await expect(total(page)).toContainText(`${words}${cad(Math.abs(change))}`);
  };
  await expectComparison(/^Prior month, /, soFar(1));
  await compareWith(page, 'Same month last year');
  await expectComparison(/^Same month last year, /, soFar(12));
  await compareWith(page, 'Average of 3 months');
  await expectComparison(/^Average of 3 months/, average(3));
  await compareWith(page, 'Average of 6 months');
  await expectComparison(/^Average of 6 months/, average(6));
  await compareWith(page, 'Average of 12 months');
  await expectComparison(/^Average of 12 months/, average(12));
  await compareWith(page, 'Nothing');
  await expect(total(page)).not.toContainText(/Up |Down |No change/);
  await expect(page).toHaveURL(/compare=none/);
});

test('the line of the month ends at its total, and a day opens what was spent by then', async ({
  page,
  app,
}) => {
  const { from, to } = periodRange(lastMonth);
  const lines = expenses(readLines(app.databasePath, { from, to }));
  await page.goto(`/spending?period=${lastMonth}`);
  const chart = page.getByRole('figure', { name: 'Spending so far, day by day, CAD' });
  const days = chart.getByRole('row');
  const count = daysInRange({ from, to });
  const last = days.nth(count).getByRole('button');
  await expect(last).toHaveText(cad(spent(lines)));
  const tenth = addDays(from, 9);
  const early = lines.filter(({ date }) => date <= tenth);
  await days.nth(10).getByRole('button').press('Enter');
  await expect(panel(page)).toContainText(`${cad(spent(early))}${early.length} line`);
  await expect(page).toHaveURL(new RegExp(`until=${tenth}`));
});

test('the day-by-day chart is one Tab stop, with the arrow keys between its days', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/spending?period=${lastMonth}`);
  const chart = section(page).getByRole('figure', { name: /day by day/ });
  const days = chart.getByRole('row');
  await expect(chart).toBeVisible();
  const inChart = () => chart.evaluate((figure) => figure.contains(document.activeElement));
  const focused = page.locator(':focus');
  const day = focused.locator('xpath=ancestor::tr');
  // From the last thing before the chart, one press gets in and the next one out again.
  for (let presses = 0; !(await inChart()); presses += 1) {
    expect(presses).toBeLessThan(40);
    await page.keyboard.press('Tab');
  }
  await expect(chart.getByRole('grid')).toBeInViewport();
  await expect(chart.getByRole('grid')).toHaveAccessibleDescription(/^Arrow keys move/);
  await expect(day).toHaveText((await days.nth(1).textContent()) ?? '');
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Home');
  await expect(day).toHaveText((await days.last().textContent()) ?? '');
  await page.keyboard.press('ArrowUp');
  const chosen = (await days.nth(-2).textContent()) ?? '';
  await expect(day).toHaveText(chosen);
  expect(await focused.evaluate((element) => getComputedStyle(element).boxShadow)).not.toBe('none');
  await page.keyboard.press('Tab');
  expect(await inChart()).toBe(false);
  await page.keyboard.press('Shift+Tab');
  await expect(day, 'remembered').toHaveText(chosen);
  await page.keyboard.press('Shift+Tab');
  expect(await inChart()).toBe(false);

  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(day).toHaveText(chosen);

  // What a screen reader gets of the day says no more than what is on screen.
  await page.getByRole('button', { name: 'Hide amounts' }).click();
  await expect(chart.getByRole('grid')).toContainText('••••');
  expect(await chart.ariaSnapshot()).not.toMatch(/\$\d/);
});

test('the flow has one Tab stop for each of its lists', async ({ page }) => {
  await page.goto(`/spending?period=${lastMonth}&view=flow`);
  const flow = page.getByRole('figure', { name: 'From income to spending by category, CAD' });
  const [sources, uses] = ['Came from', 'Went to'].map((name) =>
    flow.getByRole('list', { name }).getByRole('button'),
  ) as [Locator, Locator];
  await sources.first().focus();
  await page.keyboard.press('Tab');
  await expect(uses.first()).toBeFocused();
  await page.keyboard.press('End');
  await expect(uses.last()).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(uses.nth(-2)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(flow.locator(':focus')).toHaveCount(0);
  await page.keyboard.press('Shift+Tab');
  await expect(uses.nth(-2), 'remembered').toBeFocused();
  const name = await uses.nth(-2).locator('[title]').getAttribute('title');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name ?? '');
});

test('a view is the same again from its URL, after a reload and with Back', async ({
  page,
  context,
}) => {
  // Without the axes of the charts, which leave out days depending on what was drawn before.
  const content = (of: Page) =>
    of.getByRole('main').evaluate((main) => {
      const copy = main.cloneNode(true) as HTMLElement;
      for (const drawing of copy.querySelectorAll('svg')) drawing.remove();
      return copy.textContent;
    });
  await page.goto('/spending');
  await settled(page);
  const start = await content(page);
  await page.getByRole('button', { name: 'Previous month' }).press('Enter');
  await expect(page).toHaveURL(new RegExp(`period=${lastMonth}`));
  await choose(page, 'Quarter');
  await expect(page.getByRole('button', { name: 'Previous quarter' })).toBeVisible();
  await page.getByRole('button', { name: 'Previous quarter' }).press('Enter');
  await expect(page).toHaveURL(/period=\d{4}-Q\d/);
  await choose(page, 'Payee');
  await compareWith(page, 'Same quarter last year');
  await choose(page, 'Shares');
  await expect(page).toHaveURL(/by=payee.*view=shares/);
  await expect(page.getByRole('figure', { name: 'Spending by payee, CAD' })).toBeVisible();
  await settled(page);
  const view = await content(page);
  expect(view).not.toBe(start);

  await page.reload();
  await settled(page);
  await expect.poll(() => content(page)).toBe(view);
  const copy = await context.newPage();
  await copy.goto(page.url());
  await settled(copy);
  await expect.poll(() => content(copy)).toBe(view);
  await copy.close();

  for (const step of [/compare=last-year/, /by=payee/, /period=\d{4}-Q\d/]) {
    await page.goBack();
    await expect(page).toHaveURL(step);
  }
  while (new URL(page.url()).search) {
    const before = page.url();
    await page.goBack();
    await expect(page).not.toHaveURL(before);
  }
  await expect.poll(() => content(page)).toBe(start);
});

test('what needs a category or a look leads to its lines in the register', async ({
  page,
  app,
}) => {
  const linesOf = (period: string) =>
    expenses(readLines(app.databasePath, periodRange(period))).filter(
      ({ categoryId, reviewed }) => categoryId === null || !reviewed,
    );
  // The latest month with both, as the seeded records do not promise them for each month.
  const period = Array.from({ length: 12 }, (_, i) => addPeriods(lastMonth, -i)).find((key) => {
    const lines = linesOf(key);
    return lines.some((line) => !line.categoryId) && lines.some((line) => !line.reviewed);
  });
  if (!period) throw new Error('No month has uncategorised lines and lines to review');
  const { from, to } = periodRange(period);
  const uncategorised = linesOf(period).filter(({ categoryId }) => categoryId === null);
  const unreviewed = linesOf(period).filter(({ reviewed }) => !reviewed);
  const cases = [
    { lines: uncategorised, text: /^\d+ uncategorised lines?$/, name: 'category', value: 'none' },
    { lines: unreviewed, text: /^\d+ lines? to review$/, name: 'reviewed', value: 'no' },
  ];
  for (const { lines, text, name, value } of cases) {
    await page.goto(`/spending?period=${period}`);
    const link = section(page).getByRole('link', { name: text });
    await expect(link).toHaveText(new RegExp(`^${lines.length} `));
    await link.press('Enter');
    await expect(page).toHaveURL(/\/transactions\?/);
    const params = new URL(page.url()).searchParams;
    expect(params.get(name)).toBe(value);
    expect(params.get('date')).toBe(`${from}..${to}`);
    const totals = page.getByRole('group', { name: 'Totals' });
    await expect(totals).toContainText(`${lines.length} transaction`);
    await expect(totals.getByText('Net').locator('..')).toContainText(cad(-spent(lines)));
    const rows = page.locator('tr[data-row]');
    await expect(rows.first()).toBeVisible();
    const shown = await rows.evaluateAll((all) => all.map((row) => row.getAttribute('data-row')));
    expect(lines.map(({ id }) => id)).toEqual(expect.arrayContaining(shown));
  }
});

test('quarters and years fit the screen in every view', async ({ page }) => {
  for (const per of ['quarter', 'year']) {
    for (const view of ['bars', 'shares', 'flow', 'grid', 'list']) {
      await page.goto(`/spending?per=${per}&view=${view}`);
      await settled(page);
      await expect(total(page)).toBeVisible();
      expect(await overflow(page), `${per}, ${view}`).toBe(0);
    }
  }
});

test('a period to come gives way to the current one, in the URL as well', async ({ page }) => {
  const next = addPeriods(thisMonth, 1);
  for (const path of ['/spending', '/reports/summary']) {
    await page.goto(`${path}?period=${next}`);
    await settled(page);
    await expect(page).toHaveURL(new RegExp(`${path}\\?period=${thisMonth}$`));
    await expect(page.getByText(/^Months to come are not shown\. This is /)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Next month' })).toBeDisabled();
    expect(await overflow(page)).toBe(0);
  }
  await page.getByRole('button', { name: 'Previous month' }).press('Enter');
  await expect(page).toHaveURL(new RegExp(`period=${lastMonth}$`));
  await expect(page.getByText(/to come are not shown/)).toHaveCount(0);
});

test('small amounts have an axis with cents, and no share beside a group below zero', async ({
  page,
  freshApp,
}) => {
  const [groceries, account] = changeDatabase(freshApp.databasePath, (db) => {
    const { id: accountId } = addAccount(db, { name: 'Pocket money' });
    const [first, second] = db
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.kind, 'expense'), isNull(categories.parentId)))
      .all();
    if (!first || !second) throw new Error('The demo data has no two categories of spending');
    const add = (date: string, amount: number, categoryId: string) =>
      addTransaction(db, { accountId, date, amount, categoryId });
    const month = (count: number) => periodRange(addPeriods(thisMonth, -count)).from;
    add(month(1), -999, first.id);
    add(month(2), -14_050, first.id);
    add(month(2), 3000, second.id);
    add(month(3), -999, first.id);
    add(month(3), 999, first.id);
    return [first.id, accountId];
  });
  const open = (count: number) =>
    page.goto(
      `${freshApp.url}/reports?chart=bars&account=${account}&date=${Object.values(periodRange(addPeriods(thisMonth, -count))).join('..')}`,
    );
  await open(1);
  const chart = page.getByRole('figure', { name: 'Spending by category' });
  await expect(chart.locator('.recharts-yAxis-tick-labels text')).toHaveText([
    '$0.00',
    '$2.50',
    '$5.00',
    '$7.50',
    '$10.00',
  ]);

  await open(2);
  await expect(row(page, groceries)).toContainText('$140.50');
  await expect(row(page, groceries)).toContainText('–');
  await expect(row(page, groceries)).not.toContainText('%');

  await open(3);
  await expect(row(page, groceries)).toContainText('$0.00');
  await expect(page.getByText('Nothing to chart for this period.')).toBeVisible();
});

test('Back leaves a period to come that was replaced, and does not return to it', async ({
  page,
}) => {
  for (const path of ['/spending', '/reports/summary']) {
    await page.goto(`${path}?period=${lastMonth}`);
    await settled(page);
    await page.goto(`${path}?period=${addPeriods(thisMonth, 1)}`);
    await expect(page).toHaveURL(new RegExp(`${path}\\?period=${thisMonth}$`));
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${path}\\?period=${lastMonth}$`));
    await settled(page);
    await expect(page).toHaveURL(new RegExp(`${path}\\?period=${lastMonth}$`));
    await expect(page.getByText(/to come are not shown/)).toHaveCount(0);
  }
});

test('a long grid looks the same with only its rows in view drawn', async ({ page, freshApp }) => {
  const isPhone = (page.viewportSize()?.width ?? 0) < 640;
  const count = 300;
  changeDatabase(freshApp.databasePath, (db) => {
    const { id: accountId } = addAccount(db, { name: 'Pocket money' });
    for (let index = 0; index < count; index += 1) {
      const { id: payeeId } = addPayee(db, `Shop ${'with a name '.repeat(index % 4)}${index}`);
      const date = periodRange(addPeriods(thisMonth, -1 - (index % 12))).from;
      const amount = index % 25 === 0 ? 4_321_099 : -(1000 + index * 731);
      addTransaction(db, { accountId, payeeId, date, amount });
    }
  });
  await page.goto(`${freshApp.url}/spending?period=${lastMonth}&view=grid&by=payee`);
  await page.getByRole('button', { name: /^Show all / }).press('Enter');
  const grid = page.getByRole('grid', { name: 'Last 12 months by payee, CAD' });
  const rows = grid.locator('tr[data-index]');
  const look = () =>
    grid.evaluate(
      (table, isPhone) => ({
        // On a phone a long name takes two lines, which is not known of a row before it is drawn.
        height: isPhone ? null : table.getBoundingClientRect().height,
        columns: [...table.querySelectorAll('thead th')].map((heading) =>
          Math.round(heading.getBoundingClientRect().width),
        ),
      }),
      isPhone,
    );
  await expect(grid).toHaveAttribute('aria-rowcount', /^\d{3}$/);
  expect(await rows.count()).toBeLessThan(120);
  const partly = await look();

  const stop = grid.locator('[tabindex="0"]');
  await stop.focus();
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  expect(await rows.count()).toBeGreaterThan(count);
  expect(await look()).toEqual(partly);
  await expect(stop).toBeFocused();
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await expect.poll(() => rows.count()).toBeLessThan(120);
  await expect(stop).toBeFocused();

  await grid.evaluate((table) => {
    const { top, height } = table.getBoundingClientRect();
    window.scrollBy(0, top + height / 2);
  });
  // There are rows in the middle of the window, where the page stays, and the columns keep their width.
  const middle = () =>
    grid.evaluate((table) => {
      const left = table.parentElement?.getBoundingClientRect().left ?? 0;
      const found = document.elementFromPoint(left + 20, window.innerHeight / 2);
      return Number(found?.closest('tr')?.dataset.index ?? -1);
    });
  await expect.poll(middle).toBeGreaterThan(100);
  const [from, at] = [await page.evaluate(() => window.scrollY), await middle()];
  await page.evaluate(() => new Promise((done) => setTimeout(done, 200)));
  expect([await page.evaluate(() => window.scrollY), await middle()]).toEqual([from, at]);
  expect(await look()).toEqual(partly);

  await stop.focus();
  await page.keyboard.press('Control+End');
  await expect(rows.last().locator('td').last()).toBeFocused();
  await expect(rows.last()).toBeInViewport();
  await page.keyboard.press('Control+Home');
  await expect(rows.first().locator('th button')).toBeFocused();
  await expect(rows.first()).toBeInViewport();
  expect(await overflow(page)).toBe(0);
});
