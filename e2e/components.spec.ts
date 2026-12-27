import { readdir, readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect, test } from './test';

// Each test runs at 1280 px and at 390 px, and fails on any console error: see e2e/test.ts.

const table = (page: Page) => page.getByRole('treegrid', { name: 'Demo transactions' });
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 640;

const tableState = (page: Page, name: string) =>
  page.getByRole('group', { name: 'Table state' }).getByRole('radio', { name }).check();

/** The table scrolls inside the element around it. */
const frame = (page: Page) => table(page).locator('..');
const scrollTop = (page: Page) => frame(page).evaluate((element) => element.scrollTop);

async function scrollTo(page: Page, top: number) {
  await frame(page).evaluate((element, to) => element.scrollTo(0, to), top);
  await expect.poll(() => rowInView(page, 0)).not.toBeUndefined();
}

/** The id of a row that is fully in view, counted from the top of the frame. */
const rowInView = (page: Page, position: number) =>
  frame(page).evaluate((element, at) => {
    const { top, bottom } = element.getBoundingClientRect();
    const rows = [...element.querySelectorAll<HTMLElement>('tr[data-row]')].filter((row) => {
      const box = row.getBoundingClientRect();
      return box.top >= top + 40 && box.bottom <= bottom;
    });
    return rows[at]?.dataset.row;
  }, position);

test.beforeEach(async ({ page, devUrl }) => {
  await page.goto(`${devUrl}/dev/components`);
  await expect(page.getByRole('heading', { level: 1, name: 'Components' })).toBeVisible();
});

