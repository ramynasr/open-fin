import type { Locator, Page } from '@playwright/test';
import type { CalendarDay, CalendarMonth } from '../src/shared/calendar';
import { addDays, addMonths, addPeriods, periodOf, today } from '../src/shared/dates';
import type { Reference } from '../src/shared/reference';
import { expect, test } from './test';

const dateText = new Intl.DateTimeFormat('en-CA', { dateStyle: 'medium', timeZone: 'UTC' });
const formatDate = (date: string) => dateText.format(new Date(date));
/** When the rent of the demo data is due next, after today. Two months ahead always has it. */
const rentDay = addMonths(`${today().slice(0, 7)}-01`, 1);

const section = (page: Page) => page.getByRole('region', { name: 'Canadian dollars', exact: true });
const list = (page: Page) => section(page).getByRole('grid', { name: /^What is known to come/ });
const rows = (page: Page) => list(page).locator('tr[data-row]');
/** The day of the chart in the table behind it. */
const chartDay = (page: Page, date: string) =>
  section(page)
    .getByRole('figure')
    .getByRole('row', { name: formatDate(date) });
const panel = (page: Page) => page.getByRole('dialog');
const settled = (page: Page) => expect(page.locator('[aria-busy=false]')).toBeVisible();
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Every amount in a text, in cents and in order. */
const amountsIn = (text: string) =>
  [...text.matchAll(/(-?)\$([\d,]+\.\d\d)/g)].map(
    ([, sign, digits]) => Number(`${sign}${digits?.replace(/[,.]/g, '')}`) || 0,
  );
const amountsOf = async (locator: Locator) => amountsIn((await locator.textContent()) ?? '');

async function openBills(page: Page, search = '&span=2m') {
  const response = await page.request.get('/api/reference');
  const { accounts } = (await response.json()) as Reference;
  const bills = accounts.find(({ name }) => name === 'Bills Chequing');
  if (!bills) throw new Error('The demo data has no Bills Chequing');
  await page.goto(`/calendar?account=${bills.id}${search}`);
  await expect(section(page)).toBeVisible();
}

test('the balance of the chequing account dips by the rent on the day it is due', async ({
  page,
}) => {
  await openBills(page);
  const texts = await rows(page).allTextContents();
  const at = texts.findIndex((text) => text.includes('Rent') && text.includes(formatDate(rentDay)));
  expect(at, 'the rent is in the list').toBeGreaterThan(-1);
  const [rent = 0, after = 0] = amountsIn(texts[at] ?? '');
  const now = await amountsOf(section(page).getByText('Balance now').locator('..'));
  const before = at === 0 ? now[0] : amountsIn(texts[at - 1] ?? '')[1];
  expect(rent).toBeLessThan(-100_000);
  expect(after).toBe((before ?? 0) + rent);

  // The chart has the same dip: that day changes by all that happens on it.
  const ofDay = texts.filter((text) => text.includes(formatDate(rentDay)));
  const change = ofDay.reduce((sum, text) => sum + (amountsIn(text)[0] ?? 0), 0);
  const [dayBefore = 0] = await amountsOf(chartDay(page, addDays(rentDay, -1)));
  expect(await amountsOf(chartDay(page, rentDay))).toEqual([dayBefore + change]);

  // And the callout is the lowest day of the chart.
  const all = await amountsOf(section(page).getByRole('figure').locator('tbody'));
  const lowest = section(page).getByText(/^Lowest point, /);
  expect(await amountsOf(lowest.locator('..'))).toEqual([Math.min(...all)]);
  expect(await overflow(page)).toBe(0);
});

test('another range changes the figures, the chart and the list', async ({ page }) => {
  await openBills(page, '');
  const chart = section(page).getByRole('figure').locator('tbody tr');
  const last = (months: number) => addDays(addMonths(today(), months), -1);
  await expect(section(page).getByText(`Expected on ${formatDate(last(1))}`)).toBeVisible();
  const [first, count] = [
    await chart.count(),
    Number(await list(page).getAttribute('aria-rowcount')),
  ];

  await page.getByRole('combobox', { name: 'How far ahead' }).click();
  await page.getByRole('option', { name: 'Next 3 months' }).click();
  await expect(page).toHaveURL(/span=3m/);
  await settled(page);
  await expect(section(page).getByText(`Expected on ${formatDate(last(3))}`)).toBeVisible();
  expect(await chart.count()).toBeGreaterThan(first + 50);
  await expect(chart.last()).toContainText(formatDate(last(3)));
  expect(Number(await list(page).getAttribute('aria-rowcount'))).toBeGreaterThan(count + 5);
  await page.goBack();
  await expect(section(page).getByText(`Expected on ${formatDate(last(1))}`)).toBeVisible();
});

