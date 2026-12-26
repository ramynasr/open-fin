import type { Page } from '@playwright/test';
import { closeDatabase, openDatabase } from '../src/db/client';
import { accounts } from '../src/db/schema';
import { ledgerLines } from '../src/server/lib/ledger';
import { addCategory, addPayee, addTransaction } from '../src/server/lib/testing';
import type { Reference } from '../src/shared/reference';
import { changeDatabase } from './register';
import { expect, test } from './test';

const option = (page: Page, name: string | RegExp) => page.getByRole('option', { name });
const actions = (page: Page, name: string) =>
  page.getByRole('button', { name: `Actions for ${name}`, exact: true });
/** The number of transactions beside a category. */
const usage = (page: Page, name: string) =>
  page.getByRole('link', { name: new RegExp(`^[\\d,]+ transactions? with ${name}$`) });
const count = async (page: Page, name: string) =>
  Number((await usage(page, name).textContent())?.replaceAll(',', ''));

/** Opens the menu of a category and picks an action, all with the keyboard. */
async function act(page: Page, name: string, action: string) {
  await actions(page, name).press('Enter');
  // By name, because the menu before it may still be fading out.
  const menu = page.getByRole('menu', { name: `Actions for ${name}`, exact: true });
  const item = menu.getByRole('menuitem', { name: action, exact: true });
  // Until the rows show the last change, nothing can be done to them.
  await expect(item).toBeEnabled();
  await item.press('Enter');
}

/** Opens a picker and types into its search field. */
async function search(page: Page, picker: RegExp, text: string) {
  await page.getByRole('combobox', { name: picker }).press('Enter');
  await expect(page.getByRole('combobox', { name: /^Search: / })).toBeFocused();
  await page.keyboard.type(text);
}

/** Finds an option of a picker by typing, and chooses it. */
async function pick(page: Page, picker: RegExp, text: string, name: RegExp) {
  await search(page, picker, text);
  await expect(option(page, name)).toHaveAttribute('data-highlighted');
  await page.keyboard.press('Enter');
}

async function categoryId(page: Page, url: string, name: string) {
  const response = await page.request.get(`${url}/api/reference?include=hidden`);
  const { categories } = (await response.json()) as Reference;
  return categories.find((category) => category.name === name)?.id ?? '';
}

/** The ids of the lines in a category, as every report and list reads them. */
function linesIn(databasePath: string, id: string): string[] {
  const db = openDatabase(databasePath);
  try {
    return ledgerLines(db, { scope: 'all', categoryIds: [id] }).map((line) => line.id);
  } finally {
    closeDatabase(db);
  }
}

/** Opens the page, by default of the app that all tests share. */
async function open(page: Page, url = '') {
  await page.goto(`${url}/settings/categories`);
  await expect(actions(page, 'Food and drink')).toBeVisible();
}

