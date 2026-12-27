import { readFileSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import Papa from 'papaparse';
import { closeDatabase, openDatabase } from '../src/db/client';
import { savedFilters } from '../src/db/schema/index';
import { today } from '../src/shared/dates';
import { addGroceries } from './groceries';
import { expect, test } from './test';

const box = (page: Page) => page.getByRole('combobox', { name: 'Search transactions' });
const totals = (page: Page) => page.getByRole('group', { name: 'Totals' });
const pin = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Pinned filters' }).getByRole('button', { name });
const search = 'category:Groceries amount:>50 date:this-month';

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
}

test('a search is saved with the keyboard, applied again after a reload, and exported', async ({
  page,
  freshApp,
}) => {
  addGroceries(freshApp.databasePath);
  await page.goto(`${freshApp.url}/transactions`);
  // The message of a mistake is below the box, and moves nothing that is beside it.
  await box(page).fill('category:groceris');
  await expect(page.getByText('This search has not run')).toBeVisible();
  const saved = page.getByRole('button', { name: 'Saved', exact: true });
  const exported = page.getByRole('link', { name: 'Export' });
  const topOf = async (part: Locator) => Math.round((await part.boundingBox())?.y ?? -1);
  const isWide = page.viewportSize()?.width === 1280;
  if (isWide) expect(Math.abs((await topOf(saved)) - (await topOf(box(page))))).toBeLessThan(3);
  const borderOf = (part: Locator) => part.evaluate((node) => getComputedStyle(node).borderColor);
  expect(await borderOf(exported)).toBe(await borderOf(saved));
  await box(page).fill(search.toLowerCase());
  await expect(page.getByRole('button', { name: 'Remove Category: Groceries' })).toBeVisible();
  await expect(totals(page)).toContainText(/^\d+ transaction/);
  const found = await totals(page).innerText();

  await page.getByRole('button', { name: 'Saved', exact: true }).press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.type('save this');
  await expect(page.getByRole('menuitem', { name: 'Save this filter…' })).toBeFocused();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Save this filter' });
  await expect(dialog.getByLabel('Name')).toBeFocused();
  await expect(dialog).toContainText(search);
  await page.keyboard.type('Big shops');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await expect(dialog.getByRole('checkbox')).toBeChecked();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(pin(page, 'Big shops')).toHaveAttribute('aria-current', 'true');
  // The pins and chips above the list do not push its totals out of the window.
  if (isWide) await expect(totals(page)).toBeInViewport({ ratio: 1 });
  await expectNoSidewaysScroll(page);

  await page.goto(`${freshApp.url}/transactions`);
  await expect(totals(page)).not.toHaveText(found, { useInnerText: true });
  await pin(page, 'Big shops').press('Enter');
  await expect(box(page)).toHaveValue(search);
  await expect(totals(page)).toHaveText(found, { useInnerText: true });

  const waiting = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Export' }).press('Enter');
  const download = await waiting;
  expect(download.suggestedFilename()).toBe(`transactions-${today()}.csv`);
  const text = readFileSync(await download.path(), 'utf8');
  expect(text.startsWith('\uFEFFDate,Payee,')).toBe(true);
  const { data } = Papa.parse<Record<string, string>>(text.slice(1).trimEnd(), { header: true });
  const db = openDatabase(freshApp.databasePath);
  const expected = db.$client
    .prepare(
      `select t.id, printf('%.2f', t.amount / 100.0) as amount from transactions t
       join categories c on c.id = t.category_id
       left join transactions w on w.id = t.parent_id
       where c.name = 'Groceries' and abs(t.amount) > 5000 and t.date >= ? and t.date <= ?
         and t.deleted_at is null and w.deleted_at is null
       order by t.id`,
    )
    .all(`${today().slice(0, 7)}-01`, today());
  closeDatabase(db);
  expect(expected.length).toBeGreaterThan(0);
  const rows = data.map((row) => ({ id: row.ID as string, amount: row.Amount }));
  expect(rows.sort((a, b) => (a.id < b.id ? -1 : 1))).toEqual(expected);
});

