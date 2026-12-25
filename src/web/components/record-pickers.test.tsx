import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { none } from '@/shared/filters';
import { Held, renderWithReference, testId, testReference, typeInto } from '@/web/lib/testing';
import { AccountPicker } from './account-picker';
import { CategoryPicker } from './category-picker';
import { PayeeInput, PayeePicker } from './payee-input';
import { TagPicker } from './tag-picker';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Renders one picker and opens it. Gives the function that hears about changes. */
async function open<T>(initial: T, picker: (value: T, change: (value: T) => void) => ReactNode) {
  const onChange = vi.fn();
  renderWithReference(
    <Held initial={initial} onChange={onChange}>
      {picker}
    </Held>,
  );
  fireEvent.click(screen.getByRole('combobox'));
  await screen.findByRole('listbox');
  return onChange;
}
const options = () => screen.getAllByRole('option').map((option) => option.textContent);
const option = (name: string | RegExp) => screen.getByRole('option', { name });
const searchField = () => screen.getByRole('combobox', { name: /^Search/ });
const search = (text: string) => typeInto(searchField(), text);
const press = (key: string) => fireEvent.keyDown(searchField(), { key });

describe('AccountPicker', () => {
  it('groups open accounts by kind and gives the one chosen', async () => {
    const onChange = await open<string | null>(null, (value, change) => (
      <AccountPicker label="Account" value={value} onChange={change} />
    ));
    expect(options()).toEqual(['Everyday', 'Travel cardUSD']);
    expect(screen.getByRole('group', { name: 'Credit' })).toBeTruthy();
    fireEvent.click(option(/Travel card/));
    expect(onChange).toHaveBeenCalledWith(testId(3));
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(screen.getByRole('combobox', { name: 'Account: Travel card' })).toBeTruthy();
  });

  it('keeps a closed account that is already chosen, and shows all on request', async () => {
    await open<string | null>(testId(2), (value, change) => (
      <AccountPicker label="Account" value={value} onChange={change} />
    ));
    expect(options()).toEqual(['Everyday', 'Old savingsClosed', 'Travel cardUSD']);
    cleanup();
    await open<string[]>([], (value, change) => (
      <AccountPicker label="Accounts" multiple includeHidden value={value} onChange={change} />
    ));
    expect(options()).toHaveLength(3);
  });

  it('stays open while several are chosen', async () => {
    const onChange = await open<string[]>([testId(1)], (value, change) => (
      <AccountPicker label="Accounts" multiple value={value} onChange={change} />
    ));
    fireEvent.click(option(/Travel card/));
    expect(onChange).toHaveBeenLastCalledWith([testId(1), testId(3)]);
    fireEvent.click(option('Everyday'));
    expect(onChange).toHaveBeenLastCalledWith([testId(3)]);
    expect(option(/Travel card/).getAttribute('aria-selected')).toBe('true');
  });
});

describe('CategoryPicker', () => {
  const single = (props: Partial<Parameters<typeof CategoryPicker>[0]> = {}) =>
    open<string | null>(null, (value, change) => (
      <CategoryPicker
        {...props}
        multiple={false}
        label="Category"
        value={value}
        onChange={change}
      />
    ));

  it('shows the tree with its kinds, without hidden categories and transfers', async () => {
    await single();
    expect(options()).toEqual([
      'FoodSpending',
      'Groceries',
      'Crêperies',
      'CarSpending',
      'Fuel',
      'PayIncome',
    ]);
  });

  it('offers transfers, hidden categories and no category where that makes sense', async () => {
    const onChange = await single({ includeTransfers: true, includeHidden: true, allowNone: true });
    expect(options()).toHaveLength(9);
    expect(option(/Transfers/)).toBeTruthy();
    fireEvent.click(option('Uncategorised'));
    expect(onChange).toHaveBeenCalledWith(none);
  });

  it('finds words anywhere in the path, without accents, and says where a match is', async () => {
    await single();
    search('creper');
    expect(options()).toEqual(['CrêperiesFood']);
    search('gro foo');
    expect(options()).toEqual(['GroceriesFood']);
    search('food');
    expect(options()).toHaveLength(3);
    search('boat');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText('Nothing matches “boat”')).toBeTruthy();
  });

  it('chooses from the keyboard', async () => {
    const onChange = await single();
    search('fuel');
    await waitFor(() => expect(option(/Fuel/).hasAttribute('data-highlighted')).toBe(true));
    press('Enter');
    expect(onChange).toHaveBeenCalledWith(testId(14));
  });

  it('counts what is under a chosen category as chosen', async () => {
    const onChange = await open<string[]>([testId(11), testId(14)], (value, change) => (
      <CategoryPicker label="Categories" multiple withDescendants value={value} onChange={change} />
    ));
    fireEvent.click(option(/^Food/));
    // Groceries is part of Food now, and need not be named.
    expect(onChange).toHaveBeenLastCalledWith([testId(14), testId(10)]);
    expect(option('Groceries').getAttribute('aria-disabled')).toBe('true');
    expect(option('Groceries').textContent).toBe('Groceries');
    expect(option('Fuel').getAttribute('aria-disabled')).not.toBe('true');
  });
});

