import type { Page } from '@playwright/test';
import { closeDatabase, openDatabase } from '../src/db/client';
import { accounts, rules } from '../src/db/schema';
import { ledgerLines } from '../src/server/lib/ledger';
import { addPayee, addTag, addTransaction } from '../src/server/lib/testing';
import { today } from '../src/shared/dates';
import type { Filter } from '../src/shared/filters';
import type { Reference } from '../src/shared/reference';
import { changeDatabase } from './register';
import { expect, test } from './test';

const actions = (page: Page, name: string) =>
  page.getByRole('button', { name: `Actions for ${name}`, exact: true });
/** The number of transactions beside a tag or payee. */
const usage = (page: Page, name: string) =>
  page.getByRole('link', { name: new RegExp(`^[\\d,]+ transactions? with ${name}$`) });
const search = (page: Page) => page.getByRole('searchbox');
const asText = (count: number) => count.toLocaleString('en-CA');

/** Opens the menu of a record and picks an action, all with the keyboard. */
async function act(page: Page, name: string, action: string) {
  await actions(page, name).press('Enter');
  const menu = page.getByRole('menu', { name: `Actions for ${name}`, exact: true });
  await menu.getByRole('menuitem', { name: action, exact: true }).press('Enter');
}

/** Picks an option of a picker by typing. */
async function choose(page: Page, picker: RegExp, option: string) {
  await page.getByRole('combobox', { name: picker }).press('Enter');
  await expect(page.getByRole('combobox', { name: /^Search: / })).toBeFocused();
  await page.keyboard.type(option);
  await expect(page.getByRole('option', { name: option })).toHaveAttribute('data-highlighted');
  await page.keyboard.press('Enter');
}

async function idOf(page: Page, url: string, kind: 'tags' | 'payees', name: string) {
  const response = await page.request.get(`${url}/api/reference?include=hidden`);
  const reference = (await response.json()) as Reference;
  return reference[kind].find((record) => record.name === name)?.id ?? '';
}

/** The transactions a filter finds, as every report and list reads them. A split is one. */
function transactionsWith(databasePath: string, filter: Filter): Set<string> {
  const db = openDatabase(databasePath);
  try {
    return new Set(ledgerLines(db, { scope: 'all', ...filter }).map((line) => line.transactionId));
  } finally {
    closeDatabase(db);
  }
}

