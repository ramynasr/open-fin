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
  // It holds at once, also for what was added in the last days.
  await expect.poll(() => count(page)).toBeGreaterThan(before);
  const told = await count(page);
  await bell(page).click();
  await expect(
    page.getByRole('link', { name: 'New: Large expense: Tin Roof Ceramics' }),
  ).toBeVisible();

  await addExpense(page, 'Paper Lantern Tools', '75.25');
  await expectCount(page, told + 1);
  await bell(page).click();
  const newest = notices(page).first();
  await expect(newest).toContainText('Large expense: Paper Lantern Tools');
  await expect(newest).toContainText('$75.25');
  await expect(newest.getByText('New', { exact: true })).toBeVisible();
  await newest.getByRole('button', { name: /^Mark as read/ }).click();
  await expectCount(page, told);
  await expect(newest.getByText('New', { exact: true })).toHaveCount(0);

  await openSettings(page);
  const pause = page.getByRole('switch', { name: 'Pause all notifications' });
  await pause.click();
  await expect(pause).toBeChecked();
  await addExpense(page, 'Slate Hill Glass', '90.00');
  await expectCount(page, told);

  // Nor is it told once the pause is over.
  await openSettings(page);
  await pause.click();
  await expect(pause).not.toBeChecked();
  await addExpense(page, 'Copper Kettle Works', '91.00');
  await expectCount(page, told + 1);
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

test('each notice of the demo data leads to a page that shows its cause', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/notifications`);
  await expect(notices(page).first()).toBeVisible();
  const titles = await notices(page).getByRole('link').allTextContents();
  // One of each sort: "New: Low balance: Everyday" and "Low balance: Savings" are the same.
  const sorts = Map.groupBy(titles, (title) => title.replace(/^New: /, '').split(':')[0]);
  expect(sorts.size).toBeGreaterThan(4);
  for (const [title] of sorts.values()) {
    const link = page.getByRole('link', { name: title?.replace(/^New: /, '') }).first();
    const isEntry = (await link.getAttribute('href'))?.includes('open=');
    await link.click();
    await expect(page).not.toHaveURL(/\/notifications$/);
    if (isEntry) await expect(editor(page)).toBeVisible();
    else await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText(/no longer there|may have been deleted/)).toHaveCount(0);
    await page.goto(`${freshApp.url}/notifications`);
  }
});

test('two tabs that change different currencies keep both', async ({
  page,
  context,
  freshApp,
  consoleErrors,
}) => {
  const other = await context.newPage();
  for (const tab of [page, other]) {
    await tab.goto(`${freshApp.url}/settings/notifications`);
    await tab.getByRole('button', { name: 'Change Large expense' }).click();
  }
  const form = (tab: Page) => tab.getByRole('dialog', { name: 'Large expense' });
  await form(other).getByLabel('From this amount, USD').fill('60');
  await form(other).getByRole('button', { name: 'Save' }).click();
  await expect(form(other)).toHaveCount(0);
  await form(page).getByLabel('From this amount, CAD').fill('700');
  await form(page).getByRole('button', { name: 'Save' }).click();
  await expect(form(page).getByRole('alert')).toContainText('then save once more.');
  await expect(form(page).getByLabel('From this amount, USD')).toHaveValue('60.00');
  // The browser logs the refusal, and nothing else.
  expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('a status of 409')]);
  await expectNoSidewaysScroll(page, form(page));
  await form(page).getByRole('button', { name: 'Save' }).click();
  await expect(form(page)).toHaveCount(0);
  await expect(page.getByText('$700.00 or US$60.00')).toBeVisible();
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
  const opener = page.getByRole('button', { name: 'Change Low balance', exact: true });
  await tabTo(page, opener);
  const place = await page.evaluate(() => window.scrollY);
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Low balance', exact: true });
  await expectNoSidewaysScroll(page, dialog);
  await dialog.getByLabel('Below this amount, CAD').fill('1');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Discard changes' }).press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - place)).toBeLessThan(2);

  const toggle = page.getByRole('switch', { name: 'Low balance', exact: true });
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeFocused();
  await expectNoSidewaysScroll(page);
  await page.reload();
  await expect(toggle).not.toBeChecked();
});

test('an amount that is refused says why, beside its field', async ({ page }) => {
  await page.goto('/settings/notifications');
  await expect(page).toHaveTitle('Notification settings – Open Fin');
  await expect(page.getByRole('definition').filter({ hasText: /^1 day$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Change Large expense', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Large expense', exact: true });
  const amount = dialog.getByLabel('From this amount, CAD');
  await amount.fill('-5');
  await amount.press('Enter');
  const reason = 'Enter an amount in CAD without a sign, such as 12.50';
  await expect(dialog.getByRole('alert')).toHaveText(reason);
  await expect(amount).toHaveAccessibleDescription(reason);
  await amount.fill('5');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
});

test('Back from the settings has the focus on what led there', async ({ page }) => {
  await page.goto('/notifications');
  const opener = page.getByRole('link', { name: 'Notification settings' });
  await tabTo(page, opener);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'What you hear about' })).toBeVisible();
  await page.goBack();
  await expect(opener).toBeFocused();
});
