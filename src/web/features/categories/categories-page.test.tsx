import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CategoryItem } from '@/shared/categories';
import type { Usage } from '@/shared/records';
import { testId, testReference } from '@/web/lib/testing';
import { act, choose, openPage, press, refusal, unused } from '../records/testing';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Food (Groceries (Bakeries), Crêperies), Car (Fuel, Winter), Pay and Transfers. */
const list = testReference.categories.map(
  (category): CategoryItem => ({
    ...category,
    ownColour: null,
    ownHidden: category.hidden,
    transactionCount: category.name === 'Food' ? 1200 : 0,
    filedBy: { rules: 0, payees: category.name === 'Car' ? 1 : 0 },
  }),
);
const [food, groceries, crepes, car, winter] = [10, 11, 12, 13, 15].map(testId);

const open = (usage: Partial<Usage> = {}, change: () => unknown = () => null) =>
  openPage('/settings/categories', ({ method, path }) => {
    if (method !== 'GET') return change();
    return path.endsWith('/usage') ? { ...unused, ...usage } : list;
  });
const rowOf = async (name: string) =>
  (await screen.findByRole('button', { name: `Actions for ${name}` })).closest('tr') as HTMLElement;
/** The rows as a screen reader has them, each with how deep it is. */
const levels = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => {
      const menu = within(row).queryByRole('button', { name: /^Actions for / });
      return menu
        ? `${row.getAttribute('aria-level')} ${menu.getAttribute('aria-label')?.replace('Actions for ', '')}`
        : row.textContent;
    });
const clashWith = (name: string) =>
  refusal(409, 'name_taken', `“${name}” already exists`, { id: car, name });
const dialog = (name: string) => screen.findByRole('dialog', { name });