test.describe('the keys of the list go on after', () => {
  const active = (page: Page) => page.locator('tr[data-active]');

  /** Goes down to a row, and picks an action from the menu that M opens. */
  async function actByKey(page: Page, label: string, name: string, action: string) {
    await page.getByRole('grid', { name: label }).focus();
    await page.keyboard.press('Home');
    await expect(async () => {
      if (!(await active(page).textContent())?.includes(name)) {
        await page.keyboard.press('ArrowDown');
      }
      await expect(active(page)).toContainText(name, { timeout: 100 });
    }).toPass();
    await page.keyboard.press('m');
    const menu = page.getByRole('menu', { name: `Actions for ${name}`, exact: true });
    await menu.getByRole('menuitem', { name: action, exact: true }).press('Enter');
  }

  /** The arrow keys and M do what they do in a list, and not what they do on the button of a menu. */
  async function expectKeys(page: Page, label: string, isGone = false) {
    const grid = page.getByRole('grid', { name: label });
    await expect(grid).toBeFocused();
    // Once the active row is gone, the arrow keys start again from the first one in sight.
    const next = isGone ? 'tbody tr[data-row]' : 'tr[data-active] + tr[data-row]';
    const id = (await grid.locator(next).first().getAttribute('data-row')) ?? '';
    await page.keyboard.press('ArrowDown');
    await expect(active(page)).toHaveAttribute('data-row', id);
    await expect(page.getByRole('menu')).toHaveCount(0);
    await page.keyboard.press('m');
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(grid).toBeFocused();
  }

  const saves = [
    { label: 'Tags', from: 'Cottage', to: 'Cottage 2', what: 'stays' },
    { label: 'Tags', from: 'Birthdays', to: 'Trip: Banff', what: 'moves' },
    { label: 'Payees', from: 'Bent Walnut Hardware', to: 'Bent Walnut Hardware 2', what: 'stays' },
    { label: 'Payees', from: 'Bent Walnut Hardware', to: 'Woolly Radish Hardware', what: 'moves' },
  ];
  for (const { label, from, to, what } of saves) {
    test(`a save of ${label.toLowerCase()} whose row ${what}`, async ({ page, freshApp }) => {
      await page.goto(`${freshApp.url}/settings/${label.toLowerCase()}`);
      await actByKey(page, label, from, 'Edit…');
      const form = page.getByRole('dialog', { name: /^Edit / });
      await form.getByRole('textbox', { name: 'Name' }).fill(to);
      await form.getByRole('button', { name: 'Save' }).press('Enter');
      await expect(form).toHaveCount(0);
      await expect(active(page)).toContainText(to);
      await expectKeys(page, label);
    });
  }

  for (const [label, name, other] of [
    ['Tags', 'Cottage', 'Birthdays'],
    ['Payees', 'Bent Walnut Hardware', 'Bills Chequing'],
  ] as const) {
    test(`a merge and a deletion of ${label.toLowerCase()}`, async ({ page, freshApp }) => {
      await page.goto(`${freshApp.url}/settings/${label.toLowerCase()}`);
      await actByKey(page, label, name, 'Merge into another…');
      await choose(page, /^(Tag|Payee): /, other);
      const merge = page.getByRole('dialog', { name: `Merge ${name}` });
      await merge.getByRole('button', { name: 'Merge' }).press('Enter');
      await expect(merge).toHaveCount(0);
      await expect(actions(page, name)).toHaveCount(0);
      await expectKeys(page, label, true);

      await actByKey(page, label, other, 'Delete…');
      const question = page.getByRole('dialog', { name: `Delete ${other}?` });
      const remove = question.getByRole('button', { name: /^Delete (tag|payee)$/ });
      await expect(remove, 'once the dialog knows what uses it').toBeEnabled();
      await remove.press('Enter');
      await expect(question).toHaveCount(0);
      await expect(actions(page, other)).toHaveCount(0);
      await expectKeys(page, label, true);
    });
  }
});

