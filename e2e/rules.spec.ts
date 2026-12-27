import type { Locator, Page } from '@playwright/test';
import { addAccount, addPayee, addTransaction } from '../src/server/lib/testing';
import { addDays, today } from '../src/shared/dates';
import type { RulePreview } from '../src/shared/rules';
import { quiet } from './quiet';
import { changeDatabase, withDatabase } from './register';
import { expect, test } from './test';

const rows = (page: Page) => page.locator('tr[data-row]');
const samples = (page: Page) =>
  page.getByRole('list', { name: 'Some of the matches' }).getByRole('listitem');
const isPhone = () => test.info().project.name === 'phone';
const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Opens a picker, searches and takes the first match, all with the keyboard. */
async function choose(page: Page, within: Locator | Page, label: string, query: string) {
  await within.getByRole('combobox', { name: new RegExp(`^${label}`) }).press('Enter');
  await page.getByRole('combobox', { name: `Search: ${label}`, exact: true }).fill(query);
  await expect(page.getByRole('option').first()).toHaveAttribute('data-highlighted');
  await page.keyboard.press('Enter');
}

/**
 * Adds payments of a payee that the demo data does not have, one a day until today: three as an
 * import files them, and before those one whose category was set by hand.
 */
function addPayments(databasePath: string, payee: string, category: string) {
  changeDatabase(databasePath, (db) => {
    const categoryId = db.$client
      .prepare('select id from categories where name = ?')
      .pluck()
      .get(category) as string;
    const accountId = addAccount(db, { name: 'Errands' }).id;
    const payeeId = addPayee(db, payee).id;
    for (const daysAgo of [0, 1, 2, 3]) {
      const originalDescription = `${payee.toUpperCase()} 04${daysAgo}`;
      const date = addDays(today(), -daysAgo);
      const values = { accountId, payeeId, originalDescription, date, categoryId, amount: -725 };
      addTransaction(db, values, daysAgo === 3 ? 'manual' : 'import');
    }
  });
}

async function find(page: Page, url: string, payee: string) {
  await page.goto(`${url}/transactions`);
  await page.getByRole('combobox', { name: 'Search transactions' }).fill(payee);
  await expect(rows(page).first()).toContainText(payee);
  await expect(rows(page).filter({ hasNotText: payee })).toHaveCount(0);
}

test('a rule from a transaction shows its matches and changes them', async ({ page, freshApp }) => {
  addPayments(freshApp.databasePath, 'Juniper Curb Lot', 'Parking');
  await find(page, freshApp.url, 'Juniper Curb Lot');
  await rows(page).first().getByRole('button', { name: 'Actions for Juniper Curb Lot' }).click();
  await page.getByRole('menuitem', { name: 'Create rule from this transaction…' }).click();
  const form = page.getByRole('dialog', { name: 'Add a rule' });
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(form.getByLabel('Name', { exact: true })).toBeFocused();
  await expect(form.getByLabel('Text', { exact: true })).toHaveValue('JUNIPER CURB LOT');
  await expect(form.getByRole('combobox', { name: 'Category: Parking' })).toBeVisible();
  // It is filed like that already, so there is nothing to change yet.
  await expect(form.getByText('4 need no change')).toBeVisible();

  await choose(page, form, 'Category', 'getting around');
  await expect(samples(page)).toHaveCount(4);
  await expect(samples(page).filter({ hasText: 'Category: Parking → Getting around' })).toHaveCount(
    3,
  );
  await expect(samples(page).last()).toContainText('Set by hand, so it stays: category');
  expect(await sideways(page)).toBe(0);
  await form.getByRole('switch', { name: 'Also change the transactions so far' }).click();
  await form.getByRole('button', { name: 'Save and change 3 transactions' }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByText('3 transactions changed')).toBeVisible();

  // The list shows it without being loaded again. What was set by hand stays.
  await expect(rows(page).filter({ hasText: 'Getting around' })).toHaveCount(3);
  await expect(rows(page).last()).toContainText('Parking');

  await page.goto(`${freshApp.url}/settings/rules`);
  const added = rows(page).filter({ hasText: 'Getting around' });
  await expect(added).toContainText('Bank text contains “JUNIPER … CURB … LOT”');
  await expect(added).toContainText('3 times');
  expect(await sideways(page)).toBe(0);
});