test('a day opens with its events by pointer and by keyboard, and gives the focus back', async ({
  page,
}) => {
  await openBills(page);
  const rent = rows(page)
    .filter({ hasText: 'Rent' })
    .filter({ hasText: formatDate(rentDay) });
  await rent.click();
  await expect(panel(page)).toHaveAccessibleName(formatDate(rentDay));
  await expect(panel(page).getByRole('listitem').filter({ hasText: 'Rent' })).toContainText(
    'Bill · Bills Chequing',
  );
  expect(await overflow(page)).toBe(0);
  const scroll = await page.evaluate(() => window.scrollY);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(page).not.toHaveURL(/day=/);
  await expect(list(page)).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(scroll);

  // The row is still the active one, so Enter opens it again.
  await page.keyboard.press('Enter');
  await expect(panel(page)).toHaveAccessibleName(formatDate(rentDay));
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);

  const day = chartDay(page, rentDay).getByRole('button');
  await day.focus();
  await page.keyboard.press('Enter');
  await expect(panel(page)).toHaveAccessibleName(formatDate(rentDay));
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(day).toBeFocused();
});

test('what is overdue can be left out, and what is entered ahead leads to its transaction', async ({
  page,
  freshApp,
}) => {
  const { accounts } = (await (
    await page.request.get(`${freshApp.url}/api/reference`)
  ).json()) as Reference;
  const everyday = accounts.find(({ name }) => name === 'Everyday Chequing');
  const date = addDays(today(), 3);
  const added = await page.request.post(`${freshApp.url}/api/transactions`, {
    headers: { origin: freshApp.url },
    data: { accountId: everyday?.id, date, amount: -4321, payeeName: 'Cardboard Moose Repairs' },
  });
  expect(added.ok(), await added.text()).toBe(true);

  await page.goto(`${freshApp.url}/calendar?account=${everyday?.id}`);
  const overdue = rows(page).filter({ hasText: 'Overdue' });
  await expect(overdue).toHaveCount(1);
  await expect(rows(page).first()).toContainText('Overdue');
  await page.getByRole('switch', { name: 'Leave out overdue (1)' }).click();
  await expect(overdue).toHaveCount(0);

  await rows(page).filter({ hasText: 'Cardboard Moose Repairs' }).click();
  await panel(page).getByRole('button', { name: 'Open transaction' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit transaction' });
  await expect(editor.getByRole('textbox', { name: 'Amount' })).toHaveValue('43.21');
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect(panel(page)).toHaveAccessibleName(formatDate(date));

  await panel(page).getByRole('link', { name: 'Open in Transactions' }).click();
  await expect(page).toHaveURL(/\/transactions\?/);
  const register = page.locator('tr[data-row]');
  await expect(register).toHaveCount(1);
  await expect(register).toContainText('Cardboard Moose Repairs');
});

test('the focus stays in the panel after a deletion or another date, and goes back to the chart', async ({
  page,
  freshApp,
}) => {
  const { accounts } = (await (
    await page.request.get(`${freshApp.url}/api/reference`)
  ).json()) as Reference;
  const everyday = accounts.find(({ name }) => name === 'Everyday Chequing');
  const [first, second] = [addDays(today(), 3), addDays(today(), 5)];
  for (const [payeeName, date] of [
    ['Cardboard Moose Repairs', first],
    ['Paper Canoe Rentals', first],
    ['Tin Beaver Books', second],
  ]) {
    const added = await page.request.post(`${freshApp.url}/api/transactions`, {
      headers: { origin: freshApp.url },
      data: { accountId: everyday?.id, date, amount: -4321, payeeName },
    });
    expect(added.ok(), await added.text()).toBe(true);
  }
  await page.goto(`${freshApp.url}/calendar?account=${everyday?.id}`);
  const editor = page.getByRole('dialog', { name: 'Edit transaction' });
  const title = page.getByRole('heading', { name: formatDate(first) });
  const open = (name: string) =>
    page
      .getByRole('dialog', { name: formatDate(first) })
      .getByRole('listitem')
      .filter({ hasText: name })
      .getByRole('button', { name: 'Open transaction' })
      .click();

  await rows(page).filter({ hasText: 'Cardboard Moose Repairs' }).click();
  await open('Cardboard Moose Repairs');
  await editor.getByRole('button', { name: 'Delete' }).click();
  await expect(editor).toHaveCount(0);
  await expect(panel(page).getByText('Cardboard Moose Repairs')).toHaveCount(0);
  await expect(title).toBeFocused();

  await open('Paper Canoe Rentals');
  await editor.getByLabel('Date', { exact: true }).fill(second);
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor).toHaveCount(0);
  await expect(panel(page).getByText('Paper Canoe Rentals')).toHaveCount(0);
  await expect(title).toBeFocused();
  await expect(panel(page).getByText('Nothing is known to come on this day.')).toBeVisible();
  // Enter does nothing to the list behind the panel.
  await page.keyboard.press('Enter');
  await expect(panel(page)).toHaveAccessibleName(formatDate(first));
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(list(page)).toBeFocused();

  const figure = section(page).getByRole('figure').first();
  const plot = figure.locator('.recharts-cartesian-grid-horizontal');
  /** Presses the drawing at a day: the days of the table are spread evenly from edge to edge. */
  const pressDay = async (date: string, cursor: string) => {
    const days = await figure.locator('tbody tr').allTextContents();
    const index = days.findIndex((day) => day.startsWith(formatDate(date)));
    await plot.scrollIntoViewIfNeeded();
    const box = await plot.boundingBox();
    if (!box || index < 0) throw new Error(`The chart does not have ${date}`);
    const x = box.x + (box.width * index) / (days.length - 1);
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await expect(figure.locator('.recharts-tooltip-wrapper')).toContainText(formatDate(date));
    const shown = () =>
      page.evaluate(
        ([left, top]) => getComputedStyle(document.elementFromPoint(left, top) as Element).cursor,
        [x, y] as const,
      );
    await expect.poll(shown).toBe(cursor);
    await page.mouse.click(x, y);
  };
  // Nothing is left on the first day, and there is nothing to open.
  await pressDay(first, 'default');
  await pressDay(second, 'pointer');
  await expect(panel(page)).toHaveAccessibleName(formatDate(second));
  await expect(panel(page).locator(':focus')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(section(page).getByText(/^At the end of each day/)).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(section(page).getByRole('figure').locator(':focus')).toHaveCount(1);
});

const fullDate = new Intl.DateTimeFormat('en-CA', { dateStyle: 'full', timeZone: 'UTC' });
const monthText = new Intl.DateTimeFormat('en-CA', {
  ...{ month: 'long', year: 'numeric', timeZone: 'UTC' },
});
const formatMonth = (month: string) => monthText.format(new Date(`${month}-01`));
const rentMonth = periodOf(rentDay, 'month');
/** A day of the month: a cell of the grid, or an item of the list on a phone. */
function monthDay(page: Page, date: string) {
  const isPhone = (page.viewportSize()?.width ?? 0) < 640;
  const name = fullDate.format(new Date(date));
  if (!isPhone) return page.locator(`[role=gridcell][data-date="${date}"]`);
  const button = page.getByRole('button', { name });
  return page
    .getByRole('list', { name: formatMonth(date.slice(0, 7)) })
    .getByRole('listitem')
    .filter({ has: button });
}
/** What takes the focus of that day. */
const dayStop = (page: Page, date: string) =>
  monthDay(page, date).and(page.getByRole('gridcell')).or(monthDay(page, date).getByRole('button'));

test('the month has the rent on its day, and opens it by keyboard', async ({ page }) => {
  await page.goto('/calendar');
  await page.getByRole('tab', { name: 'Month' }).click();
  await expect(page).toHaveURL(/view=month/);
  await page.getByRole('button', { name: 'Next month' }).click();
  await expect(
    page.getByRole('heading', { name: `In and out in ${formatMonth(rentMonth)}` }),
  ).toBeVisible();
  await expect(monthDay(page, rentDay)).toContainText('Upcoming:Rent');
  expect(await overflow(page)).toBe(0);

  const stop = dayStop(page, rentDay);
  await stop.focus();
  await page.keyboard.press('Enter');
  await expect(panel(page)).toHaveAccessibleName(formatDate(rentDay));
  await expect(panel(page).getByRole('listitem').filter({ hasText: 'Rent' })).toContainText(
    'Bill · Bills Chequing',
  );
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(stop).toBeFocused();
});

test('the arrow keys move between the days of the grid', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) < 640, 'a phone has a list of days');
  await page.goto(`/calendar?view=month&month=${rentMonth}`);
  const tenth = addDays(rentDay, 9);
  await monthDay(page, tenth).focus();
  for (const [key, days] of [
    ['ArrowRight', 1],
    ['ArrowDown', 8],
    ['ArrowLeft', 7],
    ['ArrowUp', 0],
  ] as const) {
    await page.keyboard.press(key);
    await expect(monthDay(page, addDays(tenth, days))).toBeFocused();
  }
});