describe('the tree', () => {
  it('groups categories by kind, each under the one it belongs to', async () => {
    open();
    await rowOf('Food');
    expect(levels()).toEqual([
      ...['Income', '1 Pay'],
      ...['Spending', '1 Food', '2 Groceries', '3 Bakeries', '2 Crêperies'],
      ...['1 Car', '2 Fuel', '2 Winter'],
      ...['Transfer', '1 Transfers'],
    ]);
    expect(screen.getByRole('heading', { level: 2, name: 'Spending' })).toBeTruthy();
    expect(within(await rowOf('Winter')).getByText('Hidden')).toBeTruthy();
    const link = screen.getByRole('link', { name: '1,200 transactions with Food' });
    expect(link.getAttribute('href')).toBe(`/transactions?category=${food}`);
  });

  it('folds and unfolds', async () => {
    open();
    await rowOf('Food');
    const toggle = screen.getByRole('button', { name: 'What is under Food' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);
    expect(screen.queryByText('Groceries')).toBeNull();
    await act('Food', 'Add one under it…');
    expect(screen.getByText('Groceries'), 'where the new one will be').toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    press('Fold all');
    expect(screen.queryByText('Fuel')).toBeNull();
  });

  it('is one Tab stop, with a key for each control of a category', async () => {
    const changes = open();
    await rowOf('Food');
    const table = screen.getByRole('treegrid', { name: 'Categories' });
    const controls = [...table.querySelectorAll<HTMLElement>('a, button')];
    // Eight menus, three with something under them, and one with transactions.
    expect(controls).toHaveLength(13);
    expect(controls.filter(({ tabIndex }) => tabIndex >= 0)).toEqual([]);
    const active = () => table.querySelector<HTMLElement>('[data-active]')?.dataset.row;
    const key = (name: string) => fireEvent.keyDown(table, { key: name });
    table.focus();
    key('Home');
    key('ArrowDown');
    expect(active()).toBe(food);
    key('ArrowLeft');
    expect(screen.queryByText('Groceries')).toBeNull();
    key('ArrowRight');
    key('ArrowDown');
    expect(active()).toBe(groceries);
    key('End');
    expect(active()).toBe(testId(17));
    // The keys of the table never move a category: that is in its menu.
    expect(changes).toEqual([]);
    key('m');
    expect(await screen.findByRole('menuitem', { name: 'Edit…' })).toBeTruthy();
  });

  it('moves a category among its siblings, and hides it', async () => {
    const changes = open();
    await act('Crêperies', 'Move up');
    await act('Food', 'Move down');
    await act('Winter', 'Stop hiding');
    await waitFor(() => expect(changes).toHaveLength(3));
    expect(changes.map(({ path, body }) => [path, body])).toEqual([
      [`/api/categories/${crepes}/place`, { parentId: food, beforeId: groceries }],
      [`/api/categories/${food}/place`, { parentId: null, beforeId: null }],
      [`/api/categories/${winter}`, { hidden: false }],
    ]);
  });

  it('says before it hides one what still puts transactions there', async () => {
    const changes = open();
    await act('Car', 'Hide');
    const question = within(await screen.findByRole('alertdialog', { name: 'Hide Car?' }));
    expect(question.getByText(/^1 payee still points at it or at what is under it\./)).toBeTruthy();
    fireEvent.click(question.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(changes).toEqual([]);
    await act('Car', 'Hide');
    fireEvent.click(await screen.findByRole('button', { name: 'Hide' }));
    await waitFor(() =>
      expect(changes).toMatchObject([{ path: `/api/categories/${car}`, body: { hidden: true } }]),
    );
  });

  it('moves a category to either end of its list at once', async () => {
    const tea = { ...(list[2] as CategoryItem), id: testId(19), name: 'Tea', parentId: food };
    // Groceries, Crêperies and Tea are under Food, so an end is more than one step away.
    const changes = openPage('/settings/categories', ({ method }) =>
      method === 'GET' ? [...list, tea as CategoryItem] : null,
    );
    await act('Tea', 'Move to top');
    await act('Groceries', 'Move to bottom');
    await waitFor(() => expect(changes).toHaveLength(2));
    expect(changes.map(({ path, body }) => [path, body])).toEqual([
      [`/api/categories/${tea.id}/place`, { parentId: food, beforeId: groceries }],
      [`/api/categories/${groceries}/place`, { parentId: food, beforeId: null }],
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Groceries' }));
    const top = await screen.findByRole('menuitem', { name: 'Move to top' });
    expect(top.getAttribute('aria-disabled')).toBe('true');
  });

  it('forgets a move that was refused, and takes no focus for it later', async () => {
    let release = () => {};
    let rows: CategoryItem[] | Promise<CategoryItem[]> = list;
    openPage('/settings/categories', ({ method, path }) => {
      if (method === 'GET') return rows;
      if (path.endsWith('/place')) return refusal(422, 'broken', 'It cannot go there');
      // By then the order is another one, as if from another tab.
      const [first, second, third, fourth, ...rest] = list as [
        ...[CategoryItem, CategoryItem, CategoryItem, CategoryItem],
        ...CategoryItem[],
      ];
      rows = new Promise((resolve) => {
        release = () => resolve([first, fourth, second, third, ...rest]);
      });
      return null;
    });
    const isCrepesFirst = () =>
      Boolean(
        screen.getByText('Crêperies').compareDocumentPosition(screen.getByText('Groceries')) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      );
    await act('Crêperies', 'Move to top');
    expect(await screen.findByText('It cannot go there')).toBeTruthy();
    expect(isCrepesFirst()).toBe(false);
    await act('Winter', 'Stop hiding');
    await waitFor(() => expect(rows).toBeInstanceOf(Promise));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    (document.activeElement as HTMLElement).blur();
    release();
    await waitFor(() => expect(isCrepesFirst()).toBe(true));
    expect(document.activeElement).toBe(document.body);
  });

  it('names the saved filters that find nothing after a move', async () => {
    openPage('/settings/categories', ({ method }) =>
      method === 'GET' ? list : { emptied: [{ use: 'savedFilters', name: 'Weekends' }] },
    );
    await act('Crêperies', 'Move up');
    expect(await screen.findByText('Have a look at the saved filter “Weekends”')).toBeTruthy();
    expect(screen.getByText(/It finds nothing now/)).toBeTruthy();
  });

  it('waits with the next change until the rows show the last one', async () => {
    let release = () => {};
    let rows: Promise<CategoryItem[]> | CategoryItem[] = list;
    const changes = openPage('/settings/categories', ({ method }) => {
      if (method === 'GET') return rows;
      rows = new Promise((resolve) => {
        release = () => resolve(list);
      });
      return null;
    });
    await act('Crêperies', 'Move up');
    await waitFor(() => expect(changes).toHaveLength(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Actions for Car' }));
    const item = await screen.findByRole('menuitem', { name: 'Move up' });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(item);
    expect(changes).toHaveLength(1);
    release();
    await waitFor(() => expect(item.getAttribute('aria-disabled')).not.toBe('true'));
    fireEvent.click(item);
    await waitFor(() => expect(changes).toHaveLength(2));
  });

  it('says why a system category stays as it is', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Actions for Transfers' }));
    expect(await screen.findByText(/Open Fin relies on this category/)).toBeTruthy();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Edit…',
      'Add one under it…',
      'Hide',
    ]);
  });

  it('can be tried again when it did not load', async () => {
    let isDown = true;
    openPage('/settings/categories', () => (isDown ? refusal(400, 'broken', 'Broken') : list));
    await screen.findByText('Your categories could not load');
    isDown = false;
    press('Try again');
    expect(await rowOf('Food')).toBeTruthy();
  });
});

describe('the search', () => {
  const find = (text: string) =>
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search categories' }), {
      target: { value: text },
    });
  const shown = () =>
    screen
      .getAllByRole('button', { name: /^Actions for / })
      .map((button) => button.getAttribute('aria-label')?.slice('Actions for '.length));

  it('finds categories by name, below the ones they are under, also when folded away', async () => {
    open();
    await rowOf('Food');
    press('Fold all');
    find('BAKER');
    expect(shown()).toEqual(['Food', 'Groceries', 'Bakeries']);
    expect(screen.queryByRole('heading', { name: 'Income' })).toBeNull();
    find('creperie');
    expect(shown()).toEqual(['Food', 'Crêperies']);
    find('');
    expect(shown(), 'folded as before').toEqual(['Pay', 'Food', 'Car', 'Transfers']);
  });

  it('keeps the order as it is meanwhile, and says why', async () => {
    const changes = open();
    await rowOf('Food');
    find('creperie');
    const note = `1 of ${list.length} categories. Clear the search to change their order.`;
    expect(screen.getByText(note)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Crêperies' }));
    for (const name of ['Move to top', 'Move up', 'Move down', 'Move to bottom']) {
      const item = await screen.findByRole('menuitem', { name });
      expect(item.getAttribute('aria-disabled'), name).toBe('true');
    }
    expect(changes).toEqual([]);
  });

  it('says when nothing fits, and gives the focus back to the field once it is cleared', async () => {
    open();
    await rowOf('Food');
    find('zebra');
    expect(screen.getByText('No category matches “zebra”')).toBeTruthy();
    press('Clear the search');
    expect(shown()).toContain('Food');
    expect(document.activeElement).toBe(screen.getByRole('searchbox'));
  });

  it('takes the focus when a new name takes a category out of what it finds', async () => {
    let rows = list;
    openPage('/settings/categories', ({ method }) => {
      if (method === 'GET') return rows;
      rows = rows.map((row) => (row.name === 'Fuel' ? { ...row, name: 'Petrol' } : row));
      return null;
    });
    await rowOf('Food');
    find('fuel');
    await act('Fuel', 'Edit…');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'Petrol' },
    });
    press('Save');
    expect(await screen.findByText('No category matches “fuel”')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('searchbox')));
  });
});

