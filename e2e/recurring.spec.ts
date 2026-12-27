import type { Page } from '@playwright/test';
import { addDays, today } from '../src/shared/dates';
import type { OccurrenceList, RecurringList } from '../src/shared/recurring';
import { formatDate } from '../src/web/lib/date-text';
import { expect, test } from './test';

const rows = (page: Page) => page.locator('tr[data-row]');
const row = (page: Page, text: string) => rows(page).filter({ hasText: text });
const overflowOf = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Opens a picker, searches and takes the first match, all with the keyboard. */
async function choose(page: Page, label: string, query: string) {
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: new RegExp(`^${label}: `) }).press('Enter');
  await expect(page.getByRole('combobox', { name: `Search: ${label}`, exact: true })).toBeFocused();
  await page.keyboard.type(query);
  await expect(page.getByRole('option').first()).toHaveAttribute('data-highlighted');
  await page.keyboard.press('Enter');
}
async function act(page: Page, name: RegExp, action: string) {
  await page.getByRole('button', { name }).first().click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}
async function occurrencesOf(page: Page, url: string, name: string) {
  const { series } = (await (
    await page.request.get(`${url}/api/recurring`)
  ).json()) as RecurringList;
  const id = series.find((each) => each.name === name)?.id;
  const answer = await page.request.get(`${url}/api/recurring/occurrences?seriesId=${id}`);
  return ((await answer.json()) as OccurrenceList).occurrences;
}

