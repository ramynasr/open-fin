import type { Locator, Page } from '@playwright/test';
import { closeDatabase, type Database, openDatabase } from '../src/db/client';
import { expect } from './test';

/** Runs `work`, which only reads, on the database of a running app. */
export function withDatabase<T>(path: string, work: (db: Database) => T): T {
  const db = openDatabase(path);
  try {
    return work(db);
  } finally {
    closeDatabase(db);
  }
}

/**
 * The same for `work` that writes. It has the database to itself from the start: a transaction that
 * reads first and writes later fails at once, without a wait, when the server wrote in between. Do
 * not use it to read, as the server could then fail in the same way.
 */
export const changeDatabase = <T>(path: string, work: (db: Database) => T): T =>
  withDatabase(path, (db) => db.$client.transaction(() => work(db)).immediate());

export const register = (page: Page) => page.getByRole('treegrid', { name: 'Transactions' });
export const row = (page: Page, text: string) =>
  register(page).locator('tr[data-row]').filter({ hasText: text });
export const editor = (page: Page) => page.getByRole('dialog', { name: 'Edit transaction' });

/** Presses Tab until this has the focus, as someone without a mouse has to. */
export async function tabTo(page: Page, target: Locator, key: 'Tab' | 'Shift+Tab' = 'Tab') {
  for (let presses = 0; presses < 60; presses += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  await expect(target).toBeFocused();
}

/** With the focus on a picker: opens it, searches and takes the first match. */
export async function pick(page: Page, label: string, query: string) {
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: `Search: ${label}`, exact: true })).toBeFocused();
  await page.keyboard.type(query);
  await expect(page.getByRole('option').first()).toHaveAttribute('data-highlighted');
  await page.keyboard.press('Enter');
}

/** Neither the page, nor `area`, nor anything inside it that scrolls does so sideways. */
export const expectNoSidewaysScroll = async (page: Page, area?: Locator) => {
  const overflow = (element: Element) => element.scrollWidth - element.clientWidth;
  expect(await page.locator('html').evaluate(overflow)).toBeLessThanOrEqual(0);
  if (!area) return;
  const widths = await area.evaluate((element) =>
    [element, ...element.querySelectorAll('*')]
      .filter((inner) => inner === element || /auto|scroll/.test(getComputedStyle(inner).overflowX))
      .map((inner) => inner.scrollWidth - inner.clientWidth),
  );
  expect(Math.max(...widths)).toBeLessThanOrEqual(0);
};
