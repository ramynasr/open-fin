import type { Page } from '@playwright/test';
import { addAccount, addPayee, addTransaction } from '../src/server/lib/testing';
import { addDays, addMonths, today } from '../src/shared/dates';
import { quiet } from './quiet';
import {
  changeDatabase,
  editor,
  expectNoSidewaysScroll,
  pick,
  register,
  row,
  tabTo,
  withDatabase,
} from './register';
import { expect, test } from './test';

/** Two accounts of this test alone, with one transaction in the first. */
function twoAccounts(path: string, name: string, amount = -8000) {
  const own = `${name} ${test.info().project.name}`;
  return changeDatabase(path, (db) => {
    const [from, to] = [`${own} daily`, `${own} reserve`].map((name) => addAccount(db, { name }));
    if (!from || !to) throw new Error('There are no accounts');
    const date = `${addMonths(today(), -1).slice(0, 7)}-10`;
    const payee = `${own} move`;
    const payeeId = addPayee(db, payee).id;
    addTransaction(db, { accountId: from.id, date, amount, payeeId });
    return { from, to, date, payee, payeeId };
  });
}

/** Every row of an account that is not deleted, as it is stored, with what it is linked to. */
const stored = (path: string, accountId: string) =>
  withDatabase(path, (db) =>
    db.$client
      .prepare(
        `select t.date, t.amount, c.name as category, count(l.id) as links
         from transactions t
         left join categories c on c.id = t.category_id
         left join transfers l on t.id in (l.out_transaction_id, l.in_transaction_id)
         where t.account_id = ? and t.deleted_at is null
         group by t.id order by t.date, t.id`,
      )
      .all(accountId),
  );
const totals = (page: Page) => page.getByRole('group', { name: 'Totals' });
const save = async (page: Page) => {
  await editor(page).getByRole('button', { name: 'Save' }).click();
  await expect(editor(page)).toHaveCount(0);
};
/**
 * Opens the side that the money leaves, the second of the two rows, with the keyboard: on a phone the
 * message about the link lies over it, or moves there just before a tap.
 */
const openOutgoing = async (page: Page) => {
  await register(page).focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await expect(row(page, '-$80.00')).toHaveAttribute('data-active');
  await page.keyboard.press('Enter');
};

test('a transfer is made with the keyboard, and shows on both sides', async ({ page, app }) => {
  const { from, to, date, payee } = twoAccounts(app.databasePath, 'Harbour');
  await page.goto(`/transactions?account=${from.id}.${to.id}`);
  await expect(row(page, payee)).toBeVisible();
  await register(page).focus();
  await page.keyboard.press('Enter');
  const dialog = editor(page);
  await tabTo(page, dialog.getByRole('button', { name: 'Transfer to another account' }));
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('combobox', { name: /^Transfer to: / })).toBeFocused();
  await pick(page, 'Transfer to', to.name);
  await expect(dialog.getByText(`Adds the other side to ${to.name}.`)).toBeVisible();
  await expectNoSidewaysScroll(page, dialog);
  await tabTo(page, dialog.getByRole('button', { name: 'Save' }));
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(register(page)).toBeFocused();

  await expect(row(page, '-$80.00')).toHaveCount(1);
  await expect(register(page).locator('tr[data-row]')).toHaveCount(2);
  await expect(totals(page)).toContainText('2 transactions');
  await expectNoSidewaysScroll(page);
  const side = { date, category: 'Transfers', links: 1 };
  expect(stored(app.databasePath, from.id)).toEqual([{ ...side, amount: -8000 }]);
  expect(stored(app.databasePath, to.id)).toEqual([{ ...side, amount: 8000 }]);

  // Neither side is income or spending.
  await page.goto(`/reports?account=${from.id}.${to.id}`);
  // Which says that the report has loaded.
  await expect(page.getByText('Nothing to report')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Canadian dollars' })).toHaveCount(0);
});

