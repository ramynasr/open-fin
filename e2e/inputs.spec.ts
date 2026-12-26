import type { Page } from '@playwright/test';
import { todayHeader } from '../src/shared/dates';
import { expect, test } from './test';

const stored = (page: Page, label: string) =>
  page.getByRole('status', { name: `${label} stored`, exact: true });
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name });

test('the built app answers with the reference lists', async ({ request }) => {
  const response = await request.get('/api/reference?include=hidden');
  expect(response.status()).toBe(200);
  expect(Object.keys(await response.json())).toEqual([
    'accounts',
    'categories',
    'tags',
    'payees',
    'defaultCurrency',
  ]);
  const refused = await request.get('/api/reference?include=all');
  expect(refused.status()).toBe(400);
  expect(await refused.json()).toMatchObject({ error: { code: 'validation' } });
});

test.describe('in the gallery', () => {
  test.beforeEach(async ({ page, devUrl }) => {
    // Ranges that move with the date are checked against a day that does not, on both sides.
    await page.clock.setFixedTime(new Date(2026, 4, 17, 12));
    await page.route('**/api/**', async (route) => {
      const response = await route.fetch();
      const headers = { ...response.headers(), [todayHeader]: '2026-05-17' };
      await route.fulfill({ response, headers });
    });
    await page.goto(`${devUrl}/dev/components`);
    await expect(page.getByRole('heading', { level: 2, name: 'Money' })).toBeVisible();
  });

  test('an amount is typed, tidied and turned around from the keyboard', async ({ page }) => {
    const field = page.getByRole('textbox', { name: 'Amount', exact: true });
    await field.fill('1 234,5');
    await expect(stored(page, 'Amount')).toHaveText('-123450');
    await page.keyboard.press('Shift+Tab');
    await expect(field).toHaveValue('1,234.50');
    await expect(button(page, 'Money out, change to in').first()).toBeFocused();
    await page.keyboard.press('Space');
    await expect(stored(page, 'Amount')).toHaveText('123450');
    await field.fill('-20');
    await expect(stored(page, 'Amount')).toHaveText('-2000');
    await field.fill('US$20');
    await expect(stored(page, 'Amount')).toHaveText('null');
    await field.fill('20 or so');
    await expect(stored(page, 'Amount')).toHaveText('null');
    await field.blur();
    await expect(field).toHaveAttribute('aria-invalid', 'true');
  });

  test('amounts can be hidden', async ({ page }) => {
    await expect(page.getByText('+$2,680.00')).toBeVisible();
    await page.getByRole('switch', { name: 'Hide amounts' }).click();
    await expect(page.getByText('Amount hidden')).toHaveCount(4);
    await expect(page.getByText('+$2,680.00')).toHaveCount(0);
  });

  test('a date is typed, or picked in the calendar with the arrow keys', async ({ page }) => {
    const field = page.getByRole('textbox', { name: 'Date', exact: true });
    await field.fill('28 feb');
    await expect(stored(page, 'Date')).toHaveText('2026-02-28');
    await page.keyboard.press('Tab');
    await expect(field).toHaveValue('2026-02-28');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('grid', { name: 'February 2026' })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: /February 28/ })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('grid', { name: 'March 2026' })).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('grid', { name: 'March 2026' })).toHaveCount(0);
    await expect(stored(page, 'Date')).toHaveText('2026-03-08');
  });

  test('a date outside the limits is neither typed nor picked', async ({ page }) => {
    const field = page.getByRole('textbox', { name: 'Date in spring 2026' });
    await field.fill('2026-03-19');
    await expect(stored(page, 'Date in spring 2026')).toHaveText('null');
    await field.press('Tab');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await field.fill('2026-03-20');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: /March 20/ })).toBeFocused();
    await expect(page.getByRole('button', { name: /March 19/ })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Go to the Previous Month' })).toBeDisabled();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await expect(stored(page, 'Date in spring 2026')).toHaveText('2026-03-21');
  });

  test('a form that starts again forgets text it could not read', async ({ page }) => {
    const form = page.getByRole('form', { name: 'Record' });
    const amount = form.getByRole('textbox', { name: 'Record amount' });
    const date = form.getByRole('textbox', { name: 'Record date' });
    await form.getByRole('button', { name: /^Money out/ }).press('Space');
    await amount.fill('12x');
    await date.fill('soon');
    await form.getByRole('button', { name: 'Start again' }).press('Enter');
    await expect(amount).toBeFocused();
    await expect(amount).toHaveValue('');
    await expect(date).toHaveValue('');
    await expect(form.getByRole('button', { name: /^Money out/ })).toBeVisible();

    await form.getByRole('button', { name: 'Save and add another' }).press('Enter');
    await expect(amount).toBeFocused();
    await expect(amount).toHaveAttribute('aria-invalid', 'true');
    await amount.fill('12.50');
    await date.fill('9 mar 2026');
    await page.keyboard.press('Enter');
    await expect(form.getByRole('status', { name: 'Last saved' })).toHaveText(
      '{"amount":-1250,"date":"2026-03-09"}',
    );
    await expect(amount).toHaveValue('');
    await expect(amount).toBeFocused();
  });

  test('months step and jump, up to the first and last one', async ({ page }) => {
    await button(page, 'Previous month').click();
    await expect(button(page, /^November 2025/)).toBeVisible();
    await expect(button(page, 'Previous month')).toBeDisabled();
    await button(page, /^November 2025/).press('Enter');
    const months = page.getByRole('dialog', { name: 'Choose a month' });
    await expect(months).toBeInViewport({ ratio: 1 });
    await expect(months.getByRole('button', { name: 'November' })).toBeFocused();
    await expect(months.getByRole('button', { name: 'October' })).toBeDisabled();
    await months.getByRole('button', { name: 'Next year' }).press('Enter');
    await expect(months.getByRole('button', { name: 'May' })).toBeDisabled();
    await months.getByRole('button', { name: 'April' }).press('Enter');
    await expect(months).toHaveCount(0);
    await expect(button(page, /^April 2026/)).toBeFocused();
    await expect(button(page, 'Next month')).toBeDisabled();
  });

  test('every kind of date range can be chosen, and shows its dates', async ({ page }) => {
    const resolved = page.getByRole('status', { name: 'Resolved range' });
    const picker = page.getByRole('dialog', { name: 'Date range' });
    const open = async () => {
      await button(page, /^Date range:/).press('Enter');
      await expect(picker).toBeInViewport({ ratio: 1 });
    };
    const use = async (dates: string) => {
      await picker.getByRole('button', { name: 'Use this range' }).press('Enter');
      await expect(picker).toHaveCount(0);
      await expect(resolved).toHaveText(dates);
      await expect(button(page, /^Date range:/)).toBeFocused();
    };
    await expect(resolved).toHaveText('2026-04-01 to 2026-04-30');

    await open();
    await picker.getByRole('button', { name: 'Recent 6 months' }).press('Enter');
    await expect(resolved).toHaveText('2025-12-01 to 2026-05-17');

    await open();
    await picker.getByRole('radio', { name: 'Full periods' }).press('Space');
    await picker.getByRole('spinbutton', { name: 'How many' }).fill('3');
    await picker.getByRole('radio', { name: 'Months' }).press('ArrowRight');
    await expect(picker.getByText('Jul 1, 2025 to Mar 31, 2026')).toBeVisible();
    await use('2025-07-01 to 2026-03-31');
    await expect(button(page, 'Date range: Last 3 full quarters')).toBeVisible();

    await open();
    await picker.getByRole('radio', { name: 'Recent' }).press('Space');
    await picker.getByRole('radio', { name: 'Years' }).press('Space');
    await use('2024-01-01 to 2026-05-17');

    await open();
    await picker.getByRole('radio', { name: 'Since' }).press('Space');
    await picker.getByRole('button', { name: 'Use this range' }).press('Enter');
    await expect(picker, 'a date is needed first').toBeVisible();
    await picker.getByRole('textbox', { name: 'From' }).fill('2026-05-18');
    await expect(picker.getByRole('alert')).toContainText('starts after today');
    await picker.getByRole('textbox', { name: 'From' }).fill('2026-02-10');
    await use('2026-02-10 to 2026-05-17');

    await open();
    await picker.getByRole('radio', { name: 'Between' }).press('Space');
    await picker.getByRole('textbox', { name: 'To' }).fill('2026-01-01');
    await expect(picker.getByRole('alert')).toContainText('ends before it starts');
    // A calendar inside the picker closes by itself, not the picker with it.
    await picker.getByRole('button', { name: 'Open the calendar' }).last().press('Enter');
    await expect(page.getByRole('grid', { name: 'January 2026' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('grid', { name: 'January 2026' })).toHaveCount(0);
    await picker.getByRole('textbox', { name: 'To' }).fill('2026-02-20');
    await use('2026-02-10 to 2026-02-20');

    await open();
    await picker.getByRole('button', { name: 'Any date' }).press('Enter');
    await expect(resolved).toHaveText('every date');
  });
});