describe('the form', () => {
  it('adds one under another, or at the top level with a kind', async () => {
    const changes = open();
    await act('Food', 'Add one under it…');
    const form = await dialog('Add a category');
    expect(within(form).queryByRole('radio', { name: 'Income' })).toBeNull();
    press('Add category');
    expect(await within(form).findByText('Enter a name')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Tea' } });
    press('Top level');
    fireEvent.click(await within(form).findByRole('radio', { name: 'Income' }));
    press('Add category');
    const look = { name: 'Tea', colour: null, icon: null };
    await waitFor(() =>
      expect(changes).toMatchObject([{ body: { ...look, parentId: null, kind: 'income' } }]),
    );
  });

  it('says why a merge was refused until the name is refused again', async () => {
    let answer: unknown = clashWith('Car');
    open({}, () => answer);
    await act('Food', 'Edit…');
    const name = await screen.findByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'Car' } });
    press('Save');
    await screen.findByText('“Car” already exists');
    answer = refusal(409, 'child_name_taken', 'There would be two called “Fuel”');
    press('Merge into Car…');
    await screen.findByRole('alertdialog', { name: 'Merge Food into Car?' });
    press('Merge');
    expect(await screen.findByText('There would be two called “Fuel”')).toBeTruthy();
    answer = clashWith('Home');
    fireEvent.change(name, { target: { value: 'Home' } });
    press('Save');
    expect(await screen.findByText('“Home” already exists')).toBeTruthy();
    expect(screen.queryByText('There would be two called “Fuel”')).toBeNull();
  });

  it('offers to merge into the category that has the name', async () => {
    let answer: unknown = clashWith('Car');
    const changes = open({}, () => answer);
    await act('Food', 'Edit…');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'càr' },
    });
    press('Save');
    expect(await screen.findByText('“Car” already exists')).toBeTruthy();
    answer = null;
    press('Merge into Car…');
    await screen.findByRole('alertdialog', { name: 'Merge Food into Car?' });
    press('Merge');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes[1]).toMatchObject({
      path: `/api/categories/${food}/merge`,
      body: { toId: car },
    });
  });
});