test('a change goes to the other side until the two are unlinked', async ({ page, app }) => {
  const { from, to, date, payee } = twoAccounts(app.databasePath, 'Millpond');
  await page.goto(`/transactions?account=${from.id}`);
  const open = () => row(page, payee).getByText(payee).click();
  const dialog = editor(page);
  const sides = () => [...stored(app.databasePath, from.id), ...stored(app.databasePath, to.id)];
  await open();
  await dialog.getByRole('button', { name: 'Transfer to another account' }).click();
  await dialog.getByRole('combobox', { name: /^Transfer to: / }).click();
  await page.getByRole('option', { name: to.name }).click();
  await save(page);

  await open();
  await dialog.getByLabel('Amount', { exact: true }).fill('95.50');
  await dialog.getByLabel('Date', { exact: true }).fill(addDays(date, 3));
  await save(page);
  const side = { date: addDays(date, 3), category: 'Transfers', links: 1 };
  expect(sides()).toEqual([
    { ...side, amount: -9550 },
    { ...side, amount: 9550 },
  ]);

  // The other side is one step away, in an account that this list does not show.
  await open();
  await dialog.getByRole('button', { name: 'Open the other side' }).click();
  await expect(dialog.getByText(`Linked to the transfer in ${from.name}.`)).toBeVisible();
  await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('95.50');
  await expectNoSidewaysScroll(page, dialog);
  await dialog.getByRole('button', { name: 'Unlink' }).click();
  await expect(dialog.getByText('Linked to the transfer')).toHaveCount(0);
  await dialog.getByLabel('Amount', { exact: true }).fill('90');
  await save(page);
  expect(sides()).toEqual([
    { ...side, links: 0, amount: -9550 },
    { ...side, links: 0, amount: 9000 },
  ]);
});

/** Holds back requests to the server from when `hold` is called until `release` is. */
async function slowServer(page: Page, path: string, method: string) {
  let gate: PromiseWithResolvers<void> | undefined;
  await page.route(path, async (route) => {
    if (route.request().method() === method) await gate?.promise;
    await route.fallback();
  });
  return {
    hold: () => {
      gate = Promise.withResolvers();
    },
    release: () => gate?.resolve(),
  };
}

for (const isNew of [true, false]) {
  const what = isNew ? 'a new transfer' : 'an edit';
  test(`${what} on its way cannot be discarded, and once discarded it is not saved`, async ({
    page,
    app,
  }) => {
    const name = isNew ? 'Lakeside' : 'Hillside';
    const { from, to, payee } = twoAccounts(app.databasePath, name);
    const lookup = await slowServer(page, '**/api/transfers/candidates?*', 'GET');
    const saving = await slowServer(page, '**/api/transactions**', isNew ? 'POST' : 'PATCH');
    await page.goto(`/transactions?account=${from.id}`);
    const before = stored(app.databasePath, from.id);
    const dialog = page.getByRole('dialog', {
      name: isNew ? 'Add a transaction' : 'Edit transaction',
    });
    const discard = page.getByRole('alertdialog', { name: 'Discard your changes?' });
    const submit = dialog.getByRole('button', { name: isNew ? 'Add transaction' : 'Save' });
    const cancel = dialog.getByRole('button', { name: 'Cancel' });

    async function fillIn() {
      await expect(row(page, payee)).toBeVisible();
      if (isNew) {
        await page.getByRole('button', { name: 'Add transaction' }).first().click();
        await dialog.getByLabel('Amount', { exact: true }).pressSequentially('12.34');
      } else await row(page, payee).getByText(payee).click();
      await dialog.getByRole('button', { name: 'Transfer to another account' }).click();
      await expect(dialog.getByRole('combobox', { name: /^Transfer to: / })).toBeFocused();
      await pick(page, 'Transfer to', to.name);
      await expect(dialog.getByText(`Adds the other side to ${to.name}.`)).toBeVisible();
    }
    await fillIn();
    await cancel.click();
    await discard.getByRole('button', { name: 'Discard changes' }).click();
    await expect(dialog).toHaveCount(0);

    await fillIn();
    lookup.hold();
    saving.hold();
    await submit.click();
    const cannotLeave = async () => {
      await expect(cancel).toBeDisabled();
      await page.keyboard.press('Escape');
      await page.mouse.click(2, 2);
      await expect(discard).toHaveCount(0);
      await expect(dialog).toBeVisible();
      expect(stored(app.databasePath, from.id)).toEqual(before);
      expect(stored(app.databasePath, to.id)).toEqual([]);
    };
    await cannotLeave();
    const sent = page.waitForRequest((request) => ['POST', 'PATCH'].includes(request.method()));
    lookup.release();
    await sent;
    await cannotLeave();
    saving.release();
    await expect(dialog).toHaveCount(0);
    // The one that was discarded is not among them.
    const amount = isNew ? 1234 : 8000;
    expect(stored(app.databasePath, to.id)).toMatchObject([{ amount, links: 1 }]);
    expect(stored(app.databasePath, from.id)).toHaveLength(isNew ? 2 : 1);
  });
}

