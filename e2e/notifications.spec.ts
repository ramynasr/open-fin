import type { Page } from '@playwright/test';
import { notifications } from '../src/db/schema';
import { addDays, today } from '../src/shared/dates';
import { newId } from '../src/shared/ids';
import { editor, expectNoSidewaysScroll, pick, tabTo, withDatabase } from './register';
import { expect, test } from './test';

/** The sidebar and the top bar each have one, and only one of them is shown. */
const bell = (page: Page) => page.locator('a[href="/notifications"]').filter({ visible: true });
const count = async (page: Page) =>
  Number(/\d+/.exec((await bell(page).getAttribute('aria-label')) ?? '')?.[0] ?? 0);
const expectCount = (page: Page, unread: number) =>
  expect(bell(page)).toHaveAccessibleName(
    unread === 0 ? 'Notifications' : `Notifications, ${unread} unread`,
  );
const heading = (page: Page, name: string) =>
  expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
const notices = (page: Page) =>
  page.getByRole('list', { name: 'Notifications' }).getByRole('listitem');

/** Opens the settings page the way a person does, without loading the app again. */
async function openSettings(page: Page) {
  await bell(page).click();
  await page.getByRole('link', { name: 'Notification settings' }).click();
  await expect(page.getByRole('heading', { name: 'What you hear about' })).toBeVisible();
}

async function goTo(page: Page, name: string) {
  if (test.info().project.name === 'phone') {
    await page.getByRole('button', { name: 'Open menu' }).click();
  }
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name, exact: true })
    .click();
  await heading(page, name);
}

async function addExpense(page: Page, payee: string, amount: string) {
  await goTo(page, 'Transactions');
  await page.getByRole('button', { name: 'Add transaction' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a transaction' });
  await dialog.getByLabel('Payee').fill(payee);
  await dialog.getByLabel('Amount', { exact: true }).fill(amount);
  await dialog.getByRole('combobox', { name: /^Account: / }).focus();
  await pick(page, 'Account', 'chequing');
  await dialog.getByRole('button', { name: 'Add transaction' }).click();
  await expect(dialog).toHaveCount(0);
}

test('a lower amount leads to a notice, reading it clears it, and a pause stops the next', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/notifications`);
  await expect(notices(page).first()).toBeVisible();
  const before = await count(page);
  expect(before).toBeGreaterThan(0);

  // By default, only what is 500.00 or more is told.
  await addExpense(page, 'Tin Roof Ceramics', '80.10');
  await expectCount(page, before);

  await openSettings(page);
  await page.getByRole('button', { name: 'Change Large expense' }).click();
  const dialog = page.getByRole('dialog', { name: 'Large expense' });
  await dialog.getByLabel('From this amount, CAD').fill('50');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('$50.00 or US$500.00')).toBeVisible();
  // What was there already is not told, whatever the amount is now.
  await expectCount(page, before);

  await addExpense(page, 'Paper Lantern Tools', '75.25');
  await expectCount(page, before + 1);
  await bell(page).click();
  const newest = notices(page).first();
  await expect(newest).toContainText('Large expense: Paper Lantern Tools');
  await expect(newest).toContainText('$75.25');
  await expect(newest.getByText('New', { exact: true })).toBeVisible();
  await newest.getByRole('button', { name: /^Mark as read/ }).click();
  await expectCount(page, before);
  await expect(newest.getByText('New', { exact: true })).toHaveCount(0);

  await openSettings(page);
  const pause = page.getByRole('switch', { name: 'Pause all notifications' });
  await pause.click();
  await expect(pause).toBeChecked();
  await addExpense(page, 'Slate Hill Glass', '90.00');
  await expectCount(page, before);

  // Nor is it told once the pause is over.
  await openSettings(page);
  await pause.click();
  await expect(pause).not.toBeChecked();
  await addExpense(page, 'Copper Kettle Works', '91.00');
  await expectCount(page, before + 1);
  await bell(page).click();
  await expect(notices(page).first()).toContainText('Copper Kettle Works');
  await expect(notices(page).nth(1)).toContainText('Paper Lantern Tools');
  await expect(page.getByText('Slate Hill Glass')).toHaveCount(0);

  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expectCount(page, 0);
  await page.reload();
  await expectCount(page, 0);
});

test('a notice opens its transaction, and says so once that is deleted', async ({
  page,
  freshApp,
  consoleErrors,
}) => {
  await page.goto(`${freshApp.url}/notifications`);
  await expect(notices(page).first()).toBeVisible();
  await addExpense(page, 'Juniper Boat Yard', '1250.00');
  await bell(page).click();
  const cause = page.getByRole('link', { name: 'Large expense: Juniper Boat Yard' });
  await cause.click();
  await expect(editor(page).getByLabel('Payee')).toHaveValue('Juniper Boat Yard');
  await expect(page).toHaveURL(`${freshApp.url}/transactions`);
  await editor(page).getByRole('button', { name: 'Delete' }).click();
  await expect(editor(page)).toHaveCount(0);

  await page.goBack();
  await cause.click();
  await expect(page.getByRole('alert')).toContainText('It was deleted.');
  // The browser logs the answer that it is gone, and nothing else.
  expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('a status of 404')]);
  await expect(editor(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page).toHaveURL(`${freshApp.url}/transactions`);
});

test('the list works with the keyboard, and long words stay on the page', async ({
  page,
  freshApp,
}) => {
  const long = `Low balance: ${'Rainyday'.repeat(14)}`;
  withDatabase(freshApp.databasePath, (db) => {
    const createdAt = `${addDays(today(), 1)}T00:00:00.000Z`;
    const words = [{ amount: 12_50, currency: 'CAD' }, ` ${'on'.repeat(80)}`];
    db.insert(notifications)
      .values({
        ...{ kind: 'low_balance', title: long, body: JSON.stringify(words), createdAt },
        ...{ id: newId(), dedupeKey: 'long', link: '/plan', readAt: null },
      })
      .run();
  });
  await page.goto(`${freshApp.url}/notifications`);
  const first = page.getByRole('link', { name: `New: ${long}` });
  await expect(first).toBeVisible();
  await expectNoSidewaysScroll(page);
  const before = await count(page);

  await tabTo(page, first);
  await expect(first).toHaveAccessibleDescription(/Press R to mark a notice as read or unread/);
  await page.keyboard.press('r');
  await expectCount(page, before - 1);
  const read = page.getByRole('link', { name: long, exact: true });
  await expect(read).toBeFocused();
  await page.keyboard.press('r');
  await expectCount(page, before);
  await page.keyboard.press('Tab');
  await expect(notices(page).nth(1).getByRole('link')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(first).toBeFocused();
  await page.keyboard.press('Enter');
  await heading(page, 'Plan');
  await expectCount(page, before - 1);
});

test('the settings keep the focus and the place on the page', async ({ page, freshApp }) => {
  await page.goto(`${freshApp.url}/settings/notifications`);
  const opener = page.getByRole('button', { name: 'Change Low balance' });
  await tabTo(page, opener);
  const place = await page.evaluate(() => window.scrollY);
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Low balance' });
  await expectNoSidewaysScroll(page, dialog);
  await dialog.getByLabel('Below this amount, CAD').fill('1');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Discard changes' }).press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - place)).toBeLessThan(2);

  const toggle = page.getByRole('switch', { name: 'Low balance' });
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeFocused();
  await expectNoSidewaysScroll(page);
  await page.reload();
  await expect(toggle).not.toBeChecked();
});