describe('deleting', () => {
  it('only asks to confirm when nothing uses the category', async () => {
    const changes = open();
    await act('Food', 'Delete…');
    const question = within(await dialog('Delete Food?'));
    expect(await question.findByText('Nothing uses it.')).toBeTruthy();
    expect(question.queryByRole('combobox')).toBeNull();
    expect(question.getByText(/^Groceries and Crêperies move up one level/)).toBeTruthy();
    press('Delete category');
    await waitFor(() => expect(changes).toMatchObject([{ method: 'DELETE', body: {} }]));
  });

  it('wants a replacement of the same kind when it is in use', async () => {
    const changes = open({ transactions: 12, rules: 1, planned: 2 });
    await act('Food', 'Delete…');
    expect(
      await screen.findByText('Used by 12 transactions, 1 rule and 2 items in the plan.'),
    ).toBeTruthy();
    const picker = screen.getByRole('combobox', { name: /^Use this instead/ });
    await waitFor(() => expect(document.activeElement, 'the first focus').toBe(picker));
    screen.getByRole('button', { name: 'Delete category' }).focus();
    press('Delete category');
    expect(await screen.findByText('Choose what takes its place')).toBeTruthy();
    expect(document.activeElement).toBe(picker);
    expect(changes).toEqual([]);

    const planned = 'What you planned for it will no longer cover ';
    expect(screen.getByText(`${planned}Groceries and Crêperies.`)).toBeTruthy();
    fireEvent.click(picker);
    const options = await screen.findAllByRole('option');
    // Also what moves up, but no income, and not "Uncategorised", because the plan needs a category.
    expect(options.map((option) => option.textContent)).toEqual([
      'Groceries',
      'Bakeries',
      'Crêperies',
      'CarSpending',
      'Fuel',
    ]);
    fireEvent.click(options[0] as HTMLElement);
    expect(await screen.findByText(`${planned}Crêperies.`)).toBeTruthy();
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole('option', { name: 'Fuel' }));
    press('Delete category');
    await waitFor(() => expect(changes).toMatchObject([{ body: { replacementId: testId(14) } }]));
  });

  it('can leave the transactions uncategorised', async () => {
    const changes = open({ transactions: 1 });
    await act('Fuel', 'Delete…');
    await choose(/^Use this instead/, /^Uncategorised/);
    press('Delete category');
    await waitFor(() => expect(changes).toMatchObject([{ body: { replacementId: null } }]));
  });

  it('says in what category the transactions in the bin come back', async () => {
    const changes = open({ inBin: 2 });
    await act('Fuel', 'Delete…');
    expect(await screen.findByText('Used by 2 transactions in the bin.')).toBeTruthy();
    expect(screen.queryByText(/come back/), 'not chosen yet').toBeNull();
    const text = '2 transactions in the bin come back';
    await choose(/^Use this instead/, /^Uncategorised/);
    expect(await screen.findByText(`${text} without a category if you restore them.`)).toBeTruthy();
    await choose(/^Use this instead/, /^Groceries/);
    expect(await screen.findByText(`${text} in Groceries if you restore them.`)).toBeTruthy();
    press('Delete category');
    await waitFor(() =>
      expect(changes).toMatchObject([{ body: { replacementId: groceries, inBin: 2 } }]),
    );
  });

  it('does not say that a plan loses what stays under the replacement', async () => {
    open({ planned: 1 });
    await act('Groceries', 'Delete…');
    expect(await screen.findByText(/no longer cover Bakeries/)).toBeTruthy();
    await choose(/^Use this instead/, /^Food/);
    await waitFor(() => expect(screen.queryByText(/no longer cover/)).toBeNull());
  });

  it('keeps a transfer among the transfers', async () => {
    const other = {
      ...(list.at(-1) as CategoryItem),
      id: testId(19),
      name: 'Moves',
      systemKey: null,
    };
    openPage('/settings/categories', ({ path }) =>
      path.endsWith('/usage') ? { ...unused, transactions: 2 } : [...list, other],
    );
    await act('Moves', 'Delete…');
    fireEvent.click(await screen.findByRole('combobox', { name: /^Use this instead/ }));
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['TransfersTransfer']);
  });

  it('shows why the server refused, and stays open', async () => {
    open({}, () => refusal(409, 'child_name_taken', 'There would be two called “Fuel”'));
    await act('Car', 'Delete…');
    await screen.findByText('Nothing uses it.');
    press('Delete category');
    expect((await screen.findByRole('alert')).textContent).toContain('two called “Fuel”');
  });
});