/** Adds a category for one test, which takes it away again. */
async function add(page: Page, name: string, parentId: string | null) {
  const kind = parentId === null ? { kind: 'expense' } : {};
  const response = await page.request.post('/api/categories', {
    data: { name, parentId, ...kind },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

const remove = async (page: Page, id: string) =>
  expect((await page.request.delete(`/api/categories/${id}`, { data: {} })).status()).toBe(204);

test('a new sub-category is there for every picker', async ({ page, app }) => {
  await open(page);
  await act(page, 'Food and drink', 'Add one under it…');
  const form = page.getByRole('dialog', { name: 'Add a category' });
  await form.getByRole('textbox', { name: 'Name' }).fill('Farm stand');
  await form.getByRole('radio', { name: 'Garden' }).press('Space');
  await page.keyboard.press('Enter');
  await expect(form).toHaveCount(0);
  await expect(actions(page, 'Farm stand')).toBeVisible();

  await page.getByRole('button', { name: 'Add category' }).click();
  await search(page, /^Under: /, 'farm');
  await expect(option(page, /./)).toHaveText([/^Farm stand.*Food and drink/]);
  await remove(page, await categoryId(page, app.url, 'Farm stand'));
});

test('a hidden category leaves the pickers and stays on its transactions', async ({
  page,
  freshApp,
}) => {
  await open(page, freshApp.url);
  const id = await categoryId(page, freshApp.url, 'Hobbies');
  const before = linesIn(freshApp.databasePath, id);
  expect(before.length).toBeGreaterThan(0);
  /** Whether another category can be merged into it. */
  const expectOffered = async (isOffered: boolean) => {
    await act(page, 'Streaming', 'Merge into another…');
    await search(page, /^Category: /, 'hobb');
    await expect(option(page, /^Hobbies/)).toHaveCount(isOffered ? 1 : 0);
    await expect(page.getByText('Nothing matches “hobb”')).toHaveCount(isOffered ? 0 : 1);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  };
  await expectOffered(true);

  await act(page, 'Hobbies', 'Hide');
  const question = page.getByRole('alertdialog', { name: 'Hide Hobbies?' });
  await expect(question).toContainText(/^Hide Hobbies\?\d+ payees still point at it/);
  await question.getByRole('button', { name: 'Hide' }).press('Enter');
  await expect(page.getByRole('row').filter({ hasText: /^Hobbies/ })).toContainText('Hidden');
  await expectOffered(false);
  expect(linesIn(freshApp.databasePath, id)).toEqual(before);
  await expect(usage(page, 'Hobbies')).toBeVisible();

  await act(page, 'Hobbies', 'Stop hiding');
  await expect(page.getByText('Hidden', { exact: true })).toHaveCount(0);
  await expectOffered(true);
});

test('a category in use is only deleted once another takes its place', async ({
  page,
  freshApp,
}) => {
  await open(page, freshApp.url);
  const from = await categoryId(page, freshApp.url, 'Delivery');
  const to = await categoryId(page, freshApp.url, 'Dining');
  const lines = [from, to].flatMap((id) => linesIn(freshApp.databasePath, id));
  const total = (await count(page, 'Delivery')) + (await count(page, 'Dining'));
  const group = await count(page, 'Food and drink');

  await act(page, 'Delivery', 'Delete…');
  const question = page.getByRole('dialog', { name: 'Delete Delivery?' });
  await expect(question).toContainText(/Used by \d+ transactions and 2 payees\./);
  const remove = question.getByRole('button', { name: 'Delete category' });
  const picker = question.getByRole('combobox', { name: /^Use this instead: / });
  await expect(picker, 'the first thing to do').toBeFocused();
  await remove.click();
  await expect(question).toContainText('Choose what takes its place');
  await expect(picker).toBeFocused();
  await pick(page, /^Use this instead: /, 'dining', /^Dining/);
  await remove.click();

  await expect(question).toHaveCount(0);
  await expect(actions(page, 'Delivery')).toHaveCount(0);
  await expectKeyboardOn(page, 'Dining');
  await expect(usage(page, 'Dining')).toHaveText(total.toLocaleString('en-CA'));
  await expect(usage(page, 'Food and drink')).toHaveText(group.toLocaleString('en-CA'));
  expect(linesIn(freshApp.databasePath, to).toSorted()).toEqual(lines.toSorted());
  await usage(page, 'Dining').click();
  await expect(page).toHaveURL(`${freshApp.url}/transactions?category=${to}`);
});

test('a category that only the bin has asks what those transactions get', async ({
  page,
  freshApp,
}) => {
  changeDatabase(freshApp.databasePath, (db) => {
    const categoryId = addCategory(db, 'QA Binned').id;
    const accountId = db.select().from(accounts).get()?.id ?? '';
    const deletedAt = '2026-03-11T10:00:00.000Z';
    addTransaction(db, { accountId, categoryId, date: '2026-03-10', deletedAt, amount: -500 });
  });
  await open(page, freshApp.url);
  await act(page, 'QA Binned', 'Delete…');
  const question = page.getByRole('dialog', { name: 'Delete QA Binned?' });
  await expect(question).toContainText('Used by 1 transaction in the bin.');
  await pick(page, /^Use this instead: /, 'dining', /^Dining/);
  await expect(question).toContainText(
    '1 transaction in the bin comes back in Dining if you restore it.',
  );
  await question.getByRole('button', { name: 'Delete category' }).press('Enter');
  await expect(question).toHaveCount(0);
  await expect(actions(page, 'QA Binned')).toHaveCount(0);
});

test('a system category cannot be deleted', async ({ page, app }) => {
  await open(page);
  await actions(page, 'Card payment').press('Enter');
  await expect(page.getByText(/^Open Fin relies on this category/)).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Delete…' })).toHaveCount(0);
  const id = await categoryId(page, app.url, 'Card payment');
  const response = await page.request.delete(`/api/categories/${id}`, { data: {} });
  expect(response.status()).toBe(422);
  expect((await response.json()).error.code).toBe('system_category');
});

test('names that differ only by case or accents are one, and can be merged', async ({
  page,
  freshApp,
  consoleErrors,
}) => {
  await open(page, freshApp.url);
  await act(page, 'Food and drink', 'Add one under it…');
  const form = page.getByRole('dialog', { name: 'Add a category' });
  const name = form.getByRole('textbox', { name: 'Name' });
  for (const taken of ['GROCERIES', 'Grocéries']) {
    await name.fill(taken);
    await name.press('Enter');
    await expect(form.getByRole('alert')).toHaveText('“Groceries” already exists');
    await name.fill('Something else');
  }
  await form.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Discard changes' }).click();

  const total = (await count(page, 'Delivery')) + (await count(page, 'Dining'));
  await act(page, 'Delivery', 'Edit…');
  const edit = page.getByRole('dialog', { name: 'Edit category' });
  await edit.getByRole('textbox', { name: 'Name' }).fill('dîning');
  await edit.getByRole('button', { name: 'Save' }).click();
  await edit.getByRole('button', { name: 'Merge into Dining…' }).click();
  // The browser itself logs each answer that refuses something, and nothing else may be there.
  expect(consoleErrors.splice(0)).toEqual(
    Array(3).fill(expect.stringContaining('the server responded with a status of 409')),
  );
  await page
    .getByRole('alertdialog', { name: 'Merge Delivery into Dining?' })
    .getByRole('button', { name: 'Merge' })
    .click();
  // A dialog can still move the focus as the last thing it does before it is gone.
  await expect(page.locator('[role$=dialog]')).toHaveCount(0);
  await expect(actions(page, 'Delivery')).toHaveCount(0);
  await expectKeyboardOn(page, 'Dining');
  await expect(usage(page, 'Dining')).toHaveText(total.toLocaleString('en-CA'));
});

/** The keys of the tree go on from this category. */
async function expectKeyboardOn(page: Page, name: string) {
  const tree = page.getByRole('treegrid', { name: 'Categories' });
  await expect(tree).toBeFocused();
  await expect(tree.locator('tr[data-active]').filter({ has: actions(page, name) })).toBeVisible();
}

const order = (page: Page) =>
  page
    .getByRole('button', { name: /^Actions for / })
    .evaluateAll((rows) => rows.map((row) => row.ariaLabel?.replace('Actions for ', '') ?? ''));

test('the keyboard is back on the category when its form is closed without saving', async ({
  page,
}) => {
  await open(page);
  const form = page.getByRole('dialog', { name: 'Edit category' });
  const closed = () => expect(page.locator('[role$=dialog]')).toHaveCount(0);
  await act(page, 'Dining', 'Edit…');
  await expect(form.getByRole('textbox', { name: 'Name' })).toBeFocused();
  await page.keyboard.press('Escape');
  await closed();
  await expect(actions(page, 'Dining')).toBeFocused();

  await act(page, 'Groceries', 'Edit…');
  await form.getByRole('textbox', { name: 'Name' }).fill('Something else');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await closed();
  await expect(actions(page, 'Groceries')).toBeFocused();
});

test('the keyboard goes on from the nearest category when one is gone', async ({ page }) => {
  const garden = await add(page, 'Allotment', null);
  for (const name of ['Seeds', 'Tools', 'Water']) await add(page, name, garden);
  await add(page, 'Shed', null);
  await open(page);
  const shown = async () =>
    (await order(page)).filter((name) => /^(Allotment|Seeds|Tools|Water|Shed)$/.test(name));

  // The second one counts from where the first one put it.
  await act(page, 'Water', 'Move up');
  await act(page, 'Water', 'Move up');
  await expect.poll(shown).toEqual(['Allotment', 'Water', 'Seeds', 'Tools', 'Shed']);
  await expectKeyboardOn(page, 'Water');

  const drop = async (name: string) => {
    await act(page, name, 'Delete…');
    const question = page.getByRole('dialog', { name: `Delete ${name}?` });
    await expect(question).toContainText('Nothing uses it.');
    await question.getByRole('button', { name: 'Delete category' }).press('Enter');
    await expect(question).toHaveCount(0);
    await expect(actions(page, name)).toHaveCount(0);
  };
  await drop('Water');
  await expectKeyboardOn(page, 'Seeds');

  await act(page, 'Tools', 'Merge into another…');
  await expect(page.getByRole('combobox', { name: /^Category: / })).toBeFocused();
  await pick(page, /^Category: /, 'seeds', /^Seeds/);
  await page.getByRole('button', { name: 'Merge', exact: true }).press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(actions(page, 'Tools')).toHaveCount(0);
  await expectKeyboardOn(page, 'Seeds');

  await page.getByRole('button', { name: 'What is under Allotment' }).click();
  await expect(actions(page, 'Seeds')).toHaveCount(0);
  await act(page, 'Shed', 'Move elsewhere…');
  await pick(page, /^Under: /, 'allotment', /^Allotment/);
  await page.getByRole('button', { name: 'Move', exact: true }).press('Enter');
  await expectKeyboardOn(page, 'Shed');
  await expect.poll(shown).toEqual(['Allotment', 'Seeds', 'Shed']);

  await drop('Shed');
  await expectKeyboardOn(page, 'Seeds');
  await drop('Allotment');
  await expectKeyboardOn(page, 'Seeds');
  await drop('Seeds');
});

test('the tree is one Tab stop, and its keys reach every row and action', async ({
  page,
  freshApp,
}) => {
  await open(page, freshApp.url);
  const tree = page.getByRole('treegrid', { name: 'Categories' });
  const active = tree.locator('tr[data-active]');
  const row = (name: string) => tree.getByRole('row').filter({ has: actions(page, name) });
  const press = (key: string) => page.keyboard.press(key);

  await page.getByRole('searchbox', { name: 'Search categories' }).focus();
  await press('Tab');
  await expect(tree, 'the next stop').toBeFocused();
  await expect(active).toHaveCount(1);
  await press('Tab');
  expect(await tree.evaluate((element) => element.contains(document.activeElement))).toBe(false);
  await press('Shift+Tab');
  await expect(tree).toBeFocused();
  await press('Shift+Tab');
  await expect(page.getByRole('searchbox', { name: 'Search categories' })).toBeFocused();
  await press('Tab');

  const names = await order(page);
  await press('Home');
  await expect(active).toContainText(names[0] ?? '');
  await press('End');
  await expect(active).toContainText(names.at(-1) ?? '');
  await expect(active).toBeInViewport({ ratio: 1 });
  await press('Home');
  const food = names.indexOf('Food and drink');
  for (let step = 0; step < food; step += 1) await press('ArrowDown');
  await expect(active).toContainText('Food and drink');
  await expect(active).toBeInViewport({ ratio: 1 });
  await expect(active).toHaveAttribute('aria-expanded', 'true');
  await expect(active).toHaveAttribute('aria-level', '1');
  const mark = await active
    .locator('td')
    .first()
    .evaluate((cell) => getComputedStyle(cell).boxShadow);
  expect(mark, 'which shows where it is').not.toBe('none');
  await press('ArrowLeft');
  await expect(active).toHaveAttribute('aria-expanded', 'false');
  await expect(actions(page, 'Groceries')).toHaveCount(0);
  await press('ArrowRight');
  await expect(row('Groceries')).toHaveAttribute('aria-level', '2');
  await press('ArrowDown');
  const child = (await active.getAttribute('data-row')) ?? '';
  await press('ArrowLeft');
  await expect(active, 'the one it is under').toContainText('Food and drink');
  await press('ArrowDown');

  // Leaving and coming back keeps the place.
  await press('Shift+Tab');
  await press('Tab');
  await expect(active).toHaveAttribute('data-row', child);
  await expect(active).toBeInViewport({ ratio: 1 });

  // The menu by its key, a move with it, and the table has the focus again, on the same category.
  const moved = names[food + 1] ?? '';
  await press('m');
  const down = page.getByRole('menuitem', { name: 'Move down' });
  await expect(down).toBeEnabled();
  await down.press('Enter');
  await expect.poll(async () => (await order(page)).indexOf(moved)).toBeGreaterThan(food + 1);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(tree).toBeFocused();
  await expect(active).toHaveAttribute('data-row', child);
  await press('m');
  await page.getByRole('menuitem', { name: 'Edit…' }).press('Enter');
  await expect(page.getByRole('dialog', { name: 'Edit category' })).toBeVisible();
  await press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(tree).toBeFocused();
  await press('t');
  await expect(page).toHaveURL(`${freshApp.url}/transactions?category=${child}`);
});

test('a category moves up and elsewhere, and the keyboard stays with it', async ({
  page,
  freshApp,
}) => {
  await open(page, freshApp.url);
  const place = async (name: string) => (await order(page)).indexOf(name);
  await act(page, 'Dining', 'Move up');
  await expect.poll(async () => (await place('Groceries')) - (await place('Dining'))).toBe(1);
  await expectKeyboardOn(page, 'Dining');

  await act(page, 'Dining', 'Move elsewhere…');
  await pick(page, /^Under: /, 'fun', /^Fun/);
  await page.getByRole('button', { name: 'Move', exact: true }).press('Enter');
  await expect.poll(async () => (await place('Dining')) - (await place('Fun'))).toBeGreaterThan(0);
  await expectKeyboardOn(page, 'Dining');
});

test('a long list has a search, and shows a new category where it is', async ({
  page,
  freshApp,
}) => {
  await page.goto(freshApp.url);
  for (let number = 1; number <= 40; number++) {
    const data = { name: `Project ${number}`, parentId: null, kind: 'expense' };
    await page.request.post(`${freshApp.url}/api/categories`, { data });
  }
  await open(page, freshApp.url);
  await page.getByRole('button', { name: 'Add category' }).click();
  const form = page.getByRole('dialog', { name: 'Add a category' });
  await form.getByRole('textbox', { name: 'Name' }).fill('Zebra crossing');
  await form.getByRole('button', { name: 'Add category' }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByText('“Zebra crossing” is added')).toBeVisible();
  await expectKeyboardOn(page, 'Zebra crossing');
  await expect(actions(page, 'Zebra crossing')).toBeInViewport({ ratio: 1 });

  // One step, however many there are above it.
  const placed = page.waitForRequest(/\/place$/);
  await act(page, 'Zebra crossing', 'Move to top');
  await placed;
  await expect.poll(async () => (await order(page)).indexOf('Zebra crossing')).toBeLessThan(10);
  await expectKeyboardOn(page, 'Zebra crossing');
  await expect(actions(page, 'Zebra crossing')).toBeInViewport({ ratio: 1 });
  await act(page, 'Zebra crossing', 'Move to bottom');
  await expect.poll(async () => (await order(page)).indexOf('Zebra crossing')).toBeGreaterThan(40);
  await expectKeyboardOn(page, 'Zebra crossing');
  await expect(actions(page, 'Zebra crossing')).toBeInViewport({ ratio: 1 });

  const field = page.getByRole('searchbox', { name: 'Search categories' });
  await field.fill('groc');
  await expect.poll(() => order(page)).toEqual(['Food and drink', 'Groceries']);
  await expect(page.getByText(/^1 of \d+ categories\. Clear the search to change/)).toBeVisible();
  await field.fill('nothing like it');
  await page.getByRole('button', { name: 'Clear the search' }).click();
  await expect(field).toBeFocused();
  await expect(actions(page, 'Project 40')).toHaveCount(1);
});

test('hiding a category says what still puts transactions there', async ({ page, freshApp }) => {
  await page.goto(freshApp.url);
  const api = `${freshApp.url}/api`;
  const post = async (path: string, data: object) => {
    const response = await page.request.post(`${api}/${path}`, { data });
    expect(response.status()).toBe(201);
    return (await response.json()) as { id: string };
  };
  const top = await post('categories', { name: 'QA Top', parentId: null, kind: 'expense' });
  const child = await post('categories', { name: 'QA Child', parentId: top.id });
  await post('rules', {
    name: 'QA rule',
    conditions: { payee: { field: 'original', match: 'contains', groups: [['qa']] } },
    actions: { categoryId: child.id },
  });
  changeDatabase(freshApp.databasePath, (db) => {
    const { id } = addPayee(db, 'QA Coffee');
    db.$client.prepare('update payees set default_category_id = ? where id = ?').run(child.id, id);
  });

  await open(page, freshApp.url);
  await act(page, 'QA Top', 'Hide');
  const question = page.getByRole('alertdialog', { name: 'Hide QA Top?' });
  await expect(question).toContainText('1 rule and 1 payee still point at it');
  await question.getByRole('button', { name: 'Hide' }).press('Enter');
  await expect(question).toHaveCount(0);
  await expect(page.getByRole('row').filter({ hasText: /^QA Top/ })).toContainText('Hidden');
  await expect(actions(page, 'QA Top')).toBeFocused();

  await page.goto(`${freshApp.url}/settings/rules`);
  await expect(page.getByText('QA Child is a hidden category')).toBeVisible();
  await page.goto(`${freshApp.url}/settings/payees`);
  await page.getByRole('searchbox').fill('qa   coffee');
  await expect(page.getByText(/^QA Child( \(hidden\))?$/)).toBeVisible();
  await expect(page.getByText(/^Hidden$|\(hidden\)/)).toBeVisible();
});

test('a category form keeps the kind, and gives up a colour and an icon', async ({
  page,
  consoleErrors,
}) => {
  await open(page);
  const ids = [await add(page, 'QA  Look', null), await add(page, 'QA Full', null)];
  for (const name of ['Child', 'Grandchild']) ids.push(await add(page, name, ids.at(-1) ?? null));
  const taken = { name: 'qa   look', parentId: null, kind: 'expense' };
  const refused = await page.request.post('/api/categories', { data: taken });
  expect((await refused.json()).error.message).toBe('“QA Look” already exists');

  await page.reload();
  await act(page, 'QA Look', 'Edit…');
  const form = page.getByRole('dialog', { name: 'Edit category' });
  await expect(form.getByRole('textbox', { name: 'Kind' })).toHaveValue('Spending');
  await form.getByRole('radio', { name: 'Garden' }).press('Space');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toHaveCount(0);
  await act(page, 'QA Look', 'Edit…');
  await expect(form.getByRole('radio', { name: 'Garden' })).toBeChecked();
  await form.getByRole('button', { name: 'No icon' }).click();
  await expect(form.getByRole('radio', { name: 'Garden' })).not.toBeChecked();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toHaveCount(0);

  await act(page, 'QA Full', 'Move elsewhere…');
  await page.getByRole('combobox', { name: /^Under: / }).click();
  await expect(page.getByText(/^Categories go 3 levels deep, and QA Full has 2/)).toBeVisible();
  for (const id of ids.toReversed()) await remove(page, id);
  expect(consoleErrors).toEqual([]);
});