test('the focus stays where the owner types after a line has to be checked', async ({
  page,
  app,
}) => {
  const { from, to, date, payee, payeeId } = twoAccounts(app.databasePath, 'Riverbend');
  changeDatabase(app.databasePath, (db) => {
    for (const amount of [8000, 7100, 7150])
      addTransaction(db, { accountId: to.id, date, amount, payeeId });
  });
  const lookup = await slowServer(page, '**/api/transfers/candidates?*', 'GET');
  await page.goto(`/transactions?account=${from.id}`);
  await row(page, payee).getByText(payee).click();
  const dialog = editor(page);
  await dialog.getByRole('button', { name: 'Transfer to another account' }).click();
  await expect(dialog.getByRole('combobox', { name: /^Transfer to: / })).toBeFocused();
  lookup.hold();
  await pick(page, 'Transfer to', to.name);
  await tabTo(page, dialog.getByRole('button', { name: 'Save' }));
  await page.keyboard.press('Enter');
  lookup.release();
  const warning = dialog.getByText('This is there already.');
  await expect(warning).toBeVisible();
  const choices = dialog.getByRole('group', { name: `Is it already in ${to.name}?` });
  await expect(choices.getByRole('radio', { checked: true })).toBeFocused();

  const amount = dialog.getByLabel('Amount', { exact: true });
  await tabTo(page, amount, 'Shift+Tab');
  await page.keyboard.press('ControlOrMeta+A');
  for (const key of '71.50') {
    await page.keyboard.press(key);
    // Until each of them is answered.
    await quiet(page);
    await expect(amount).toBeFocused();
  }
  await expect(amount).toHaveValue('71.50');
  await expect(warning).toHaveCount(0);
  const day = dialog.getByLabel('Date', { exact: true });
  await tabTo(page, day);
  // Tab selects all of it.
  await page.keyboard.press('ArrowRight');
  for (const key of ['Backspace', '2']) {
    await page.keyboard.press(key);
    await quiet(page);
    await expect(day).toBeFocused();
  }
  await expect(day).toHaveValue(`${date.slice(0, -1)}2`);
  await expect(choices.getByRole('radio', { checked: true })).toBeVisible();
  await expectNoSidewaysScroll(page, dialog);
  await tabTo(page, dialog.getByRole('button', { name: 'Save' }));
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  const linked = stored(app.databasePath, to.id) as { amount: number; links: number }[];
  expect(linked.filter(({ links }) => links === 1)).toMatchObject([{ amount: 7150 }]);
});

test('a form that is changed or saved stays when the other side arrives late', async ({
  page,
  app,
}) => {
  const { from, to, date, payee, payeeId } = twoAccounts(app.databasePath, 'Ferry');
  changeDatabase(app.databasePath, (db) =>
    addTransaction(db, { accountId: to.id, date, amount: 8000, payeeId }),
  );
  const url = `/transactions?account=${from.id}`;
  await page.goto(`${url}.${to.id}`);
  await page.getByRole('checkbox', { name: 'Select all loaded rows' }).click();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Link as transfer' }).click();
  await expect(page.getByText('Linked as a transfer')).toBeVisible();

  const reading = await slowServer(page, '**/api/transactions/*', 'GET');
  const saving = await slowServer(page, '**/api/transactions/*', 'PATCH');
  await page.goto(url);
  await row(page, payee).getByText(payee).click();
  const dialog = editor(page);
  const notes = dialog.getByLabel('Notes', { exact: true });
  const other = dialog.getByRole('button', { name: 'Open the other side' });
  const answer = () => page.waitForResponse((one) => one.request().method() === 'GET');
  reading.hold();
  await other.click();
  await notes.pressSequentially('Mine');
  const late = answer();
  reading.release();
  await late;
  await expect(page.getByText('Save or cancel your changes first')).toBeVisible();
  await expect(notes).toHaveValue('Mine');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await expect(dialog).toHaveCount(0);

  await row(page, payee).getByText(payee).click();
  await expect(notes).toHaveValue('');
  reading.hold();
  saving.hold();
  await other.click();
  await notes.pressSequentially('Saved');
  await dialog.getByRole('button', { name: 'Save' }).click();
  const later = answer();
  reading.release();
  await later;
  await expect(dialog.getByRole('button', { name: 'Saving…' })).toBeVisible();
  await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('80.00');
  await expect(notes).toHaveValue('Saved');
  saving.release();
  await expect(dialog).toHaveCount(0);
  const written = withDatabase(app.databasePath, (db) =>
    db.$client
      .prepare(
        'select account_id as id, notes from transactions where payee_id = ? order by amount',
      )
      .all(payeeId),
  );
  expect(written).toEqual([
    { id: from.id, notes: 'Saved' },
    { id: to.id, notes: null },
  ]);
});