describe('the focus', () => {
  /** Answers a change with the list as it is from then on. */
  const openThen = (
    after: (rows: CategoryItem[]) => CategoryItem[],
    usage: Partial<Usage> = {},
    before = list,
  ) => {
    let rows = before;
    openPage('/settings/categories', ({ method, path }) => {
      if (method !== 'GET') rows = after(rows);
      if (method !== 'GET') return null;
      return path.endsWith('/usage') ? { ...unused, ...usage } : rows;
    });
  };
  /** What was under it moves up. */
  const without = (name: string) => (rows: CategoryItem[]) => {
    const gone = rows.find((row) => row.name === name);
    return rows
      .filter((row) => row !== gone)
      .map((row) =>
        row.parentId === gone?.id ? { ...row, parentId: gone?.parentId ?? null } : row,
      );
  };
  const expectFocusOn = (name: string) =>
    waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement?.getAttribute('role')).toBe('treegrid');
      const id = document.activeElement?.getAttribute('aria-activedescendant') ?? '';
      const row = document.getElementById(id);
      expect(row?.querySelector('[aria-haspopup]')?.getAttribute('aria-label')).toBe(
        `Actions for ${name}`,
      );
    });

  it('goes to a new category, whatever was searched for or folded, and a message says so', async () => {
    const tea = {
      ...(list.at(0) as CategoryItem),
      id: testId(19),
      name: 'Tea',
      parentId: food as string,
    };
    let rows = list;
    openPage('/settings/categories', ({ method }) => {
      if (method === 'GET') return rows;
      rows = [...list, { ...tea, transactionCount: 0 }];
      return { id: tea.id };
    });
    await rowOf('Food');
    press('Fold all');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'food' } });
    await act('Food', 'Add one under it…');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'Tea' },
    });
    press('Add category');
    await expectFocusOn('Tea');
    expect(await screen.findByText('“Tea” is added')).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('searchbox').value).toBe('');
  });

  it.each([
    ['goes to the moved one while its row is the active one', [], 'Crêperies'],
    ['stays on a row that the keys went to before the list came', ['Home'], 'Pay'],
  ])('%s', async (_, keys, expected) => {
    let release = () => {};
    let rows: CategoryItem[] | Promise<CategoryItem[]> = list;
    openPage('/settings/categories', ({ method }) => {
      if (method === 'GET') return rows;
      const crepes = list.find((row) => row.name === 'Crêperies') as CategoryItem;
      const others = list.filter((row) => row !== crepes);
      rows = new Promise((resolve) => {
        release = () => resolve(others.toSpliced(list.indexOf(crepes) - 2, 0, crepes));
      });
      return null;
    });
    await act('Crêperies', 'Move up');
    await waitFor(() => expect(rows).toBeInstanceOf(Promise));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    const tree = screen.getByRole('treegrid', { name: 'Categories' });
    tree.focus();
    for (const key of keys) fireEvent.keyDown(tree, { key });
    const before = levels();
    release();
    await waitFor(() => expect(levels()).not.toEqual(before));
    await expectFocusOn(expected);
  });

  it('goes to a new category also when the list takes its time', async () => {
    const tea = { ...(list.at(0) as CategoryItem), id: testId(19), name: 'Tea' };
    let release = () => {};
    let rows: CategoryItem[] | Promise<CategoryItem[]> = list;
    openPage('/settings/categories', ({ method }) => {
      if (method === 'GET') return rows;
      rows = new Promise((resolve) => {
        release = () => resolve([...list, { ...tea, transactionCount: 0 }]);
      });
      return { id: tea.id };
    });
    await rowOf('Food');
    press('Add category');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'Tea' },
    });
    fireEvent.click(
      within(await dialog('Add a category')).getByRole('button', { name: 'Add category' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    await expectFocusOn('Tea');
  });

  it('goes to what took the place of a category', async () => {
    openThen(without('Winter'), { transactions: 1 });
    await act('Winter', 'Delete…');
    await choose(/^Use this instead/, /^Groceries/);
    press('Delete category');
    await expectFocusOn('Groceries');
  });

  it.each([
    ['Groceries', 'Bakeries', 'which moves up into its place'],
    ['Fuel', 'Winter', 'the next one'],
    ['Crêperies', 'Groceries', 'the one before it'],
    ['Bakeries', 'Groceries', 'the one above it'],
  ])('goes from %s to %s, %s', async (name, neighbour) => {
    openThen(without(name));
    await act(name, 'Delete…');
    await screen.findByText('Nothing uses it.');
    press('Delete category');
    await expectFocusOn(neighbour);
  });

  it.each([
    ['Gifts', 'Car', 'the one before it of its own kind'],
    ['Pay', 'Food', 'the first one, when it was the last of its kind'],
  ])('goes at the top level from %s to %s, %s', async (name, neighbour) => {
    const gifts = { ...(list.find((row) => row.id === car) as CategoryItem), name: 'Gifts' };
    openThen(without(name), {}, [...list, { ...gifts, id: testId(19) }]);
    await act(name, 'Delete…');
    await screen.findByText('Nothing uses it.');
    press('Delete category');
    await expectFocusOn(neighbour);
  });

  it('goes to the category that others were merged into, wherever it is folded away', async () => {
    openThen(without('Winter'));
    await rowOf('Food');
    press('What is under Food');
    expect(screen.queryByText('Groceries')).toBeNull();
    await act('Winter', 'Merge into another…');
    await choose(/^Category/, /^Bakeries/);
    press('Merge');
    await expectFocusOn('Bakeries');
  });

  it('follows a category to a folded place', async () => {
    openThen((rows) =>
      rows.map((row) => (row.name === 'Winter' ? { ...row, parentId: testId(11) } : row)),
    );
    await rowOf('Food');
    press('Fold all');
    press('What is under Car');
    await act('Winter', 'Move elsewhere…');
    await choose(/^Under/, /^Groceries/);
    press('Move');
    await expectFocusOn('Winter');
    const food = levels().indexOf('1 Food');
    expect(levels().slice(food, food + 5)).toEqual([
      ...['1 Food', '2 Groceries', '3 Bakeries', '3 Winter', '2 Crêperies'],
    ]);
  });

  it('is not taken again when the row is unfolded later', async () => {
    openThen(without('Fuel'));
    await act('Fuel', 'Delete…');
    await screen.findByText('Nothing uses it.');
    press('Delete category');
    await expectFocusOn('Winter');
    // Some browsers do not focus a button that is clicked, and neither does this stand-in.
    (document.activeElement as HTMLElement).blur();
    press('Fold all');
    expect(screen.queryByText('Winter')).toBeNull();
    press('Unfold all');
    await rowOf('Winter');
    expect(document.activeElement).toBe(document.body);
  });
});