test.describe('tags', () => {
  test.beforeEach(async ({ page, freshApp }) => {
    await page.goto(`${freshApp.url}/settings/tags`);
    await expect(actions(page, 'Cottage')).toBeVisible();
  });

  test('the list is one Tab stop, and its keys reach what is in a row', async ({ page }) => {
    const grid = page.getByRole('grid', { name: 'Tags' });
    const active = grid.locator('tr[data-active]');
    await expect(grid.locator('tbody').locator('a, button')).not.toHaveCount(0);
    await expect(grid.locator('tbody').locator(':is(a, button):not([tabindex="-1"])')).toHaveCount(
      0,
    );
    await grid.focus();
    await page.keyboard.press('Home');
    const name = (await active.getByRole('button').first().getAttribute('aria-label')) ?? '';
    await page.keyboard.press('m');
    await expect(page.getByRole('menu', { name })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(grid).toBeFocused();
    await page.keyboard.press('t');
    await expect(page).toHaveURL(/\/transactions\?tag=/);
  });

  test('two merged tags become one with the use of both', async ({ page, freshApp }) => {
    const seattle = await idOf(page, freshApp.url, 'tags', 'Trip: Seattle');
    const halifax = await idOf(page, freshApp.url, 'tags', 'Trip: Halifax');
    const both = transactionsWith(freshApp.databasePath, { tagIds: [seattle, halifax] });
    await expect(usage(page, 'Trip: Halifax')).not.toHaveText(asText(both.size));

    for (const name of ['Trip: Seattle', 'Trip: Halifax']) {
      await page.getByRole('checkbox', { name: `Select ${name}` }).press('Space');
    }
    await page.getByRole('button', { name: 'Merge into one…' }).press('Enter');
    const merge = page.getByRole('dialog', { name: 'Merge 2 tags' });
    await expect(page.getByRole('combobox', { name: /^Tag: / })).toBeFocused();
    await choose(page, /^Tag: /, 'Trip: Halifax');
    await merge.getByRole('button', { name: 'Merge' }).press('Enter');

    await expect(merge).toHaveCount(0);
    await expect(actions(page, 'Trip: Seattle')).toHaveCount(0);
    await expect(page.getByRole('grid', { name: 'Tags' })).toBeFocused();
    await expect(usage(page, 'Trip: Halifax')).toHaveText(asText(both.size));
    expect(transactionsWith(freshApp.databasePath, { tagIds: [halifax] })).toEqual(both);
  });

  test('the keyboard stays in the list after a merge that a taken name led to', async ({
    page,
    consoleErrors,
  }) => {
    await act(page, 'Trip: Seattle', 'Edit…');
    const form = page.getByRole('dialog', { name: 'Edit tag' });
    await form.getByRole('textbox', { name: 'Name' }).fill('trip: halifax');
    await form.getByRole('button', { name: 'Save' }).press('Enter');
    await form.getByRole('button', { name: 'Merge into Trip: Halifax…' }).press('Enter');
    expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('a status of 409')]);
    const question = page.getByRole('alertdialog');
    await question.getByRole('button', { name: 'Merge' }).press('Enter');
    await expect(form).toHaveCount(0);
    await expect(actions(page, 'Trip: Seattle')).toHaveCount(0);
    await expect(page.getByRole('grid', { name: 'Tags' })).toBeFocused();
  });

  test('a new tag gets a name of its own', async ({ page, consoleErrors }) => {
    await page.getByRole('button', { name: 'Add tag' }).press('Enter');
    const form = page.getByRole('dialog', { name: 'Add a tag' });
    const name = form.getByRole('textbox', { name: 'Name' });
    await name.fill('cottagé');
    await name.press('Enter');
    await expect(form.getByRole('alert')).toHaveText('“Cottage” already exists');
    // The browser itself logs each answer that refuses something.
    expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('a status of 409')]);
    await name.fill('Boat');
    await name.press('Enter');
    await expect(form).toHaveCount(0);
    await expect(actions(page, 'Boat')).toBeVisible();
  });

  test('a tag says what uses it, and its transactions stay', async ({ page, freshApp }) => {
    const id = await idOf(page, freshApp.url, 'tags', 'Birthdays');
    const { size } = transactionsWith(freshApp.databasePath, { tagIds: [id] });
    const all = transactionsWith(freshApp.databasePath, {}).size;
    await act(page, 'Birthdays', 'Delete…');
    const question = page.getByRole('dialog', { name: 'Delete Birthdays?' });
    await expect(question).toContainText(`Used by ${size} transactions`);
    await question.getByRole('button', { name: 'Delete tag' }).press('Enter');
    await expect(question).toHaveCount(0);
    await expect(actions(page, 'Birthdays')).toHaveCount(0);
    await expect(page.getByRole('grid', { name: 'Tags' })).toBeFocused();
    expect(transactionsWith(freshApp.databasePath, {}).size).toBe(all);
  });

  test('a tag with a transaction in the bin says so before it is deleted', async ({
    page,
    freshApp,
  }) => {
    changeDatabase(freshApp.databasePath, (db) => {
      const tagIds = [addTag(db, 'QA Binned').id];
      const accountId = db.select().from(accounts).get()?.id ?? '';
      const deletedAt = '2026-03-11T10:00:00.000Z';
      addTransaction(db, { accountId, tagIds, date: '2026-03-10', deletedAt, amount: -500 });
    });
    await page.reload();
    await act(page, 'QA Binned', 'Delete…');
    const question = page.getByRole('dialog', { name: 'Delete QA Binned?' });
    await expect(question).toContainText('Used by 1 transaction in the bin.');
    await expect(question).toContainText(
      '1 transaction in the bin comes back without this tag if you restore it.',
    );
    await question.getByRole('button', { name: 'Delete tag' }).press('Enter');
    await expect(question).toHaveCount(0);
    await expect(actions(page, 'QA Binned')).toHaveCount(0);
  });
});

