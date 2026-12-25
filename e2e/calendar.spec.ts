import type { Locator, Page } from '@playwright/test';
import { addDays, addMonths, today } from '../src/shared/dates';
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
  // Enter does nothing to the list behind the panel.
  await page.keyboard.press('Enter');
  await expect(panel(page)).toHaveAccessibleName(formatDate(first));
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(list(page)).toBeFocused();

  const drawing = section(page).locator('.recharts-surface').first();
  const box = await drawing.boundingBox();
  if (!box) throw new Error('The chart is not drawn');
  await drawing.click({ position: { x: box.width / 2, y: box.height / 2 } });
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(section(page).getByText(/^At the end of each day/)).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(section(page).getByRole('figure').locator(':focus')).toHaveCount(1);
});