test('rent shows what comes up, is marked as paid, and is then in the register', async ({
  page,
  freshApp,
}) => {
  const { url } = freshApp;
  const next = (await occurrencesOf(page, url, 'Rent')).find(({ status }) => status === 'open');
  expect(next).toBeDefined();
  const due = formatDate(next?.dueDate ?? '');

  await page.goto(`${url}/recurring?days=60`);
  await expect(row(page, 'Rent').filter({ hasText: due })).toContainText('-$');
  expect(await overflowOf(page)).toBe(0);

  await page.getByRole('button', { name: `Mark Rent as paid, ${due}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Mark Rent as paid' });
  await dialog.getByLabel('Amount').fill('2301.23');
  await dialog.getByRole('button', { name: 'Mark as paid' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(page, '-$2,301.23')).toContainText(`paid ${formatDate(today())}`);
  // The button that was pressed is gone, so the table has the keyboard, on the same row.
  await expect(page.getByRole('grid')).toBeFocused();
  await expect(row(page, '-$2,301.23')).toHaveAttribute('data-active');

  // The menu of the row leads to the transaction, and the register has it too.
  await act(page, new RegExp(`^Actions for Rent, ${due}`), 'Open the transaction…');
  const editor = page.getByRole('dialog', { name: 'Edit transaction' });
  await expect(editor.getByLabel('Payee')).toHaveValue('Brick Parsnip Rentals');
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await page.goto(`${url}/transactions?q=brick+parsnip`);
  await expect(row(page, '-$2,301.23')).toContainText('Brick Parsnip Rentals');
});

test('marking as paid is undone, and the transaction is gone again', async ({ page, freshApp }) => {
  const { url } = freshApp;
  await page.goto(`${url}/recurring`);
  const late = row(page, 'late');
  await expect(late).toHaveCount(1);
  await late.getByRole('button', { name: /^Mark / }).click();
  await page.getByRole('dialog').getByLabel('Amount').fill('91.17');
  await page.getByRole('dialog').getByRole('button', { name: 'Mark as paid' }).click();
  await expect(row(page, '-$91.17')).toHaveCount(1);
  await expect(late).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(late).toHaveCount(1);
  await page.goto(`${url}/transactions?q=careful+loon`);
  await expect(page.getByText('Nothing matches')).toBeVisible();
});

test('a new bill links the transaction that is added for it, and lets go of it again', async ({
  page,
  freshApp,
}) => {
  const { url } = freshApp;
  await page.goto(`${url}/recurring`);
  await page.getByRole('button', { name: 'Add recurring' }).click();
  const form = page.getByRole('dialog', { name: 'Add something that repeats' });
  await form.getByLabel('Payee').fill('Mossy Kettle Repairs');
  await form.getByLabel('Amount', { exact: true }).fill('45.50');
  await choose(page, 'Account', 'everyday');
  // The words and the dates follow what is typed.
  await form.getByLabel('First date').fill('2031-01-31');
  await expect(form.getByRole('status')).toHaveText(
    'Every month on the 31st, or the last day of a shorter monthNext: Jan 31, 2031 · Feb 28, 2031 · Mar 31, 2031',
  );
  const due = addDays(today(), 3);
  await form.getByLabel('First date').fill(due);
  await expect(form.getByRole('status')).toContainText(`Next: ${formatDate(due)}`);
  expect(await overflowOf(page)).toBe(0);
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(row(page, 'Mossy Kettle Repairs')).toContainText('in 3 days');

  await page.goto(`${url}/transactions`);
  await page.getByRole('button', { name: 'Add transaction' }).click();
  const editor = page.getByRole('dialog', { name: 'Add a transaction' });
  await editor.getByLabel('Payee').fill('Mossy Kettle Repairs');
  await editor.getByLabel('Amount', { exact: true }).fill('47.25');
  await choose(page, 'Account', 'everyday');
  await editor.getByRole('button', { name: 'Add transaction' }).click();
  await expect(editor).toHaveCount(0);

  // It has linked itself, and shows what was really paid.
  await page.goto(`${url}/recurring`);
  await expect(row(page, 'Mossy Kettle Repairs')).toContainText(`paid ${formatDate(today())}`);
  await expect(row(page, 'Mossy Kettle Repairs')).toContainText('-$47.25');
  await act(page, /^Actions for Mossy Kettle Repairs/, 'Unlink the transaction');
  await expect(row(page, 'Mossy Kettle Repairs')).toContainText('in 3 days');

  // By hand it can be linked to something else.
  await page.reload();
  await act(page, /^Actions for Tin Parsnip Internet/, 'Link a transaction…');
  const link = page.getByRole('dialog', { name: 'Link a transaction to Tin Parsnip Internet' });
  await link.getByLabel('Search').fill('mossy kettle');
  await expect(link.getByRole('radio')).toHaveCount(1);
  const payment = link.getByRole('radio', { name: /^Mossy Kettle Repairs/ });
  // Two of one payee on one day differ in the account and the amount only.
  await expect(payment).toHaveAccessibleName(/^Mossy Kettle Repairs, .+ Everyday.* -\$47\.25$/);
  await payment.check();
  // Another search takes the choice back at once.
  const submit = link.getByRole('button', { name: 'Link', exact: true });
  await expect(submit).toBeEnabled();
  await link.getByLabel('Search').fill('mossy kettle rep');
  await expect(submit).toBeDisabled();
  await expect(payment).not.toBeChecked();
  await payment.check();
  await submit.click();
  await expect(link).toHaveCount(0);
  await expect(row(page, '-$47.25')).toContainText('Tin Parsnip Internet');

  // The register shows that link, takes it away and makes another one. How many pending rows are above
  // this one changes from day to day, and it is only drawn near the screen, so it is searched for.
  await page.goto(`${url}/transactions?q=mossy+kettle`);
  await act(page, /^Actions for Mossy Kettle Repairs/, 'Linked to a recurring series…');
  const linked = page.getByRole('dialog', { name: 'Linked to Tin Parsnip Internet' });
  await linked.getByRole('button', { name: 'Remove the link' }).click();
  await expect(linked).toHaveCount(0);
  await act(page, /^Actions for Mossy Kettle Repairs/, 'Link to a recurring series…');
  const series = page.getByRole('dialog', { name: 'Link to a recurring series' });
  await expect(series.getByRole('radio').first()).toHaveAccessibleName(
    // Two of one name that are due on one day differ in the amount only.
    /^Mossy Kettle Repairs, due .+ -\$\d+\.\d\d$/,
  );
  await series.getByRole('radio').first().check();
  await series.getByRole('button', { name: 'Link', exact: true }).click();
  await expect(series).toHaveCount(0);
  expect(await overflowOf(page)).toBe(0);
  await page.goto(`${url}/recurring`);
  await expect(row(page, '-$47.25')).toContainText('Mossy Kettle Repairs');
});

test('a series is changed for one date, dismissed for another, and ended', async ({
  page,
  freshApp,
}) => {
  const { url } = freshApp;
  const [first, second] = (await occurrencesOf(page, url, 'Iron Radish Gym')).filter(
    ({ status }) => status === 'open',
  );
  const [one, two] = [formatDate(first?.dueDate ?? ''), formatDate(second?.dueDate ?? '')];
  await page.goto(`${url}/recurring?view=series`);
  await page.getByRole('link', { name: 'Iron Radish Gym' }).click();
  await expect(page.getByRole('heading', { name: 'Iron Radish Gym' })).toBeVisible();
  expect(await overflowOf(page)).toBe(0);

  await act(page, new RegExp(`^Actions for Iron Radish Gym, ${one}`), 'Change this date only…');
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Amount').fill('75');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(row(page, one)).toContainText('-$75.00');
  await expect(row(page, one)).toContainText('Changed');
  await expect(row(page, two)).toContainText('-$59.00');

  await act(page, new RegExp(`^Actions for Iron Radish Gym, ${two}`), 'Dismiss');
  await expect(row(page, two)).toContainText('dismissed');
  // The message about it would cover the row for a while.
  await page.reload();
  await act(page, new RegExp(`^Actions for Iron Radish Gym, ${two}`), 'Restore');
  await expect(row(page, two)).not.toContainText('dismissed');

  await act(page, /^Actions for Iron Radish Gym$/, 'End series…');
  await page.getByRole('button', { name: 'End series' }).click();
  await expect(row(page, two)).toHaveCount(0);
  await expect(row(page, 'paid').first()).toBeVisible();
  await page.goto(`${url}/recurring?view=series`);
  await expect(row(page, 'Iron Radish Gym')).toContainText('Ended');
  expect(await overflowOf(page)).toBe(0);
});

test('a dialog that a menu opens has the keyboard, and gives it back', async ({ page, app }) => {
  const url = `${app.url}/recurring?view=series`;
  await page.goto(url);
  const grid = page.getByRole('grid', { name: 'Series' });
  const dialog = page.getByRole('dialog');
  // Not by its role, which it has no longer once a dialog covers it. It gives the focus back as it goes.
  const menuIsGone = () => expect(page.locator('[role=menu]')).toHaveCount(0);
  await grid.focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('m');
  await expect(page.getByRole('menuitem', { name: 'Edit…' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await menuIsGone();
  // In the table behind it, Enter would open the page of the series.
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  expect(page.url()).toBe(url);
  // The menu was opened from the table, so the keys of the table go on in the same row.
  await expect(grid).toBeFocused();
  await page.keyboard.press('m');
  await expect(page.getByRole('menuitem', { name: 'Edit…' })).toBeFocused();
  await page.keyboard.press('Escape');
  await menuIsGone();
  await expect(grid).toBeFocused();

  const button = page.getByRole('button', { name: 'Actions for Rent' });
  await button.click();
  await page.getByRole('menuitem', { name: 'Edit…' }).click();
  await expect(dialog).toBeVisible();
  await menuIsGone();
  await expect(dialog.locator(':focus')).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(button).toBeFocused();
});

test('a menu keeps the keyboard when the one before it has faded out', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/recurring?view=series`);
  await page.getByRole('link', { name: 'Iron Radish Gym' }).click();
  const menus = page.locator('[role=menu]');
  await page.addStyleTag({ content: '[role=menu][data-closed]{animation-duration:1s!important}' });
  await act(page, /^Actions for Iron Radish Gym, /, 'Dismiss');
  await page.getByRole('button', { name: /^Actions for Iron Radish Gym$/ }).click();
  await expect(menus).toHaveCount(2);
  await expect(menus).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Edit…' })).toBeFocused();
});

test('a schedule is typed one key at a time, and that is what is saved', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/recurring`);
  await page.getByRole('button', { name: 'Add recurring' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Payee').pressSequentially('Mossy Kettle Repairs');
  await form.getByLabel('Amount', { exact: true }).pressSequentially('45.50');
  await choose(page, 'Account', 'everyday');
  const days = form.getByLabel('Days of the month');
  await days.press('ControlOrMeta+a');
  await days.pressSequentially('1, 15');
  await expect(days).toHaveValue('1, 15');
  const first = form.getByLabel('First date');
  await first.press('ControlOrMeta+a');
  await first.pressSequentially('2031-01-20');
  await expect(form.getByRole('status')).toContainText(
    'Next: Feb 1, 2031 · Feb 15, 2031 · Mar 1, 2031',
  );
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(form).toHaveCount(0);
  const { series } = (await (
    await page.request.get(`${freshApp.url}/api/recurring`)
  ).json()) as RecurringList;
  expect(series.find(({ name }) => name === 'Mossy Kettle Repairs')).toMatchObject({
    schedule: { every: 'month', interval: 1, days: [1, 15] },
    startDate: '2031-01-20',
  });
});

for (const together of ['a second press', 'Escape']) {
  test(`saving together with ${together} sends one request and closes the dialog`, async ({
    page,
    freshApp,
  }) => {
    test.slow();
    const sent: string[] = [];
    page.on('request', (request) => {
      if (request.method() !== 'GET' && request.url().includes('/api/recurring')) {
        sent.push(request.method());
      }
    });
    // Long enough to see what is asked while it is on its way.
    await page.route('**/api/recurring**', async (route) => {
      if (route.request().method() !== 'GET') await page.waitForTimeout(200);
      await route.continue();
    });
    const dialog = page.locator('[role$=dialog]');
    /** Both at once, so faster than the page is drawn. */
    async function save(name: string) {
      sent.length = 0;
      await dialog
        .getByRole('button', { name, exact: true })
        .evaluate((button: HTMLElement, together) => {
          button.focus();
          button.click();
          if (together === 'Escape') {
            const leave = () =>
              button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            leave();
            setTimeout(leave);
          } else button.click();
        }, together);
      await expect.poll(() => sent.length).toBeGreaterThan(0);
      await page.waitForTimeout(50);
      expect(await page.getByText('Discard your changes?').count(), name).toBe(0);
      await expect(dialog).toHaveCount(0);
      expect(sent, name).toHaveLength(1);
    }
    await page.goto(`${freshApp.url}/recurring`);
    await page.getByRole('button', { name: 'Add recurring' }).click();
    await dialog.getByLabel('Payee').fill('Mossy Kettle Repairs');
    await dialog.getByLabel('Amount', { exact: true }).fill('45.50');
    await choose(page, 'Account', 'everyday');
    await save('Add');

    await page.getByRole('link', { name: 'Mossy Kettle Repairs' }).first().click();
    const ofSeries = /^Actions for Mossy Kettle Repairs$/;
    const ofDate = /^Actions for Mossy Kettle Repairs, /;
    await act(page, ofSeries, 'Edit…');
    await dialog.getByLabel('Amount', { exact: true }).fill('46');
    await save('Save');
    await act(page, ofDate, 'Change this date only…');
    await dialog.getByLabel('Amount').fill('47');
    await save('Save');
    await page
      .getByRole('button', { name: /^Mark Mossy Kettle Repairs as paid/ })
      .first()
      .click();
    await dialog.getByLabel('Amount').fill('48');
    await save('Mark as paid');
    await page.getByRole('button', { name: ofDate }).first().waitFor();
    await act(page, ofDate, 'Link a transaction…');
    await dialog.getByRole('radio').first().check();
    await save('Link');
    await act(page, ofSeries, 'End series…');
    await save('End series');
    await act(page, ofSeries, 'Delete…');
    await save('Delete series');
    await expect(page).toHaveURL(`${freshApp.url}/recurring`);
  });
}

test('a series with a long word in its notes fits, and its Edit button gets the keyboard back', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/recurring?view=series`);
  await page.getByRole('link', { name: 'Iron Radish Gym' }).click();
  const edit = page.getByRole('button', { name: 'Edit', exact: true });
  await edit.click();
  const dialog = page.getByRole('dialog');
  const notes = 'membership'.repeat(20);
  await dialog.getByLabel('Notes').fill(notes);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(edit).toBeFocused();
  await expect(page.getByText(notes)).toBeVisible();
  expect(await overflowOf(page)).toBe(0);
  await edit.press('Enter');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(edit).toBeFocused();
});