test('the gallery shows every component within the width of the page', async ({ page }) => {
  await expect(page.getByRole('figure')).toHaveCount(9);
  await expect(page.getByRole('progressbar')).toHaveCount(4);
  await expect(page.getByRole('grid', { name: 'Spending by category and month' })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
  for (const state of ['Loading', 'Empty', 'Error']) {
    for (const group of ['Table state', 'Chart state']) {
      await page.getByRole('group', { name: group }).getByRole('radio', { name: state }).check();
    }
  }
  await expect(page.getByRole('alert')).toHaveCount(14);
});

test('table rows can be selected with the pointer, up to the whole query', async ({ page }) => {
  const boxes = table(page).getByRole('checkbox', { name: /^Select .*\d{4}-/ });
  await boxes.nth(0).click();
  await boxes.nth(3).click({ modifiers: ['Shift'] });
  await expect(page.getByText('4 rows selected')).toBeVisible();
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('');
  await table(page).getByRole('checkbox', { name: 'Select all loaded rows' }).click();
  await page.getByRole('button', { name: 'Select all 5,000 matching rows' }).click();
  await boxes.nth(1).click();
  await expect(page.getByText('All matching rows selected, except 1')).toBeVisible();
  await table(page).getByRole('checkbox', { name: 'Select all loaded rows' }).click();
  await expect(page.getByText('All 5,000 matching rows selected')).toBeVisible();
  await page.getByRole('button', { name: 'Clear selection' }).click();
  await expect(page.getByText('rows selected')).toHaveCount(0);
});

test('a click in a scrolled table leaves the rows where they are', async ({ page }) => {
  await tableState(page, 'All 5,000');
  await table(page).scrollIntoViewIfNeeded();
  await scrollTo(page, 4000);
  const clicked = table(page).locator(`tr[data-row="${await rowInView(page, 3)}"]`);
  await clicked.click({ position: { x: 100, y: 12 } });
  await expect(clicked).toHaveAttribute('data-active');
  expect(await scrollTop(page)).toBe(4000);
  const ticked = table(page).locator(`tr[data-row="${await rowInView(page, 5)}"]`);
  await ticked.getByRole('checkbox').click();
  await expect(page.getByText('1 row selected')).toBeVisible();
  expect(await scrollTop(page)).toBe(4000);
});

test('a key press on an active row out of view shows the row before it acts', async ({ page }) => {
  await tableState(page, 'All 5,000');
  await table(page).focus();
  await page.keyboard.press('ArrowDown');
  await scrollTo(page, 9000);
  await page.keyboard.press('Space');
  await expect(table(page).locator('tr[data-active]')).toBeInViewport({ ratio: 1 });
  await expect(page.getByText('row selected')).toHaveCount(0);
  await page.keyboard.press('Space');
  await expect(page.getByText('1 row selected')).toBeVisible();
});

test('a note is saved when its row scrolls away while it is typed', async ({ page }) => {
  test.skip(isPhone(page), 'cards have no notes');
  await tableState(page, 'All 5,000');
  const row = table(page).locator('tr[data-row="t0"]');
  await row.getByRole('button', { name: /^Edit Note/ }).click();
  await page.keyboard.type('Birthday cake');
  await scrollTo(page, 9000);
  await expect(row).toHaveCount(0);
  await scrollTo(page, 0);
  await expect(row.getByRole('button', { name: 'Edit Note: Birthday cake' })).toBeVisible();
});

test('the table works from the keyboard and keeps the active row in view', async ({ page }) => {
  await tableState(page, 'All 5,000');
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
  await expect(table(page)).toHaveAttribute('aria-rowcount', '-1');
  await table(page).focus();
  await page.keyboard.press('End');
  const active = table(page).locator('tr[data-active]');
  const lastRow = async () => {
    await page.keyboard.press('End');
    return Number((await active.getAttribute('data-row'))?.slice(1));
  };
  await expect(active).toHaveAttribute('data-row', 't199');
  await expect.poll(lastRow).toBeGreaterThan(300);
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
    await expect(page.getByRole('button', { name: opener })).toBeFocused();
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
  await expect(page.getByRole('button', { name: 'Delete account' })).toBeFocused();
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
  await stacks.locator('[tabindex="0"]').press('Enter');
  await expect(opened).toContainText('Home, Jan');
  await page.getByRole('button', { name: 'Groceries', exact: true }).click();
  await expect(opened).toContainText('Groceries, all year');
  await page.getByRole('button', { name: /^Total, Jan/ }).click();
  await expect(opened).toContainText('All categories, Jan');
});

test('the label of a target at the top of the axis is not cut off', async ({ page }) => {
  const chart = page.getByRole('figure', { name: 'Saved by month' });
  await chart.scrollIntoViewIfNeeded();
  const drawing = await chart.locator('svg.recharts-surface').first().boundingBox();
  const label = await chart.locator('svg text', { hasText: 'Target' }).boundingBox();
  if (!drawing || !label) throw new Error('the chart has no target label');
  expect(label.y).toBeGreaterThanOrEqual(drawing.y);
});

test('the choice of a transaction shows each of its states', async ({ page }) => {
  const state = (name: string) =>
    page.getByRole('group', { name: 'Choice state' }).getByRole('radio', { name }).check();
  const list = page.getByRole('group', { name: 'Transactions to link' });
  const rows = list.getByRole('radio');
  await expect(rows).toHaveCount(6);
  await rows.first().check();
  await page.getByPlaceholder('Payees and notes').fill('bakery');
  await expect(page.locator('[inert] input[type=radio]')).toHaveCount(6);
  await expect(page.locator('[inert]')).toHaveCount(0);
  await expect(rows.first()).toHaveAccessibleName(/^Harbour Bakery, .+ -\$\d+\.\d\d$/);
  await page.getByPlaceholder('Payees and notes').fill('zebra');
  await expect(page.getByText('No transaction matches.')).toBeVisible();
  await state('Error');
  await expect(
    page.getByRole('alert').filter({ hasText: 'The list could not load' }),
  ).toBeVisible();
  await state('Loading');
  await expect(page.getByText('The list could not load')).toHaveCount(0);
});

test('the built app has no gallery', async ({ page }) => {
  await page.goto('/dev/components');
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  const assets = new URL('../dist/assets/', import.meta.url);
  const scripts = (await readdir(assets)).filter((name) => name.endsWith('.js'));
  const code = (
    await Promise.all(scripts.map((name) => readFile(new URL(name, assets), 'utf8')))
  ).join();
  expect(code).toContain('Page not found');
  expect(code).not.toContain('Fernhill Studio');
});

test('a table can change between rows and cards while it is shown', async ({ page, devUrl }) => {
  const warnings: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning') warnings.push(message.text());
  });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`${devUrl}/dev/components`);
  const table = page.getByRole('treegrid').first();
  await expect(table.locator('tr[data-index]').first()).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(table.locator('tr[data-index]')).toHaveCount(0);
  await expect(table.getByRole('row').nth(1)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(table.locator('tr[data-index]').first()).toBeVisible();
  expect(warnings).toEqual([]);
});