test('the order of the rules decides which one wins', async ({ page, freshApp }) => {
  const { categories } = await (await page.request.get(`${freshApp.url}/api/reference`)).json();
  const { id: categoryId } = categories.find(({ name }: { name: string }) => name === 'Trips');
  changeDatabase(freshApp.databasePath, (db) => {
    const accountId = addAccount(db, { name: 'Fares' }).id;
    const { id: transitId } = categories.find(({ name }: { name: string }) => name === 'Transit');
    const fare = { accountId, date: today(), categoryId: transitId, amount: -410 };
    const originalDescription = 'TEAL ACORN TRANSIT ELDER GATE';
    // “Bus and train” has something to do on the first, and nothing on the second.
    for (const reviewed of [false, true])
      addTransaction(db, { ...fare, originalDescription, reviewed });
  });
  await page.request.post(`${freshApp.url}/api/rules`, {
    data: {
      name: 'Days out',
      conditions: {
        payee: { field: 'original', match: 'contains', groups: [['acorn', 'transit']] },
      },
      actions: { categoryId },
    },
  });

  await page.goto(`${freshApp.url}/settings/rules`);
  const moveButtons = page.getByRole('button', { name: /^Move / });
  const order = () => moveButtons.evaluateAll((all) => all.map((one) => one.ariaLabel?.slice(5)));
  const before = ['Coffee places', 'Category: Groceries', 'Bus and train', 'Days out'];
  await expect.poll(order).toEqual(before);

  /** What a run of all rules would do to the two fares, and which rules decide that. */
  async function preview() {
    const answer = page.waitForResponse(/api\/rules\/preview/);
    await page.getByRole('button', { name: 'Run all rules…' }).click();
    const found: RulePreview = await (await answer).json();
    // Until then it can show the preview from the last time.
    await expect(page.locator('[aria-busy=false]').filter({ has: samples(page) })).toBeVisible();
    const fares = await samples(page).filter({ hasText: 'ELDER GATE' }).allTextContents();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    return { changed: found.changed, fares };
  }
  const first = await preview();
  expect(first.fares).toEqual([expect.stringContaining('(by “Bus and train”)')]);
  expect(first.fares[0]).not.toContain('Trips');

  await page.getByRole('button', { name: 'Move Days out' }).focus();
  const saved = page.waitForResponse(/\/move$/);
  await page.keyboard.press('ArrowUp');
  expect((await saved).status()).toBe(204);
  await expect(page.getByRole('button', { name: 'Move Days out' })).toBeFocused();
  const after = ['Coffee places', 'Category: Groceries', 'Days out', 'Bus and train'];
  await expect.poll(order).toEqual(after);
  const second = await preview();
  expect(second.fares).toHaveLength(2);
  for (const fare of second.fares) {
    expect(fare).toContain('Category: Transit → Trips');
    expect(fare).toContain('“Days out”');
  }
  expect(second.changed).toBeGreaterThan(first.changed);

  // With the pointer, and still like that after loading the page again.
  const from = await page.getByRole('button', { name: 'Move Days out' }).boundingBox();
  const to = await page.getByRole('button', { name: 'Move Coffee places' }).boundingBox();
  if (!from || !to) throw new Error('No handles');
  await page.mouse.move(from.x + 8, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(to.x + 8, to.y + 8, { steps: 8 });
  const dropped = page.waitForResponse(/\/move$/);
  await page.mouse.up();
  await dropped;
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.reload();
  await expect
    .poll(order)
    .toEqual(['Days out', 'Coffee places', 'Category: Groceries', 'Bus and train']);
});

test('a new category offers a rule for the payee', async ({ page, freshApp }) => {
  addPayments(freshApp.databasePath, 'Juniper Crust Bakery', 'Groceries');
  await find(page, freshApp.url, 'Juniper Crust Bakery');
  if (isPhone()) {
    // Cards have no cells to change, so it is done in the form.
    await rows(page).first().getByText('Juniper Crust Bakery').click();
    const form = page.getByRole('dialog', { name: 'Edit transaction' });
    await choose(page, form, 'Category', 'dining');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form).toHaveCount(0);
  } else {
    await page.getByRole('treegrid', { name: 'Transactions' }).focus();
    await page.keyboard.press('Home');
    await page.keyboard.press('c');
    await page.getByRole('combobox', { name: 'Search: Category' }).fill('dining');
    await expect(page.getByRole('option').first()).toHaveAttribute('data-highlighted');
    await page.keyboard.press('Enter');
  }
  await expect(page.getByText('Always categorise transactions like this as Dining?')).toBeVisible();
  await page.getByRole('button', { name: 'Always', exact: true }).press('Enter');
  const promise = 'Bank texts with “JUNIPER CRUST BAKERY” are always Dining from now on';
  await expect(page.getByText(promise)).toBeVisible();
  await expect(page.getByRole('treegrid', { name: 'Transactions' })).toBeFocused();

  await page.getByRole('button', { name: 'Open rule' }).click();
  const form = page.getByRole('dialog', { name: 'Edit rule' });
  await expect(form.getByLabel('Text', { exact: true })).toHaveValue('JUNIPER CRUST BAKERY');
  await form.getByRole('button', { name: 'Cancel' }).click();
  await expect(form).toHaveCount(0);
  await expect(page).toHaveURL(`${freshApp.url}/settings/rules`);
  await expect(page.getByRole('grid', { name: 'Rules' })).toBeFocused();
  const added = rows(page).first();
  await expect(added).toContainText('Bank text contains “JUNIPER … CRUST … BAKERY”');
  await added.getByRole('button', { name: /^Actions for / }).click();
  await page.getByRole('menuitem', { name: 'Run on transactions so far…' }).click();
  const run = page.getByRole('dialog', { name: 'Run “Category: Dining”' });
  await expect(run).toContainText('1 stays as you set it');
  await run.getByRole('button', { name: 'Change 2 transactions' }).click();
  await expect(run).toHaveCount(0);
  await expect(page.getByText('2 transactions changed', { exact: true })).toBeVisible();
  expect(await sideways(page)).toBe(0);
});