test('nothing is due on an account while it is closed', async ({ page, freshApp }) => {
  await page.goto(`${freshApp.url}/recurring?view=series`);
  await page.getByRole('link', { name: 'Rent' }).click();
  const account = page.getByRole('definition').filter({ hasText: 'Bills Chequing' });
  await expect(account).toBeVisible();
  await expect(row(page, 'Mark paid')).not.toHaveCount(0);

  // Within the app, so that what it has loaded already must be loaded again.
  const go = async (name: string) => {
    const menu = page.getByRole('button', { name: 'Open menu' });
    if (await menu.isVisible()) await menu.click();
    await page.getByRole('link', { name, exact: true }).click();
  };
  await go('Accounts');
  await act(page, /^Actions for Bills Chequing/, 'Close…');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Close account' }).click();
  await expect(page.getByText('Bills Chequing is closed')).toBeVisible();
  await go('Recurring');
  await expect(row(page, 'Quiet Trombone Design Studio')).not.toHaveCount(0);
  await expect(row(page, 'Rent').filter({ hasText: 'Mark' })).toHaveCount(0);
  await page.getByText('All series').click();
  await expect(row(page, 'Rent')).toContainText('Account closed');

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(row(page, 'Rent')).not.toContainText('Account closed');
  await expect(row(page, 'Rent')).not.toContainText('None open');
});