it('offers to unfold only what is still folded', async () => {
  let rows = list;
  openPage('/settings/categories', ({ method, path }) => {
    if (method === 'GET') return path.endsWith('/usage') ? unused : rows;
    rows = rows
      .filter((row) => row.id !== car)
      .map((row) => (row.parentId === car ? { ...row, parentId: null } : row));
    return null;
  });
  await rowOf('Car');
  press('What is under Car');
  expect(screen.getByRole('button', { name: 'Unfold all' })).toBeTruthy();
  await act('Car', 'Delete…');
  await screen.findByText('Nothing uses it.');
  press('Delete category');
  await rowOf('Fuel');
  expect(await screen.findByRole('button', { name: 'Fold all' })).toBeTruthy();
});

it('merges into a category that has room for what comes along', async () => {
  const changes = open();
  await act('Groceries', 'Merge into another…');
  expect(await screen.findByText('Bakeries moves along, under the one you choose.')).toBeTruthy();
  press('Merge');
  expect(await screen.findByText('Choose a category')).toBeTruthy();
  const picker = screen.getByRole('combobox', { name: /^Category/ });
  expect(document.activeElement).toBe(picker);
  fireEvent.click(picker);
  await screen.findByRole('listbox');
  expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
    'FoodSpending',
    'Crêperies',
    'CarSpending',
    'Fuel',
  ]);
  fireEvent.click(screen.getByRole('option', { name: 'Fuel' }));
  press('Merge');
  await waitFor(() => expect(changes).toMatchObject([{ body: { toId: testId(14) } }]));
});