test.describe('payees', () => {
  const cafe = 'Dapper Marmot Cafe';
  const iceCream = 'Woolly Radish Ice Cream';

  test.beforeEach(async ({ page, freshApp }) => {
    await page.goto(`${freshApp.url}/settings/payees`);
    await expect(actions(page, 'Bills Chequing')).toBeVisible();
  });

  test('two merged payees become one with the use of both', async ({ page, freshApp }) => {
    const ids = await Promise.all(
      [cafe, iceCream].map((name) => idOf(page, freshApp.url, 'payees', name)),
    );
    const both = transactionsWith(freshApp.databasePath, { payeeIds: ids });
    await search(page).fill(iceCream.toUpperCase());
    await act(page, iceCream, 'Merge into another…');
    const merge = page.getByRole('dialog', { name: `Merge ${iceCream}` });
    await expect(page.getByRole('combobox', { name: /^Payee: / })).toBeFocused();
    await choose(page, /^Payee: /, cafe);
    await merge.getByRole('button', { name: 'Merge' }).press('Enter');
    await expect(merge).toHaveCount(0);

    await expect(page.getByText(/^No payee matches/)).toBeVisible();
    await expect(search(page), 'the only row is gone').toBeFocused();
    await search(page).fill('marmot');
    await expect(usage(page, cafe)).toHaveText(asText(both.size));
    const kept = transactionsWith(freshApp.databasePath, { payeeIds: ids.slice(0, 1) });
    expect(kept).toEqual(both);
    // It had no default category, and took one over.
    await expect(page.getByText(/^Coffee and treats/)).toBeVisible();
  });

  test('a name that another payee has is refused, and can be merged', async ({
    page,
    consoleErrors,
  }) => {
    await search(page).fill(iceCream);
    await act(page, iceCream, 'Edit…');
    const form = page.getByRole('dialog', { name: 'Edit payee' });
    const name = form.getByRole('textbox', { name: 'Name' });
    await name.fill('dapper marmot café');
    await name.press('Enter');
    await expect(form.getByRole('alert')).toContainText(`“${cafe}” already exists`);
    expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('a status of 409')]);
    await form.getByRole('button', { name: `Merge into ${cafe}…` }).press('Enter');
    const question = page.getByRole('alertdialog', { name: `Merge ${iceCream} into ${cafe}?` });
    await question.getByRole('button', { name: 'Merge' }).press('Enter');
    await expect(form).toHaveCount(0);
    await expect(page.getByText(/^No payee matches/)).toBeVisible();
    await expect(search(page)).toBeFocused();
  });

  test('the keyboard goes on in the search when the only row it shows is deleted', async ({
    page,
  }) => {
    await search(page).fill(iceCream);
    await act(page, iceCream, 'Delete…');
    const question = page.getByRole('dialog', { name: `Delete ${iceCream}?` });
    const remove = question.getByRole('button', { name: 'Delete payee' });
    await expect(remove, 'once the dialog knows what uses it').toBeEnabled();
    await remove.press('Enter');
    await expect(question).toHaveCount(0);
    await expect(page.getByText(/^No payee matches/)).toBeVisible();
    await expect(search(page)).toBeFocused();
  });

  test.describe('after a save', () => {
    const grid = (page: Page) => page.getByRole('grid', { name: 'Payees' });
    const activeRow = (page: Page) => page.locator('tr[data-active]');
    const scrollTop = (page: Page) =>
      grid(page).evaluate((table) => table.parentElement?.scrollTop ?? 0);

    /** Changes the name, or else only the default category. */
    async function edit(page: Page, from: string, to?: string) {
      await act(page, from, 'Edit…');
      const form = page.getByRole('dialog', { name: 'Edit payee' });
      if (to) await form.getByRole('textbox', { name: 'Name' }).fill(to);
      else await choose(page, /^Default category: /, 'Dining');
      await form.getByRole('button', { name: 'Save' }).press('Enter');
      await expect(form).toHaveCount(0);
    }

    test('the keyboard stays with a row in the middle of the list', async ({ page }) => {
      // An old active row, far from the one that is edited.
      await grid(page).focus();
      await page.keyboard.press('ArrowDown');
      await grid(page).evaluate((table) => table.parentElement?.scrollTo(0, 1800));
      const button = page.getByRole('button', { name: /^Actions for / });
      await expect(actions(page, 'Bills Chequing')).toHaveCount(0);
      const box = await grid(page).locator('..').boundingBox();
      const middle = (box?.y ?? 0) + (box?.height ?? 0) / 2;
      const places = await button.evaluateAll((all) =>
        all.map((one) => ({
          name: one.getAttribute('aria-label')?.replace('Actions for ', '') ?? '',
          y: one.getBoundingClientRect().y,
        })),
      );
      const index = places.findIndex(({ y }) => y > middle);
      const [row, next] = [places[index]?.name ?? '', places[index + 1]?.name ?? ''];

      const before = await scrollTop(page);
      for (const to of [undefined, `${row} 2`]) {
        await edit(page, row, to);
        await expect(grid(page)).toBeFocused();
        await expect(activeRow(page)).toContainText(to ?? row);
        expect(await scrollTop(page)).toBe(before);
      }
      await page.keyboard.press('ArrowDown');
      await expect(activeRow(page)).toContainText(next);
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowUp');
      await expect(activeRow(page)).toContainText(places[index - 1]?.name ?? '');
      expect(await scrollTop(page)).toBe(before);
    });

    test('the keyboard follows a row that its new name sorts out of sight', async ({ page }) => {
      await edit(page, 'Bent Walnut Hardware', 'Zebra Hardware');
      await expect(grid(page)).toBeFocused();
      await expect(activeRow(page)).toContainText('Zebra Hardware');
      // The height of the list is a share of the window, so it can end within a pixel.
      await expect(activeRow(page)).toBeInViewport({ ratio: 0.98 });
      await expect(actions(page, 'Bendy Heron Physiotherapy')).toHaveCount(0);
      const before = await scrollTop(page);
      await page.keyboard.press('ArrowUp');
      await expect(activeRow(page)).not.toContainText('Zebra Hardware');
      expect(await scrollTop(page)).toBe(before);
    });

    test('the keyboard goes on from the next row when a new name leaves the search', async ({
      page,
    }) => {
      await search(page).fill('heron');
      const names = await page
        .getByRole('button', { name: /^Actions for / })
        .evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')?.slice(12) ?? ''));
      const [first = '', second = '', third = '', fourth = ''] = names;
      await edit(page, second, 'Marsh Studio');
      await expect(grid(page)).toBeFocused();
      await expect(activeRow(page)).toContainText(third);
      await page.keyboard.press('ArrowDown');
      await expect(activeRow(page)).toContainText(fourth);
      await expect(actions(page, first)).toBeVisible();
    });
  });

  test('payees without transactions are deleted together', async ({ page, freshApp }) => {
    changeDatabase(freshApp.databasePath, (db) => {
      for (const name of ['QA One', 'QA Two', 'QA Three', 'QA Ruled']) addPayee(db, name);
      const actions = { payeeName: 'QA Ruled' };
      db.insert(rules).values({ name: 'QA', conditions: {}, actions }).run();
    });
    await page.reload();
    await search(page).fill('qa  ');
    const select = (name: string) =>
      page.getByRole('checkbox', { name: `Select ${name}`, exact: true }).press('Space');
    await select('QA One');
    await select('QA Ruled');
    await page.getByRole('button', { name: 'Delete…' }).press('Enter');
    const question = page.getByRole('dialog', { name: 'Delete 2 payees?' });
    await expect(question).toContainText('1 of them is still used elsewhere');
    await question.getByRole('button', { name: 'Cancel' }).press('Enter');
    await expect(question).toHaveCount(0);
    await select('QA Ruled');
    await page.getByRole('button', { name: 'Delete…' }).press('Enter');
    const one = page.getByRole('dialog', { name: 'Delete 1 payee?' });
    await one.getByRole('button', { name: 'Delete 1 payee' }).press('Enter');
    await expect(one).toHaveCount(0);
    await expect(actions(page, 'QA One')).toHaveCount(0);
    await expect(page.getByRole('grid', { name: 'Payees' })).toBeFocused();

    await search(page).fill('');
    await page.getByRole('button', { name: 'Delete unused payees…' }).press('Enter');
    const all = page.getByRole('dialog', { name: /^Delete [\d,]+ unused payees\?$/ });
    await expect(all).toContainText('QA Three, QA Two');
    await expect(all).not.toContainText('QA Ruled');
    await all.getByRole('button', { name: /^Delete [\d,]+ payees$/ }).press('Enter');
    await expect(all).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete unused payees…' })).toHaveCount(0);
    await expect(page.getByRole('grid', { name: 'Payees' })).toBeFocused();
    await search(page).fill('qa');
    await expect(actions(page, 'QA Ruled')).toBeVisible();
    await expect(actions(page, 'QA Two')).toHaveCount(0);
  });

  test('a payee with a transaction in the bin says so before it is deleted', async ({
    page,
    freshApp,
  }) => {
    changeDatabase(freshApp.databasePath, (db) => {
      const { id: payeeId } = addPayee(db, 'QA Binned');
      const account = db.select().from(accounts).get();
      const deletedAt = '2026-03-11T10:00:00.000Z';
      const values = { accountId: account?.id ?? '', payeeId, date: '2026-03-10', deletedAt };
      addTransaction(db, { ...values, amount: -500 });
    });
    await page.reload();
    await search(page).fill('qa binned');
    const text = '1 transaction in the bin comes back without a payee if you restore it.';
    await page.getByRole('checkbox', { name: 'Select QA Binned', exact: true }).press('Space');
    await page.getByRole('button', { name: 'Delete…' }).press('Enter');
    const several = page.getByRole('dialog', { name: 'Delete 1 payee?' });
    await expect(several).toContainText(text);
    await several.getByRole('button', { name: 'Cancel' }).press('Enter');
    await expect(several).toHaveCount(0);

    await act(page, 'QA Binned', 'Delete…');
    const one = page.getByRole('dialog', { name: 'Delete QA Binned?' });
    await expect(one).toContainText('Used by 1 transaction in the bin.');
    await expect(one).toContainText(text);
    await one.getByRole('button', { name: 'Delete payee' }).press('Enter');
    await expect(one).toHaveCount(0);
    await expect(actions(page, 'QA Binned')).toHaveCount(0);
  });

  test('a payee with a long name can be edited as it is', async ({ page, freshApp }) => {
    const name = 'Kingfisher '.repeat(12).trim();
    const response = await page.request.get(`${freshApp.url}/api/reference`);
    const { accounts } = (await response.json()) as Reference;
    const data = { accountId: accounts[0]?.id, date: today(), amount: -500, payeeName: name };
    const added = await page.request.post(`${freshApp.url}/api/transactions`, { data });
    expect(added.status()).toBe(201);
    await page.reload();
    await search(page).fill('kingfisher');
    await act(page, name, 'Edit…');
    const form = page.getByRole('dialog', { name: 'Edit payee' });
    await choose(page, /^Default category: /, 'Dining');
    await form.getByRole('button', { name: 'Save' }).press('Enter');
    await expect(form).toHaveCount(0);
    await expect(page.getByText(/^Dining/)).toBeVisible();
  });

  test('a renamed payee keeps its transactions', async ({ page, freshApp }) => {
    const id = await idOf(page, freshApp.url, 'payees', cafe);
    const before = transactionsWith(freshApp.databasePath, { payeeIds: [id] });
    await search(page).fill(cafe);
    await act(page, cafe, 'Edit…');
    const form = page.getByRole('dialog', { name: 'Edit payee' });
    await form.getByRole('textbox', { name: 'Name' }).fill('Marmot Corner');
    await choose(page, /^Default category: /, 'Dining');
    await form.getByRole('button', { name: 'Save' }).press('Enter');
    await expect(form).toHaveCount(0);
    await expect(page.getByText(/^No payee matches/)).toBeVisible();
    await expect(search(page)).toBeFocused();
    await search(page).fill('corner');
    await expect(usage(page, 'Marmot Corner')).toHaveText(asText(before.size));
    await expect(page.getByText(/^Dining/)).toBeVisible();
    expect(await idOf(page, freshApp.url, 'payees', 'Marmot Corner')).toBe(id);
  });
});