test('what seems to repeat is added as a series, and dismissed for good', async ({
  page,
  freshApp,
}) => {
  const { url } = freshApp;
  await page.goto(`${url}/recurring`);
  await page.getByRole('radio', { name: /^Found/ }).click();
  await expect(row(page, 'Toasty Badger Gas Co-op')).toContainText('Every month on the');
  const count = await rows(page).count();
  expect(await overflowOf(page)).toBe(0);

  // The form starts from what was found, and links the payments of the last year.
  await page.getByRole('button', { name: 'Add Humming Walnut Music as a series' }).click();
  const form = page.getByRole('dialog', { name: 'Add something that repeats' });
  await expect(form.getByLabel('Payee')).toHaveValue('Humming Walnut Music');
  await expect(form.getByLabel('Amount', { exact: true })).toHaveValue('11.99');
  await expect(form.getByRole('status')).toContainText('Every month on the 11th');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(rows(page)).toHaveCount(count - 1);
  await expect(row(page, 'Humming Walnut Music')).toHaveCount(0);

  await page.getByRole('button', { name: 'Dismiss Paper Lantern Food Shelf' }).click();
  await expect(rows(page)).toHaveCount(count - 2);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(rows(page)).toHaveCount(count - 1);
  await page.getByRole('button', { name: 'Dismiss Paper Lantern Food Shelf' }).click();
  await expect(rows(page)).toHaveCount(count - 2);
  await page.reload();
  await expect(rows(page)).toHaveCount(count - 2);
  await expect(row(page, 'Paper Lantern Food Shelf')).toHaveCount(0);

  const paid = (await occurrencesOf(page, url, 'Humming Walnut Music')).filter(
    ({ status }) => status === 'paid',
  );
  expect(paid.length).toBeGreaterThan(10);
  await page.getByRole('radio', { name: 'All series' }).click();
  await expect(row(page, 'Humming Walnut Music')).toContainText('Every month on the 11th');
});