test('someone who has left hears that a transfer was not saved', async ({ page, app }) => {
  const { from, to, date, payee, payeeId } = twoAccounts(app.databasePath, 'Beacon');
  changeDatabase(app.databasePath, (db) =>
    addTransaction(db, { accountId: to.id, date, amount: 8000, payeeId }),
  );
  const lookup = await slowServer(page, '**/api/transfers/candidates?*', 'GET');
  await page.goto(`/accounts/${to.id}`);
  if (test.info().project.name === 'phone') {
    await page.getByRole('button', { name: 'Open menu' }).click();
  }
  await page.getByRole('link', { name: 'Transactions', exact: true }).click();
  // The account has a search box too.
  await expect(page.getByRole('heading', { name: 'Transactions', level: 1 })).toBeVisible();
  await page.getByRole('combobox', { name: 'Search transactions' }).fill(payee);
  await row(page, '-$80.00').getByText(payee).click();
  const dialog = editor(page);
  await dialog.getByRole('button', { name: 'Transfer to another account' }).click();
  await expect(dialog.getByRole('combobox', { name: /^Transfer to: / })).toBeFocused();
  lookup.hold();
  await pick(page, 'Transfer to', to.name);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  // Back over the search, and then off the page.
  await page.evaluate(() => history.go(-2));
  await expect(page).toHaveURL(new RegExp(`/accounts/${to.id}$`));
  await expect(dialog).toHaveCount(0);
  lookup.release();
  await expect(page.getByText(`${payee} is not saved. Its other side may be in`)).toBeVisible();
  expect(stored(app.databasePath, from.id)).toMatchObject([{ links: 0 }]);
});

test('the keyboard goes on from an emptied list', async ({ page, app }) => {
  const { from, to, date } = twoAccounts(app.databasePath, 'Lantern');
  await page.goto(`/transactions?account=${from.id}.${to.id}`);
  const rows = register(page).locator('tr[data-row]');
  const next = page.getByRole('button', { name: 'Clear the search and filters' });
  /** Deletes what is selected, up to the question if there is one. */
  async function remove() {
    await tabTo(page, page.getByRole('button', { name: 'More' }));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press('End');
    await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeFocused();
    await page.keyboard.press('Enter');
  }
  // With the question, as it goes for everything that matches.
  await expect(rows).toHaveCount(1);
  await page.getByRole('checkbox', { name: 'Select all loaded rows' }).focus();
  await page.keyboard.press('Space');
  await remove();
  const question = page.getByRole('alertdialog');
  await tabTo(page, question.getByRole('button', { name: 'Delete' }));
  await page.keyboard.press('Enter');
  await expect(question).toHaveCount(0);
  await expect(next).toBeFocused();

  // Without it, for rows that were picked.
  changeDatabase(app.databasePath, (db) =>
    addTransaction(db, { accountId: to.id, date, amount: 8000 }),
  );
  await page.reload();
  await expect(rows).toHaveCount(1);
  await register(page).focus();
  await page.keyboard.press('Space');
  await remove();
  await expect(rows).toHaveCount(0);
  await expect(next).toBeFocused();
});

