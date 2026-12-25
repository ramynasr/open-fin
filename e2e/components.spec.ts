import type { Page } from '@playwright/test';
import { expect, test } from './test';

// Each test runs at 1280 px and at 390 px, and fails on any console error: see e2e/test.ts.

const table = (page: Page) => page.getByRole('treegrid', { name: 'Demo transactions' });
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 640;

test.beforeEach(async ({ page, devUrl }) => {
  await page.goto(`${devUrl}/dev/components`);
  await expect(page.getByRole('heading', { level: 1, name: 'Components' })).toBeVisible();
});

test('the gallery shows every component within the width of the page', async ({ page }) => {
  await expect(page.getByRole('figure')).toHaveCount(4);
  await expect(page.getByRole('progressbar')).toHaveCount(4);
  await expect(page.getByRole('table', { name: 'Spending by category and month' })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
  for (const state of ['Loading', 'Empty', 'Error']) {
    for (const group of ['Table state', 'Chart state']) {
      await page.getByRole('group', { name: group }).getByRole('radio', { name: state }).check();
    }
  }
  await expect(page.getByRole('alert')).toHaveCount(5);
});

test('table rows can be selected with the pointer, up to the whole query', async ({ page }) => {
  const boxes = table(page).getByRole('checkbox', { name: /^Select .*\d{4}-/ });
  await boxes.nth(0).click();
  await boxes.nth(3).click({ modifiers: ['Shift'] });
  await expect(page.getByText('4 rows selected')).toBeVisible();
  await table(page).getByRole('checkbox', { name: 'Select all loaded rows' }).click();
  await page.getByRole('button', { name: 'Select all 5,000 matching rows' }).click();
  await boxes.nth(1).click();
  await expect(page.getByText('4,999 rows selected')).toBeVisible();
  await page.getByRole('button', { name: 'Clear selection' }).click();
  await expect(page.getByText('rows selected')).toHaveCount(0);
});

test('the table works from the keyboard and keeps the active row in view', async ({ page }) => {
  await page
    .getByRole('group', { name: 'Table state' })
    .getByRole('radio', { name: 'All 5,000' })
    .check();
  await table(page).focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(page.getByText('1 row selected')).toBeVisible();
  await page.keyboard.press('End');
  const active = table(page).locator('tr[data-active]');
  await expect(active).toHaveAttribute('data-row', 't4999');
  await expect(active).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Enter');
  await expect(page.getByText('Last opened: ')).not.toContainText('nothing yet');
  await page.keyboard.press('Home');
  await expect(active).toHaveAttribute('data-row', 't0');
  // The row with parts: t4 is the fifth.
  for (let step = 0; step < 4; step++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await expect(table(page).locator('tr[data-row="t4-1"]')).toBeVisible();
});

test('scrolling to the end of a batch loads the next one', async ({ page }) => {
  const count = async () => Number(await table(page).getAttribute('aria-rowcount'));
  const before = await count();
  await table(page).focus();
  await page.keyboard.press('End');
  await expect.poll(count).toBeGreaterThan(before + 100);
});

test('columns sort, hide and stay hidden after a reload', async ({ page }) => {
  test.skip(isPhone(page), 'cards have no columns');
  const firstRow = table(page).locator('tr[data-row]').first();
  await table(page).getByRole('button', { name: 'Amount' }).click();
  await expect(firstRow).toContainText('Fernhill Studio');
  await expect(table(page).getByRole('columnheader', { name: 'Amount' })).toHaveAttribute(
    'aria-sort',
    'descending',
  );
  await page.getByRole('button', { name: 'Columns' }).click();
  await page.getByRole('checkbox', { name: 'Category' }).click();
  await page.getByRole('checkbox', { name: 'Account' }).click();
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(table(page).getByRole('columnheader', { name: 'Account' })).toBeVisible();
  await expect(table(page).getByRole('columnheader', { name: 'Category' })).toHaveCount(0);
});

test('a form guards unsaved changes, as a dialog and as a side panel', async ({ page }) => {
  for (const opener of ['Edit in a dialog', 'Edit in a side panel']) {
    await page.getByRole('button', { name: opener }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit category' });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await dialog.getByRole('textbox', { name: 'Name' }).fill('Tea');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue('Tea');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Discard changes' }).click();
    await expect(dialog).toHaveCount(0);
  }
});

test('a destructive action can be cancelled, and needs the name typed', async ({ page }) => {
  await page.getByRole('button', { name: 'Delete account' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Delete this account?' });
  await expect(dialog.getByRole('button', { name: 'Delete account' })).toBeDisabled();
  await dialog.getByRole('textbox').fill('Everyday');
  await expect(dialog.getByRole('button', { name: 'Delete account' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
});

test('charts open their figures by click and from the keyboard', async ({ page }) => {
  const opened = page.getByText('Last drill-down: ');
  const bars = page.getByRole('figure', { name: 'Spending by month' });
  await bars.locator('.recharts-bar-rectangle').nth(2).click();
  await expect(opened).toContainText('Mar');
  const lines = page.getByRole('figure', { name: 'Spending so far' });
  await lines.scrollIntoViewIfNeeded();
  const box = await lines.locator('.recharts-cartesian-grid').boundingBox();
  if (!box) throw new Error('the line chart has no grid');
  await page.mouse.click(box.x + box.width - 2, box.y + box.height / 2);
  await expect(opened).toContainText('Dec');
  const stacks = page.getByRole('figure', { name: 'Spending by category' });
  await stacks.getByRole('region').focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(opened).toContainText('Home, Jan');
});

test('the built app has no gallery', async ({ page }) => {
  await page.goto('/dev/components');
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
});