describe('TagPicker', () => {
  it('shows chosen tags as chips that can be taken off, and moves the focus on', async () => {
    const onChange = await open<string[]>([testId(30), testId(31)], (value, change) => (
      <TagPicker label="Tags" value={value} onChange={change} />
    ));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Cottage', hidden: true }));
    expect(onChange).toHaveBeenLastCalledWith([testId(31)]);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Remove Work');
  });

  it('creates the tag that was searched for, once', async () => {
    const onCreate = vi.fn(async () => testId(39));
    const onChange = await open<string[]>([testId(30)], (value, change) => (
      <TagPicker label="Tags" value={value} onChange={change} onCreate={onCreate} />
    ));
    search(' cottage');
    expect(screen.queryByRole('option', { name: /Create/ })).toBeNull();
    search(' Lake ');
    fireEvent.click(option('Create “Lake”'));
    expect(onCreate).toHaveBeenCalledWith('Lake');
    await waitFor(() => expect(onChange).toHaveBeenCalledWith([testId(30), testId(39)]));
    expect(onChange).toHaveBeenCalledOnce();
  });

  it('offers “Untagged” only where it is asked for', async () => {
    const onChange = await open<string[]>([], (value, change) => (
      <TagPicker label="Tags" allowNone value={value} onChange={change} />
    ));
    fireEvent.click(option('Untagged'));
    expect(onChange).toHaveBeenCalledWith([none]);
  });
});

describe('payees', () => {
  it('completes a payee, tells how often it is used, and accepts a new name', async () => {
    const onChange = vi.fn();
    renderWithReference(
      <Held initial="" onChange={() => {}}>
        {(value, change) => (
          <PayeeInput
            aria-label="Payee"
            value={value}
            onChange={(name, payee) => {
              onChange(name, payee?.defaultCategoryId);
              change(name);
            }}
          />
        )}
      </Held>,
    );
    const field = screen.getByRole<HTMLInputElement>('combobox', { name: 'Payee' });
    typeInto(field, 'bak');
    expect(onChange).toHaveBeenLastCalledWith('bak', undefined);
    fireEvent.click(await screen.findByRole('option', { name: /Harbour Bakery.*12 times/ }));
    expect(field.value).toBe('Harbour Bakery');
    expect(onChange).toHaveBeenLastCalledWith('Harbour Bakery', testId(11));
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(field.value).toBe('Harbour Bakery');
    typeInto(field, 'northside fuel');
    expect(onChange).toHaveBeenLastCalledWith('northside fuel', null);
  });

  it('can be chosen several at a time, for a filter', async () => {
    const onChange = await open<string[]>([], (value, change) => (
      <PayeePicker label="Payees" multiple value={value} onChange={change} />
    ));
    fireEvent.click(option(/Northside Fuel/));
    expect(onChange).toHaveBeenCalledWith([testId(41)]);
  });
});

it('says so when there is nothing to choose from', async () => {
  const client = new QueryClient();
  renderWithReference(<PayeePicker label="Payee" value={null} onChange={() => {}} />, client);
  act(() => client.setQueryData(['reference'], { ...testReference, payees: [] }));
  fireEvent.click(screen.getByRole('combobox'));
  expect(await screen.findByText('Nothing to choose from yet')).toBeTruthy();
});

it('says so when the lists cannot be loaded, and tries again', async () => {
  const fetch = vi.fn(async () => new Response('{}', { status: 400 }));
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AccountPicker label="Account" value={null} onChange={() => {}} />
    </QueryClientProvider>,
  );
  expect(screen.getByText('Loading…')).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: /could not load/ }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
});