test('two rows with different amounts are not linked, and the message says why', async ({
  page,
  app,
  consoleErrors,
}) => {
  const { from, to, date, payeeId } = twoAccounts(app.databasePath, 'Heath');
  changeDatabase(app.databasePath, (db) =>
    addTransaction(db, { accountId: to.id, date, amount: 8100, payeeId }),
  );
  await page.goto(`/transactions?account=${from.id}.${to.id}`);
  await page.getByRole('checkbox', { name: 'Select all loaded rows' }).click();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Link as transfer' }).click();
  await expect(page.getByText(/^The two amounts differ\./)).toBeVisible();
  // The browser logs the refusal.
  expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('a status of 422')]);
});

test('deleting one side asks about the other', async ({ page, app }) => {
  const { from, to, date, payeeId } = twoAccounts(app.databasePath, 'Orchard');
  changeDatabase(app.databasePath, (db) =>
    addTransaction(db, { accountId: to.id, date: addDays(date, 1), amount: 8000, payeeId }),
  );
  await page.goto(`/transactions?account=${from.id}.${to.id}`);
  // Two that are there already are linked from the bar for the rows picked.
  await page.getByRole('checkbox', { name: 'Select all loaded rows' }).click();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Link as transfer' }).click();
  await expect(page.getByText('Linked as a transfer')).toBeVisible();
  const count = () =>
    [from, to].flatMap(({ id }) => stored(app.databasePath, id)) as { links: number }[];
  expect(count().map(({ links }) => links)).toEqual([1, 1]);

  const question = page.getByRole('alertdialog');
  const remove = async (choice: string) => {
    await openOutgoing(page);
    await editor(page).getByRole('button', { name: 'Delete' }).click();
    await expect(question).toContainText(`This is linked to a transfer in ${to.name}.`);
    await expectNoSidewaysScroll(page, question);
    await question.getByRole('button', { name: choice }).click();
    await expect(question).toHaveCount(0);
  };
  await remove('Delete both sides');
  await expect(register(page).locator('tr[data-row]')).toHaveCount(0);
  expect(count()).toEqual([]);
  // The message about the link still has its own.
  const message = page.getByRole('listitem').filter({ hasText: 'The whole transfer is deleted' });
  await message.getByRole('button', { name: 'Undo' }).click();
  await expect(register(page).locator('tr[data-row]')).toHaveCount(2);
  expect(count().map(({ links }) => links)).toEqual([1, 1]);

  await remove('Delete only this');
  await expect(register(page).locator('tr[data-row]')).toHaveCount(1);
  expect(stored(app.databasePath, to.id)).toMatchObject([{ amount: 8000 }]);
});

test('the undo of deleting both sides leaves one alone that was deleted before', async ({
  page,
  app,
}) => {
  const { from, to, date, payeeId } = twoAccounts(app.databasePath, 'Quarry');
  const otherId = changeDatabase(
    app.databasePath,
    (db) => addTransaction(db, { accountId: to.id, date, amount: 8000, payeeId }).id,
  );
  await page.goto(`/transactions?account=${from.id}.${to.id}`);
  await page.getByRole('checkbox', { name: 'Select all loaded rows' }).click();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Link as transfer' }).click();
  await expect(page.getByText('Linked as a transfer')).toBeVisible();
  await openOutgoing(page);
  await editor(page).getByRole('button', { name: 'Delete' }).click();
  // As in another tab, while the question is open.
  expect((await page.request.delete(`/api/transactions/${otherId}`)).ok()).toBe(true);
  await page.getByRole('button', { name: 'Delete both sides' }).click();
  await expect(register(page).locator('tr[data-row]')).toHaveCount(0);
  const message = page.getByRole('listitem').filter({ hasText: 'The whole transfer is deleted' });
  await message.getByRole('button', { name: 'Undo' }).click();
  await expect(row(page, '-$80.00')).toHaveCount(1);
  expect(stored(app.databasePath, from.id)).toHaveLength(1);
  expect(stored(app.databasePath, to.id)).toEqual([]);
});