test('a transfer that is marked as paid arrives too, and undoing takes both away', async ({
  page,
  freshApp,
}) => {
  const { url } = freshApp;
  await page.goto(`${url}/recurring?days=60`);
  await page
    .getByRole('button', { name: /^Mark Car loan payment as paid, / })
    .first()
    .click();
  const dialog = page.getByRole('dialog', { name: 'Mark Car loan payment as paid' });
  await dialog.getByLabel('Amount').fill('468.13');
  await dialog.getByRole('button', { name: 'Mark as paid' }).click();
  await expect(row(page, '-$468.13')).toHaveCount(1);

  const register = await page.context().newPage();
  // Pending rows, more on some days than on others, would push these two out of what is drawn.
  await register.goto(`${url}/transactions?amount=46813..46813`);
  await expect(row(register, '468.13')).toHaveCount(2);
  await expect(row(register, '-$468.13')).toContainText('Bills Chequing');
  await expect(row(register, '-$468.13')).toContainText('Car Loan');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(row(page, '-$468.13')).toHaveCount(0);
  await register.reload();
  await expect(register.getByText('Nothing matches')).toBeVisible();
  await expect(rows(register)).toHaveCount(0);
});

test('the link dialog of the register has the keyboard, and gives it back', async ({
  page,
  app,
}) => {
  await page.goto(`${app.url}/transactions`);
  const grid = page.getByRole('treegrid', { name: 'Transactions' });
  const dialog = page.getByRole('dialog', { name: 'Link to a recurring series' });
  await grid.focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('m');
  // The key does nothing until the menu has the focus.
  await expect(page.locator('[role=menuitem]:focus')).toHaveCount(1);
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitem', { name: 'Link to a recurring series…' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await expect(page.locator('[role=menu]')).toHaveCount(0);
  await expect(dialog.locator(':focus')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(grid).toBeFocused();
});

test('the rows of an earlier search cannot be chosen until the new ones are here', async ({
  page,
  app,
}) => {
  await page.goto(`${app.url}/recurring`);
  await page
    .getByRole('button', { name: /^Actions for Rent/ })
    .first()
    .click();
  await page.getByRole('menuitem', { name: 'Link a transaction…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Link a transaction to Rent' });
  const rows = dialog.locator('label:has(input[type=radio])');
  await expect(rows.first()).toBeVisible();
  const field = dialog.getByLabel('Search');

  const answer = Promise.withResolvers<void>();
  await page.route(/text=parsnip/, async (route) => {
    await answer.promise;
    await route.continue();
  });
  const asked = page.waitForRequest(/text=parsnip/);
  await field.fill('parsnip');
  const old = await rows.first().boundingBox();
  if (!old) throw new Error('the rows of before are gone');
  const tryBoth = async () => {
    await page.mouse.click(old.x + old.width / 2, old.y + old.height / 2);
    await field.focus();
    await page.keyboard.press('Tab');
    // To a button of the dialog, past the rows.
    await expect(dialog.locator('button:focus')).toHaveCount(1);
    await expect(dialog.locator('input[type=radio]:checked')).toHaveCount(0);
    await field.focus();
  };
  // Both in the pause before the search is sent and while it is on its way.
  await tryBoth();
  await asked;
  await expect(rows.first()).toBeVisible();
  await expect(dialog.locator('[inert][aria-busy=true]')).toHaveCount(1);
  await tryBoth();
  await expect(field).toBeFocused();

  answer.resolve();
  await expect(dialog.locator('[inert]')).toHaveCount(0);
  await expect(field).toBeFocused();
  await dialog.getByRole('radio').first().check();
  await expect(dialog.getByRole('button', { name: 'Link', exact: true })).toBeEnabled();
});