test('a form that is out of date does not take back a change from another tab', async ({
  page,
  context,
  freshApp,
  consoleErrors,
}) => {
  const open = async (tab: Page) => {
    await tab.goto(`${freshApp.url}/settings/rules`);
    await rows(tab)
      .filter({ hasText: 'Coffee places' })
      .getByRole('button', { name: 'Actions for Coffee places' })
      .click();
    await tab.getByRole('menuitem', { name: 'Edit…' }).click();
    const form = tab.getByRole('dialog', { name: 'Edit rule' });
    await expect(form.getByLabel('Text', { exact: true })).toBeVisible();
    return form;
  };
  const other = await context.newPage();
  const stale = await open(page);
  const fresh = await open(other);
  await fresh.getByLabel('Add a note').fill('From the other tab');
  await fresh.getByRole('button', { name: 'Save' }).click();
  await expect(fresh).toHaveCount(0);

  await stale.getByLabel('Name', { exact: true }).fill('Cafés');
  await stale.getByRole('button', { name: 'Save' }).click();
  await expect(stale.getByText(/changed somewhere else since you opened it/)).toBeVisible();
  expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('a status of 409')]);
  await expect(stale.getByLabel('Name', { exact: true })).toHaveValue('Cafés');
  expect(await sideways(page)).toBe(0);
  await stale.getByRole('button', { name: 'Load the rule again' }).click();
  await expect(stale.getByLabel('Add a note')).toHaveValue('From the other tab');
  await stale.getByLabel('Name', { exact: true }).fill('Cafés');
  await stale.getByRole('button', { name: 'Save' }).click();
  await expect(stale).toHaveCount(0);
  await expect(rows(page).filter({ hasText: 'Cafés' })).toContainText('From the other tab');
});