test('the keys lead to the ends of a week and to other months, and Tab skips the panels', async ({
  page,
}) => {
  test.skip((page.viewportSize()?.width ?? 0) < 640, 'a phone has a list of days');
  await page.goto('/calendar?view=month&month=2026-01');
  const focused = page.locator(':focus');
  await monthDay(page, '2026-01-31').focus();
  const scroll = await page.evaluate(() => window.scrollY);
  for (const [key, date] of [
    ['Home', '2026-01-25'],
    ['End', '2026-01-31'],
    ['PageDown', '2026-02-28'],
    ['PageUp', '2026-01-28'],
  ] as const) {
    await page.keyboard.press(key);
    await expect(focused).toHaveAttribute('data-date', date);
    // February 2026 has a week less, which makes the page shorter.
    if (key === 'End') expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
  }
  await expect(page).toHaveURL(/month=2026-01/);
  await expect(page.getByRole('grid')).toHaveAccessibleDescription(/Page Up and Page Down/);

  for (const name of ['Month', 'Projected balance']) {
    await page.getByRole('tab', { name }).click();
    await expect(page.locator('[aria-busy=false]')).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('combobox', { name: /Accounts/ })).toBeFocused();
  }
});

test('keys go on from a month that is loading, and the focus survives one that fails', async ({
  page,
  consoleErrors,
}) => {
  test.skip((page.viewportSize()?.width ?? 0) < 640, 'a phone has a list of days');
  let answer: 'now' | 'later' | 'never' = 'now';
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/calendar/month?*', async (route) => {
    if (answer === 'later') await released;
    if (answer !== 'never') return route.continue();
    const error = { code: 'validation', message: 'Refused by the test' };
    return route.fulfill({ status: 400, json: { error } });
  });
  // One where the grid is taller than the window, so that there is something to scroll.
  await page.setViewportSize({ width: 1280, height: 500 });
  await page.goto('/calendar?view=month&month=2026-01');
  const focused = page.locator(':focus');
  await monthDay(page, '2026-01-21').focus();
  answer = 'later';
  await page.keyboard.press('PageDown');
  await expect(page.locator('[aria-busy=true]')).toBeVisible();
  // The browser takes the focus from what is inert.
  await expect(focused).toHaveCount(0);
  const scroll = await page.evaluate(() => window.scrollY);
  await page.keyboard.press('PageDown');
  await expect(page).toHaveURL(/month=2026-03/);
  expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
  answer = 'now';
  release();
  await expect(focused).toHaveAttribute('data-date', '2026-03-21');
  await expect(page.getByRole('grid')).toHaveAccessibleName(/^March 2026/);

  answer = 'never';
  await page.keyboard.press('PageDown');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeFocused();
  answer = 'now';
  await page.keyboard.press('Enter');
  await expect(focused).toHaveAttribute('data-date', '2026-04-21');
  expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('a status of 400')]);
});