it('says before a merge what the plan has for the category, and after it what covers more', async () => {
  const planned = [{ name: 'Days out', overlaps: false, carriesOn: false }];
  open({ planned: 1 }, () => ({ planned }));
  await act('Groceries', 'Merge into another…');
  const note =
    '1 item in your plan is for Groceries, and will cover all spending of the one you choose.';
  expect(await screen.findByText(note, { exact: false })).toBeTruthy();
  await choose(/^Category/, /^Fuel/);
  press('Merge');
  expect(await screen.findByText('Have a look at “Days out” in your plan')).toBeTruthy();
  expect(screen.getByText(/^It covers more spending now/)).toBeTruthy();
});

describe('a category that was merged away', () => {
  /** Counts the questions about its usage, and those for the list, which every change asks for again. */
  const serve = (refuseFirst = false) => {
    const asked = { usage: 0, list: 0 };
    let isRefused = refuseFirst;
    openPage('/settings/categories', ({ method, path }) => {
      if (method === 'GET') {
        if (path.endsWith('/usage')) asked.usage += 1;
        if (path === '/api/categories') asked.list += 1;
        return path.endsWith('/usage') ? { ...unused, planned: 1 } : list;
      }
      if (!isRefused) return null;
      isRefused = false;
      return clashWith('Car');
    });
    return asked;
  };

  it('is not asked for again after "Merge into another…"', async () => {
    const asked = serve();
    await act('Groceries', 'Merge into another…');
    await screen.findByText(/^.*1 item in your plan is for Groceries/);
    await choose(/^Category/, /^Fuel/);
    press('Merge');
    await waitFor(() => expect(asked.list).toBe(2));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(asked.usage).toBe(1);
  });

  it('is not asked for again after a merge from its form', async () => {
    const asked = serve(true);
    await act('Food', 'Edit…');
    const name = await screen.findByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'càr' } });
    press('Save');
    await screen.findByText('“Car” already exists');
    await waitFor(() => expect(asked.usage).toBe(1));
    press('Merge into Car…');
    await screen.findByRole('alertdialog', { name: 'Merge Food into Car?' });
    press('Merge');
    await waitFor(() => expect(asked.list).toBe(2));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(asked.usage).toBe(1);
  });
});

