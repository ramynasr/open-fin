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
  }),
);
const [food, groceries, crepes, car, winter] = [10, 11, 12, 13, 15].map(testId);

const open = (usage: Partial<Usage> = {}, change: () => unknown = () => null) =>
  openPage('/settings/categories', ({ method, path }) => {
    if (method !== 'GET') return change();
    return path.endsWith('/usage') ? { ...unused, ...usage } : list;
  });
const rowOf = async (name: string) =>
  (await screen.findByRole('button', { name: `Actions for ${name}` })).closest('li') as HTMLElement;
const dialog = (name: string) => screen.findByRole('dialog', { name });

describe('the tree', () => {
  it('groups categories by kind, each under the one it belongs to', async () => {
    open();
    await rowOf('Food');
    const spending = within(screen.getByRole('region', { name: 'Spending' }));
    expect(spending.queryByText('Pay')).toBeNull();
    expect(within(await rowOf('Groceries')).getByText('Bakeries')).toBeTruthy();
    expect(within(await rowOf('Car')).queryByText('Bakeries')).toBeNull();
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

  it('offers to merge into the category that has the name', async () => {
    const clash = refusal(409, 'name_taken', '“Car” already exists', { id: car, name: 'Car' });
    let answer: unknown = clash;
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
    press('Delete category');
    expect(await screen.findByText('Choose what takes its place')).toBeTruthy();
    expect(changes).toEqual([]);

    fireEvent.click(screen.getByRole('combobox', { name: /^Use this instead/ }));
    const options = await screen.findAllByRole('option');
    // Nothing under Food, no income, and not "Uncategorised", because the plan needs a category.
    expect(options.map((option) => option.textContent)).toEqual(['CarSpending', 'Fuel']);
    fireEvent.click(options[1] as HTMLElement);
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

  it('shows why the server refused, and stays open', async () => {
    open({}, () => refusal(409, 'child_name_taken', 'There would be two called “Fuel”'));
    await act('Car', 'Delete…');
    await screen.findByText('Nothing uses it.');
    press('Delete category');
    expect((await screen.findByRole('alert')).textContent).toContain('two called “Fuel”');
  });
});

it('merges into a category that has room for what comes along', async () => {
  const changes = open();
  await act('Groceries', 'Merge into another…');
  expect(await screen.findByText('Bakeries moves along, under the one you choose.')).toBeTruthy();
  press('Merge');
  expect(await screen.findByText('Choose a category')).toBeTruthy();
  fireEvent.click(screen.getByRole('combobox', { name: /^Category/ }));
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