test('saved filters are unpinned, replaced and deleted, also one that cannot be read', async ({
  page,
  freshApp,
}) => {
  const db = openDatabase(freshApp.databasePath);
  db.insert(savedFilters)
    .values([
      { name: 'Not reviewed', pinned: true, filter: { reviewed: false } },
      { name: 'From elsewhere', filter: { colour: 'red' } },
    ])
    .run();
  closeDatabase(db);
  await page.goto(`${freshApp.url}/transactions?flagged=yes`);
  await pin(page, 'Not reviewed').waitFor();
  await page.getByRole('button', { name: 'Saved', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Manage saved filters…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Saved filters' });
  await expect(dialog.getByText(/can no longer be read/)).toBeVisible();
  const act = async (name: string, action: string) => {
    await dialog.getByRole('button', { name: `Actions for ${name}` }).click();
    await page.getByRole('menuitem', { name: action }).click();
  };
  await act('From elsewhere', 'Replace with the current filter');
  await expect(dialog.getByText('is:flagged')).toBeVisible();
  // The box itself, not its label.
  await act('From elsewhere', 'Rename…');
  const rename = page.getByRole('dialog', { name: 'Rename the filter' });
  await rename.getByRole('checkbox').click();
  await expect(rename.getByRole('checkbox')).toBeChecked();
  await rename.getByRole('button', { name: 'Save' }).click();
  await expect(rename).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Actions for From elsewhere' })).toBeFocused();
  await act('Not reviewed', 'Unpin');
  await expect(dialog.getByLabel('Pinned')).toHaveCount(1);
  await act('Not reviewed', 'Delete…');
  await page.getByRole('button', { name: 'Delete filter' }).click();
  // The focus comes back while the question is still closing, and Escape would go to that.
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(dialog.getByText('Not reviewed')).toHaveCount(0);
  // The row is gone, so the focus goes to the first that is left.
  await expect(dialog.getByRole('button', { name: 'Actions for From elsewhere' })).toBeFocused();
  await expectNoSidewaysScroll(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(pin(page, 'From elsewhere')).toHaveAttribute('aria-current', 'true');
  await expect(pin(page, 'Not reviewed')).toHaveCount(0);
});

test('selected rows are exported, and all that match but one', async ({ page, freshApp }) => {
  await page.goto(`${freshApp.url}/transactions`);
  const first = page.getByRole('checkbox', { name: /^Select (?!all)/ }).first();
  await first.click();
  /** The transactions in the file, where a split has a row for each part. */
  const save = async () => {
    await page.getByRole('button', { name: 'More' }).press('Enter');
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.type('export');
    await expect(page.getByRole('menuitem', { name: 'Export as CSV' })).toBeFocused();
    const waiting = page.waitForEvent('download');
    await page.keyboard.press('Enter');
    const download = await waiting;
    expect(download.suggestedFilename()).toBe(`transactions-${today()}.csv`);
    const text = readFileSync(await download.path(), 'utf8');
    expect(text.startsWith('\uFEFFDate,Payee,')).toBe(true);
    await expect(page.getByText(/^Exported to transactions-/).first()).toBeVisible();
    // Opened again while it still fades out, it would miss a key pressed at once. Nobody is that quick.
    await expect(page.getByRole('menu')).toHaveCount(0);
    const { data } = Papa.parse<Record<string, string>>(text.slice(1).trimEnd(), { header: true });
    return [...new Set(data.map((row) => row['Split ID'] || row.ID))];
  };
  const picked = await save();
  expect(picked).toHaveLength(1);
  // The message about it stays clear of the menu it came from.
  await page.getByRole('button', { name: 'More' }).click();
  const menu = page.getByRole('menu');
  await expect(async () => {
    const [message, list] = [
      await page.locator('[data-sonner-toast]').first().boundingBox(),
      await menu.boundingBox(),
    ];
    if (!message || !list) throw new Error('The message or the menu is not on screen');
    expect(message.y).toBeGreaterThanOrEqual(0);
    // Under the menu there can be room as well.
    const isAbove = message.y + message.height <= list.y;
    expect(isAbove || message.y >= list.y + list.height).toBe(true);
  }).toPass({ timeout: 15_000 });
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  await page.getByRole('checkbox', { name: 'Select all loaded rows' }).click();
  await page.getByRole('button', { name: /^Select all [\d,]+ matching rows$/ }).click();
  await first.click();
  const others = await save();
  const [count = ''] = (await totals(page).innerText()).match(/^[\d,]+/) ?? [];
  expect(others).toHaveLength(Number(count.replace(',', '')) - 1);
  expect(others).not.toContain(picked[0]);
  await expectNoSidewaysScroll(page);
});