test('two quick clicks on a suggestion are for one pair', async ({ page, freshApp }) => {
  await page.goto(`${freshApp.url}/transactions/transfers`);
  const pairs = page.getByRole('list', { name: 'Suggested transfers' }).getByRole('listitem');
  await expect(pairs).toHaveCount(2);
  await pairs
    .first()
    .getByRole('button', { name: /^Link / })
    .dblclick({ delay: 5 });
  await expect(pairs).toHaveCount(1);
  // From a button of the next pair to the message, which would give the focus back to that button.
  await pairs
    .first()
    .getByRole('button', { name: /^Not a transfer/ })
    .focus();
  await tabTo(page, page.getByRole('button', { name: 'Undo' }));
  await page.keyboard.press('Enter');
  await expect(pairs).toHaveCount(2);
  await expect(pairs.first()).toBeFocused();
  const left = withDatabase(freshApp.databasePath, (db) =>
    db.$client.prepare('select count(*) as count from transfer_rejections').get(),
  );
  expect(left).toEqual({ count: 0 });
});

test('an undo that comes late leaves a newer link of the same two alone', async ({
  page,
  freshApp,
  consoleErrors,
}) => {
  const { url, databasePath } = freshApp;
  await page.goto(`${url}/transactions/transfers`);
  const pairs = page.getByRole('list', { name: 'Suggested transfers' }).getByRole('listitem');
  await expect(pairs).toHaveCount(2);
  const answer = page.waitForResponse(`${url}/api/transfers`);
  await pairs
    .first()
    .getByRole('button', { name: /^Link / })
    .click();
  const undo = await (await answer).json();
  await expect(pairs).toHaveCount(1);
  // The same is taken back and linked again somewhere else, before the message is gone.
  const send = async (path: string, data: object) =>
    expect((await page.request.post(`${url}/api/transfers${path}`, { data })).ok()).toBe(true);
  await send('/undo', undo);
  await send('', { lineIds: undo.lines.map(({ id }: { id: string }) => id) });
  const links = () =>
    withDatabase(databasePath, (db) =>
      db.$client.prepare('select id from transfers order by id').all(),
    );
  const before = links();

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText('That link is no longer there')).toBeVisible();
  await expect(pairs).toHaveCount(1);
  expect(links()).toEqual(before);
  // The browser reports the refusal itself.
  expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('a status of 409')]);
});

test('a suggested pair is linked, another is turned down, and both stay that way', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/transactions`);
  const way = page.getByRole('link', { name: 'Suggested transfers 2' });
  await way.click();
  await expect(page.getByRole('heading', { name: 'Suggested transfers' })).toBeVisible();
  const pairs = page.getByRole('list', { name: 'Suggested transfers' }).getByRole('listitem');
  // The two that the demo data leaves for the owner to link.
  await expect(pairs).toHaveCount(2);
  await expect(pairs.first()).toContainText('$400.00');
  await expect(pairs.last()).toContainText('$550.00');
  await expectNoSidewaysScroll(page);

  await tabTo(page, pairs.first().getByRole('button', { name: /^Link / }));
  // The second press finds the row of the next pair, where it does nothing.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(pairs).toHaveCount(1);
  await expect(pairs.first()).toBeFocused();
  await expect(page.getByText(/^\$400\.00 from .+ to /)).toBeVisible();
  const refuse = pairs.first().getByRole('button', { name: /^Not a transfer/ });
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(refuse).toBeFocused();
  await expect(refuse).toBeEnabled();
  await page.keyboard.press('Enter');
  await expect(page.getByText('No pairs left to check')).toBeVisible();

  // Taken back with the keyboard, and turned down again.
  await tabTo(page, page.getByRole('button', { name: 'Undo' }).first());
  await page.keyboard.press('Enter');
  await expect(pairs).toHaveCount(1);
  await expect(pairs.first()).toContainText('$550.00');
  await expect(pairs.first()).toBeFocused();
  await expect(refuse).toBeEnabled();
  await refuse.press('Enter');
  await expect(page.getByText('No pairs left to check')).toBeVisible();

  await page.reload();
  await expect(page.getByText('No pairs left to check')).toBeVisible();
  await page.getByRole('link', { name: 'All transactions' }).click();
  await expect(register(page)).toBeVisible();
  await expect(way).toHaveCount(0);
  const linked = withDatabase(freshApp.databasePath, (db) =>
    db.$client
      .prepare(
        `select o.amount, i.amount as received,
           (select count(*) from transfer_rejections) as rejected
         from transfers l
         join transactions o on o.id = l.out_transaction_id
         join transactions i on i.id = l.in_transaction_id
         order by l.id desc limit 1`,
      )
      .get(),
  );
  expect(linked).toEqual({ amount: -40_000, received: 40_000, rejected: 1 });
});