it('says after a merge that two items are for the same spending', async () => {
  const planned = [
    { name: 'Days out', overlaps: true, carriesOn: false },
    { name: 'Fuel', overlaps: true, carriesOn: false },
  ];
  open({ planned: 1 }, () => ({ planned }));
  await act('Groceries', 'Merge into another…');
  await choose(/^Category/, /^Fuel/);
  press('Merge');
  expect(await screen.findByText('Have a look at “Days out” and “Fuel” in your plan')).toBeTruthy();
  expect(screen.getByText(/^Two items are now for the same spending/)).toBeTruthy();
});

it('says after a merge that an item goes on from one that had ended', async () => {
  const planned = [{ name: 'Days out', overlaps: false, carriesOn: true }];
  open({ planned: 1 }, () => ({ planned }));
  await act('Groceries', 'Merge into another…');
  await choose(/^Category/, /^Fuel/);
  press('Merge');
  expect(
    await screen.findByText(/“Days out” goes on with what it had left or was over/),
  ).toBeTruthy();
});

it('moves a category only to where it fits', async () => {
  const changes = open();
  await act('Groceries', 'Move elsewhere…');
  fireEvent.click(await screen.findByRole('combobox', { name: /^Under/ }));
  await screen.findByRole('listbox');
  // Groceries has one under it, so only the top level has room below.
  expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
    'FoodSpending',
    'CarSpending',
  ]);
  fireEvent.click(screen.getByRole('option', { name: /^Car/ }));
  press('Move');
  await waitFor(() => expect(changes).toMatchObject([{ body: { parentId: car, beforeId: null } }]));
});

it('says why there is no other place for a category', async () => {
  open();
  await act('Food', 'Move elsewhere…');
  fireEvent.click(await screen.findByRole('combobox', { name: /^Under/ }));
  // Bakeries are under Groceries, which are under Food.
  const depth = 'Categories go 3 levels deep, and Food has 2 levels under it already.';
  expect(await screen.findByText(depth)).toBeTruthy();
  cleanup();
  open();
  await act('Pay', 'Move elsewhere…');
  fireEvent.click(await screen.findByRole('combobox', { name: /^Under/ }));
  expect(await screen.findByText('There is no other category of this kind.')).toBeTruthy();
});

it('drops why a move was refused once another place is chosen', async () => {
  open({}, () => clashWith('Fuel'));
  await act('Crêperies', 'Move elsewhere…');
  await choose(/^Under/, /^Car/);
  press('Move');
  expect((await screen.findByRole('alert')).textContent).toBe('“Fuel” already exists');
  await choose(/^Under/, /^Food/);
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});

it('shows the kind of a category that is edited, which stays', async () => {
  open();
  await act('Pay', 'Edit…');
  const kind = (await screen.findByRole('textbox', { name: 'Kind' })) as HTMLInputElement;
  expect([kind.value, kind.readOnly]).toEqual(['Income', true]);
});

it('takes the icon of a category away again', async () => {
  const [first, ...rest] = list as [CategoryItem, ...CategoryItem[]];
  const changes = openPage('/settings/categories', ({ method }) =>
    method === 'GET' ? [{ ...first, icon: 'car' }, ...rest] : null,
  );
  await act('Food', 'Edit…');
  fireEvent.click(await screen.findByRole('button', { name: 'No icon' }));
  expect(screen.queryByRole('button', { name: 'No icon' })).toBeNull();
  press('Save');
  await waitFor(() => expect(changes).toMatchObject([{ method: 'PATCH', body: { icon: null } }]));
});