test('templates become rules, and show as added from then on', async ({ page, freshApp }) => {
  changeDatabase(freshApp.databasePath, (db) => {
    const accountId = addAccount(db, { name: 'Fees and pay' }).id;
    const originalDescription = 'FX FEE TEAL ACORN';
    addTransaction(db, { accountId, date: today(), originalDescription, amount: -125 });
    const transfer = { accountId, date: today(), amount: -6000 };
    addTransaction(db, { ...transfer, originalDescription: 'E-TRANSFER SENT ROBIN PUFFIN K7P2QX' });
  });
  await page.goto(`${freshApp.url}/settings/rules`);
  await expect(rows(page)).toHaveCount(3);
  const opener = page.getByRole('button', { name: 'Add from templates…' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Add from templates' });
  const templates = dialog.getByRole('list', { name: 'Templates' }).getByRole('listitem');
  const fees = templates.filter({ hasText: 'Currency conversion fees' });
  await expect(fees).toContainText('Payee: Currency conversion fee · Category: Account fees');
  await expect(fees).toContainText('Finds 1 transaction so far');
  await expect(templates.filter({ hasText: 'e-Transfers sent' })).toContainText(
    'Payees it takes from them, for example: Robin Puffin',
  );
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Add rules' })).toBeDisabled();
  expect(await sideways(page)).toBe(0);

  await dialog.getByRole('checkbox', { name: 'Currency conversion fees' }).click();
  await dialog.getByRole('checkbox', { name: 'e-Transfers sent' }).press('Space');
  await dialog.getByRole('button', { name: 'Add 2 rules' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('2 rules added')).toBeVisible();
  await expect(page.getByRole('grid', { name: 'Rules' })).toBeFocused();
  await expect(rows(page)).toHaveCount(5);
  await expect(rows(page).nth(3)).toHaveAttribute('data-active', 'true');
  await expect(rows(page).nth(3)).toContainText('Note: e-Transfer sent');
  await expect(rows(page).nth(4)).toContainText('Category: Account fees');

  await opener.click();
  await expect(fees).toContainText('Your rule “Currency conversion fees” looks for this.');
  await expect(fees.getByText('Added', { exact: true })).toBeVisible();
  await expect(fees.getByRole('checkbox')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();

  // It is a rule like any other, and what it finds only changes once it is run.
  await rows(page)
    .nth(4)
    .getByRole('button', { name: /^Actions for / })
    // On a phone the message is over it for now.
    .press('Enter');
  await page.getByRole('menuitem', { name: 'Run on transactions so far…' }).click();
  await page.getByRole('button', { name: 'Change 1 transaction' }).click();
  await expect(page.getByText('1 transaction changed', { exact: true })).toBeVisible();

  // The form has the payee from the text, and shows the name before anything is saved.
  await rows(page)
    .nth(3)
    .getByRole('button', { name: /^Actions for / })
    .press('Enter');
  await page.getByRole('menuitem', { name: 'Edit…' }).click();
  const form = page.getByRole('dialog', { name: 'Edit rule' });
  const takes = form.getByRole('switch', { name: 'Take the payee from the rest of the text' });
  await expect(takes).toBeChecked();
  await expect(samples(page)).toContainText('Payee: Robin Puffin');
  expect(await sideways(page)).toBe(0);
  await form.getByLabel('Name', { exact: true }).fill('To people');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toHaveCount(0);
  await expect(rows(page).nth(3)).toContainText('To people');
  await expect(rows(page).nth(3)).toContainText('Payee: from the rest of the text');
});

test('a dialog that fades out leaves the focus to a menu opened meanwhile', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/settings/rules`);
  await expect(rows(page)).toHaveCount(3);
  // Long enough for the menu to be open before the dialog is gone.
  const content =
    '[role=dialog]:is([data-closed], [data-ending-style]) { animation-duration: 1s !important; transition-duration: 1s !important }';
  await page.addStyleTag({ content });
  const [dialog, menu] = [page.getByRole('dialog'), page.getByRole('menu')];
  const actions = page.getByRole('button', { name: 'Actions for Coffee places' });
  const press = (name: string) => () => page.getByRole('button', { name }).click();
  const openers = {
    'Run on transactions so far…': async () => {
      await actions.click();
      await page.getByRole('menuitem', { name: 'Run on transactions so far…' }).click();
    },
    'Run all rules…': press('Run all rules…'),
    'Add from templates…': press('Add from templates…'),
    'Add rule': press('Add rule'),
  };
  for (const [name, open] of Object.entries(openers)) {
    await open();
    await expect(menu).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await actions.press('Enter');
    await expect(menu.locator(':focus')).toBeVisible();
    await expect(dialog, `${name} is still there`).toHaveCount(1);
    await expect(dialog).toHaveCount(0);
    await expect(menu.locator(':focus'), name).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
  }
});

test('a long list has a search, and shows a rule where it goes', async ({ page, freshApp }) => {
  const { categories } = await (await page.request.get(`${freshApp.url}/api/reference`)).json();
  const { id: categoryId } = categories.find(({ name }: { name: string }) => name === 'Trips');
  for (let number = 1; number <= 60; number++) {
    const payee = { field: 'original', match: 'contains', groups: [[`shop ${number}`]] };
    await page.request.post(`${freshApp.url}/api/rules`, {
      data: { name: `Shop ${number}`, conditions: { payee }, actions: { categoryId } },
    });
  }
  await page.goto(`${freshApp.url}/settings/rules`);
  const field = page.getByRole('searchbox', { name: 'Search rules' });
  await field.fill('shop 5');
  await expect(rows(page)).toHaveCount(11);
  await expect(page.getByText(/^11 of 63 rules\. Clear the search to change/)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Move / })).toHaveCount(0);
  expect(await sideways(page)).toBe(0);

  await page.getByRole('button', { name: 'Add rule' }).click();
  const form = page.getByRole('dialog', { name: 'Add a rule' });
  await form.getByLabel('Name', { exact: true }).fill('Zebra crossing');
  await form.getByLabel('Text', { exact: true }).fill('zebra');
  await choose(page, form, 'Category', 'trips');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toHaveCount(0);
  const added = rows(page).filter({ hasText: 'Zebra crossing' });
  const grid = page.getByRole('grid', { name: 'Rules' });
  await expect(field, 'which would hide it').toHaveValue('');
  await expect(grid).toBeFocused();
  await expect(added).toHaveAttribute('data-active', 'true');
  await expect(added).toBeInViewport({ ratio: 1 });
  // It is the last one, where the message is.
  const message = page.locator('[data-sonner-toast]');
  await expect(message).toBeVisible();
  await message.evaluate((toast) => Promise.all(toast.getAnimations().map((a) => a.finished)));
  const [ruleBox, messageBox] = [await added.boundingBox(), await message.boundingBox()];
  if (!ruleBox || !messageBox) throw new Error('The rule or the message is not on screen');
  expect(ruleBox.y + ruleBox.height).toBeLessThanOrEqual(messageBox.y);

  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/move')) sent.push(request.url());
  });
  const move = async (go: () => Promise<void>) => {
    const saved = page.waitForResponse(/\/move$/);
    await go();
    expect((await saved).status()).toBe(204);
    await expect(added).toBeInViewport({ ratio: 1 });
  };
  await move(async () => {
    await added.getByRole('button', { name: 'Actions for Zebra crossing' }).press('Enter');
    await page.getByRole('menuitem', { name: 'Move to top' }).press('Enter');
  });
  await expect(rows(page).first()).toContainText('Zebra crossing');
  const handle = page.getByRole('button', { name: 'Move Zebra crossing' });
  await handle.focus();
  await move(() => page.keyboard.press('End'));
  await expect(rows(page).last()).toContainText('Zebra crossing');
  await expect(handle).toBeFocused();
  await move(() => page.keyboard.press('Home'));
  await expect(rows(page).first()).toContainText('Zebra crossing');
  await page.keyboard.press('Control+End');
  await expect(rows(page).first()).toContainText('Zebra crossing');
  // These keys scroll the page, except on macOS. The places are measured once it has come to rest.
  if (process.platform !== 'darwin') await expect(rows(page).last()).toBeInViewport();
  await handle.hover();

  // Once it is dropped, the keys are for the list again and not for the rule.
  const [from, to] = [await handle.boundingBox(), await rows(page).nth(2).boundingBox()];
  if (!from || !to) throw new Error('No handles');
  await page.mouse.move(from.x + 8, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, to.y + to.height / 2, { steps: 8 });
  const dropped = page.waitForResponse(/\/move$/);
  await page.mouse.up();
  await dropped;
  await expect(grid).toBeFocused();
  await expect(rows(page).nth(2)).toContainText('Zebra crossing');
  await page.keyboard.press('End');
  await expect(rows(page).last()).toBeInViewport({ ratio: 1 });
  await expect(rows(page).nth(2)).toContainText('Zebra crossing');
  expect(sent).toHaveLength(4);
});

/** Holds back the answers to these requests until what it returns is called. */
async function holdBack(page: Page, url: string) {
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  await page.route(url, async (route) => {
    await held;
    await route.continue();
  });
  return release;
}

test('a link that answers late leaves a form alone that was opened meanwhile', async ({
  page,
  freshApp,
}) => {
  addPayments(freshApp.databasePath, 'Juniper Curb Lot', 'Parking');
  const id = withDatabase(
    freshApp.databasePath,
    (db) => db.$client.prepare('select id from transactions limit 1').pluck().get() as string,
  );
  for (const [address, add] of [
    [`/transactions?open=${id}`, 'Add transaction'],
    [`/settings/rules?like=${id}`, 'Add rule'],
  ] as const) {
    const release = await holdBack(page, `**/api/transactions/${id}`);
    const asked = page.waitForRequest(`**/api/transactions/${id}`);
    await page.goto(`${freshApp.url}${address}`);
    await asked;
    await page.getByRole('button', { name: add, exact: true }).first().click();
    const form = page.getByRole('dialog');
    const field = form.getByLabel(add === 'Add rule' ? 'Name' : 'Notes', { exact: true });
    await field.fill('Typed meanwhile');
    await expect(page).toHaveURL(`${freshApp.url}${address.split('?')[0]}`);
    release();
    await quiet(page);
    await expect(form).toHaveCount(1);
    await expect(field).toHaveValue('Typed meanwhile');
    await page.unrouteAll();
  }
});

test('a rule that is edited before the tags have loaded keeps those there are', async ({
  page,
  freshApp,
}) => {
  const tag = changeDatabase(freshApp.databasePath, (db) => {
    const { $client } = db;
    const tag = $client.prepare('select id, name from tags limit 1').get() as Record<
      'id' | 'name',
      string
    >;
    const gone = '01890000-0000-7000-8000-00000000dead';
    $client
      .prepare(
        "update rules set actions = json_set(actions, '$.addTagIds', json(?)) where name = ?",
      )
      .run(JSON.stringify([gone, tag.id]), 'Coffee places');
    return tag;
  });
  const release = await holdBack(page, '**/api/reference?*');
  await page.goto(`${freshApp.url}/settings/rules`);
  const actions = page.getByRole('button', { name: 'Actions for Coffee places' });
  await actions.click();
  await page.getByRole('menuitem', { name: 'Edit…' }).click();
  const form = page.getByRole('dialog', { name: 'Edit rule' });
  await form.getByLabel('Name', { exact: true }).fill('Cafés');
  release();
  await expect(form.getByRole('button', { name: `Remove ${tag.name}` })).toBeVisible();
  const saved = page.waitForRequest((request) => request.method() === 'PATCH');
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await saved).postDataJSON()).toMatchObject({
    name: 'Cafés',
    actions: { addTagIds: [tag.id] },
  });
  await expect(form).toHaveCount(0);
});