test('no amount is cut in the narrowest grid, a long name is', async ({ page, freshApp }) => {
  const { accounts } = (await (
    await page.request.get(`${freshApp.url}/api/reference`)
  ).json()) as Reference;
  const everyday = accounts.find(({ name }) => name === 'Everyday Chequing');
  const [month, ordinary] = [3, 4].map((count) =>
    addPeriods(periodOf(today(), 'month'), count),
  ) as [string, string];
  for (const [date, amount] of [
    [`${month}-10`, -345_678],
    [`${month}-10`, 1_234_567],
    [`${month}-11`, -12_345_678],
    [`${month}-12`, -8_697],
    // What a screen reader hears about these must not widen the page.
    ...[17, 18, 19, 20, 21, 22, 23].map((day) => [`${month}-${day}`, -5_432_109_876] as const),
    // Money in on each day of a week, in the thousands: the sign makes it wider than money out.
    ...[17, 18, 19, 20, 21, 22, 23].map((day) => [`${ordinary}-${day}`, 888_888] as const),
  ] as const) {
    const added = await page.request.post(`${freshApp.url}/api/transactions`, {
      headers: { origin: freshApp.url },
      data: {
        ...{ accountId: everyday?.id, date, amount },
        payeeName: 'The Extraordinarily Long Company of Cardboard Moose Repairs',
      },
    });
    expect(added.ok(), await added.text()).toBe(true);
  }
  for (const width of [640, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${freshApp.url}/calendar?view=month&month=${month}`);
    const cell = page.locator(`[role=gridcell][data-date="${month}-10"]`);
    await expect(cell).toContainText('$12,345.67');
    const cut = await page.getByRole('grid').evaluate((grid) => {
      return [...grid.querySelectorAll('.whitespace-nowrap')].flatMap((amount) => {
        const [own, cell] = [amount, amount.closest('td') as Element].map((element) =>
          element.getBoundingClientRect(),
        ) as [DOMRect, DOMRect];
        return own.left >= cell.left && own.right <= cell.right ? [] : [amount.textContent];
      });
    });
    expect(cut, `${width} px`).toEqual([]);
    const name = cell.getByText(/^The Extraordinarily Long/).first();
    expect(await name.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    expect(await overflow(page)).toBe(0);
  }

  // With ordinary amounts nothing has to scroll, also where the menu takes some room.
  await page.setViewportSize({ width: 768, height: 900 });
  const around = [-2, -1, 1].map((count) => addPeriods(periodOf(today(), 'month'), count));
  for (const shown of [ordinary, ...around]) {
    await page.goto(`${freshApp.url}/calendar?view=month&month=${shown}`);
    const grid = page.getByRole('grid', { name: formatMonth(shown) });
    await expect(grid).toBeVisible();
    expect(
      await grid.evaluate(({ parentElement: box }) =>
        box ? box.scrollWidth - box.clientWidth : -1,
      ),
      shown,
    ).toBe(0);
  }
});

test('a day of the month leads to exactly its transactions, a year back too', async ({ page }) => {
  const lastMonth = addPeriods(periodOf(today(), 'month'), -1);
  const response = await page.request.get(`/api/calendar/month?month=${lastMonth}`);
  const { days } = (await response.json()) as CalendarMonth;
  const countOf = ({ entries }: CalendarDay) =>
    entries.filter(({ source }) => source === 'transaction').length;
  const [busiest] = days
    .filter(({ isOutside }) => !isOutside)
    .toSorted((a, b) => countOf(b) - countOf(a));
  if (!busiest) throw new Error('Last month has no days');
  expect(countOf(busiest)).toBeGreaterThan(3);

  await page.goto(`/calendar?view=month&month=${lastMonth}`);
  await dayStop(page, busiest.date).click();
  await expect(panel(page).getByRole('button', { name: /^Open transaction: / })).toHaveCount(
    countOf(busiest),
  );
  await panel(page).getByRole('link', { name: 'Open in Transactions' }).click();
  await expect(page.locator('tr[data-row]')).toHaveCount(countOf(busiest));

  for (const months of [-12, 12]) {
    const month = addPeriods(periodOf(today(), 'month'), months);
    await page.goto(`/calendar?view=month&month=${month}`);
    await expect(
      page.getByRole('heading', { name: `In and out in ${formatMonth(month)}` }),
    ).toBeVisible();
    await expect(page.getByText(/is worked out up to/)).toHaveCount(0);
    await expect(page.getByText('Nothing in or out')).toHaveCount(0);
  }
});

/** How far the text of an element stands out from what is behind it, as WCAG 1.4.3 counts it. */
const contrastOf = (locator: Locator) =>
  locator.evaluate((element) => {
    const pixel = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
    if (!pixel) throw new Error('There is no canvas to mix the colours on');
    const backgrounds: string[] = [];
    for (let box: Element | null = element; box; box = box.parentElement) {
      backgrounds.unshift(getComputedStyle(box).backgroundColor);
    }
    /** How light it is with every colour laid over the one before, as they may be see-through. */
    const lightness = (colours: string[]) => {
      for (const colour of colours) {
        pixel.fillStyle = colour;
        pixel.fillRect(0, 0, 1, 1);
      }
      const [red = 0, green = 0, blue = 0] = [...pixel.getImageData(0, 0, 1, 1).data].map((part) =>
        part <= 10 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4,
      );
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    const behind = lightness(backgrounds);
    const text = lightness([...backgrounds, getComputedStyle(element).color]);
    return (Math.max(behind, text) + 0.05) / (Math.min(behind, text) + 0.05);
  });

for (const colorScheme of ['light', 'dark'] as const) {
  test(`both tabs can be read in ${colorScheme} appearance`, async ({ page }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.goto('/calendar');
    await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
    for (const name of ['Projected balance', 'Month']) {
      expect(await contrastOf(page.getByRole('tab', { name })), name).toBeGreaterThanOrEqual(4.5);
    }
  });
}
