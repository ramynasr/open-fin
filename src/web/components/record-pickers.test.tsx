import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { none } from '@/shared/filters';
import { referenceQueryOptions } from '@/web/lib/reference';
import { Held, renderWithReference, testId, testReference, typeInto } from '@/web/lib/testing';
import { AccountPicker } from './account-picker';
import { CategoryPicker } from './category-picker';
import { PayeeInput, PayeePicker } from './payee-input';
import { SingleTagPicker, TagPicker } from './tag-picker';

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

  it('leaves out what a page does not offer, except what is chosen', async () => {
    await open<string[]>([testId(1)], (value, change) => (
      <AccountPicker
        label="Accounts"
        multiple
        offers={({ kind }) => kind !== 'cash'}
        value={value}
        onChange={change}
      />
    ));
    expect(options()).toEqual(['Everyday', 'Travel cardUSD']);
    cleanup();
    await open<string | null>(null, (value, change) => (
      <AccountPicker
        label="Account"
        offers={({ kind }) => kind !== 'credit'}
        value={value}
        onChange={change}
      />
    ));
    // Closed accounts stay out, whatever the page says.
    expect(options()).toEqual(['Everyday']);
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
      'Bakeries',
      'Crêperies',
      'CarSpending',
      'Fuel',
      'PayIncome',
    ]);
  });

  it('offers transfers, hidden categories and no category where that makes sense', async () => {
    const onChange = await single({ includeTransfers: true, includeHidden: true, allowNone: true });
    expect(options()).toHaveLength(10);
    expect(option(/Transfers/)).toBeTruthy();
    fireEvent.click(option('Uncategorised'));
    expect(onChange).toHaveBeenCalledWith(none);
  });

  it('finds words anywhere in the path, without accents, and says where a match is', async () => {
    await single();
    search('creper');
    expect(options()).toEqual(['CrêperiesFood']);
    search('baker');
    expect(options()).toEqual(['BakeriesFood › Groceries']);
    search('gro foo');
    expect(options()).toEqual(['GroceriesFood', 'BakeriesFood › Groceries']);
    search('food');
    expect(options()).toHaveLength(4);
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
    expect(option('Bakeries').getAttribute('aria-disabled')).toBe('true');
    expect(option('Fuel').getAttribute('aria-disabled')).not.toBe('true');
  });

  it('can go from a category to one under it where only one is chosen', async () => {
    const onChange = await open<string | null>(testId(10), (value, change) => (
      <CategoryPicker label="Category" withDescendants value={value} onChange={change} />
    ));
    fireEvent.click(option('Groceries'));
    expect(onChange).toHaveBeenCalledWith(testId(11));
  });

  it('leaves out what a page does not offer', async () => {
    await single({ offers: ({ id }) => id !== testId(11) });
    expect(options()).not.toContain('Groceries');
    expect(options()).toContain('Crêperies');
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

  it('tells a new name from one that differs by its accents', async () => {
    await open<string[]>([], (value, change) => (
      <TagPicker label="Tags" value={value} onChange={change} onCreate={async () => null} />
    ));
    search('Côttage');
    expect(options()).toEqual(['Cottage', 'Create “Côttage”']);
    search('COTTAGE');
    expect(options()).toEqual(['Cottage']);
  });

  it('keeps every tag when several are created at once, and none that failed', async () => {
    const created = new Map<string, (id: string | null) => void>();
    const onCreate = (name: string) =>
      new Promise<string | null>((resolve) => created.set(name, resolve));
    const onChange = await open<string[]>([testId(30)], (value, change) => (
      <TagPicker label="Tags" value={value} onChange={change} onCreate={onCreate} />
    ));
    for (const name of ['Aaa', 'Bbb', 'Ccc']) {
      search(name);
      fireEvent.click(option(`Create “${name}”`));
    }
    await act(async () => {
      created.get('Aaa')?.(testId(37));
      created.get('Ccc')?.(null);
      created.get('Bbb')?.(testId(38));
    });
    expect(onChange).toHaveBeenLastCalledWith([testId(30), testId(37), testId(38)]);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('keeps a tag once when creating it gives one that is chosen already', async () => {
    const onCreate = vi.fn(async () => testId(30));
    const onChange = await open<string[]>([testId(30)], (value, change) => (
      <TagPicker label="Tags" value={value} onChange={change} onCreate={onCreate} />
    ));
    search('Cottagé');
    await act(async () => fireEvent.click(option('Create “Cottagé”')));
    expect(onCreate).toHaveBeenCalledWith('Cottagé');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getAllByRole('button', { name: 'Remove Cottage', hidden: true })).toHaveLength(1);
  });

  it('does not bring back a tag that was refused', async () => {
    const onChange = vi.fn();
    renderWithReference(
      <TagPicker
        label="Tags"
        value={[testId(30), testId(31)]}
        onChange={onChange}
        onCreate={async () => testId(39)}
      />,
    );
    fireEvent.click(screen.getByRole('combobox'));
    await screen.findByRole('listbox');
    search('Lake');
    await act(async () => fireEvent.click(option('Create “Lake”')));
    expect(onChange).toHaveBeenLastCalledWith([testId(30), testId(31), testId(39)]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Cottage', hidden: true }));
    expect(onChange).toHaveBeenLastCalledWith([testId(31)]);
  });

  it('does not offer to create a tag that exists but is left out', async () => {
    await open<string[]>([], (value, change) => (
      <TagPicker
        label="Tags"
        offers={({ id }) => id !== testId(30)}
        value={value}
        onChange={change}
        onCreate={async () => null}
      />
    ));
    search('cottage');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    search('cottages');
    expect(options()).toEqual(['Create “cottages”']);
  });

  it('cannot be changed at all while it is disabled', () => {
    renderWithReference(
      <TagPicker label="Tags" disabled value={[testId(30)]} onChange={() => {}} />,
    );
    expect(screen.getByRole<HTMLFieldSetElement>('group', { name: 'Tags' }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Remove Cottage' })).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('combobox').disabled).toBe(true);
  });

  it('can be a single tag, for example the one to merge others into', async () => {
    const onChange = await open<string | null>(null, (value, change) => (
      <SingleTagPicker
        label="Merge into"
        offers={({ id }) => id !== testId(30)}
        value={value}
        onChange={change}
      />
    ));
    expect(options()).toEqual(['Work']);
    fireEvent.click(option('Work'));
    expect(onChange).toHaveBeenCalledWith(testId(31));
    expect(screen.getByRole('combobox', { name: 'Merge into: Work', hidden: true })).toBeTruthy();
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

  it('has no list open when there is nothing to suggest, so Escape is for the form around it', async () => {
    const onKeyDown = vi.fn();
    renderWithReference(
      // biome-ignore lint/a11y/noStaticElementInteractions: stands in for a dialog
      <div onKeyDown={onKeyDown}>
        <Held initial="" onChange={vi.fn()}>
          {(value, change) => <PayeeInput aria-label="Payee" value={value} onChange={change} />}
        </Held>
        <button type="button">Save</button>
      </div>,
    );
    const field = screen.getByRole<HTMLInputElement>('combobox', { name: 'Payee' });
    const isListed = () => field.getAttribute('aria-expanded') === 'true';
    act(() => field.focus());
    typeInto(field, 'bak');
    await screen.findByRole('option', { name: /Harbour Bakery/ });
    expect(isListed()).toBe(true);
    typeInto(field, 'bakx');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(isListed()).toBe(false);
    // By role, which leaves out what is hidden from a screen reader.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy());
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(field.value).toBe('bakx');

    // Emptied in one step, for example after "Select all".
    typeInto(field, '');
    expect(isListed()).toBe(false);
    typeInto(field, 'bak');
    expect(await screen.findByRole('option', { name: /Harbour Bakery/ })).toBeTruthy();
  });

  it('can be chosen several at a time, for a filter', async () => {
    const onChange = await open<string[]>([], (value, change) => (
      <PayeePicker label="Payees" multiple value={value} onChange={change} />
    ));
    fireEvent.click(option(/Northside Fuel/));
    expect(onChange).toHaveBeenCalledWith([testId(41)]);
    expect(screen.queryByRole('option', { name: 'No payee' })).toBeNull();
  });

  it('can offer "no payee"', async () => {
    const onChange = await open<string[]>([], (value, change) => (
      <PayeePicker label="Payees" multiple allowNone value={value} onChange={change} />
    ));
    expect(options()[0]).toBe('No payee');
    fireEvent.click(option('No payee'));
    expect(onChange).toHaveBeenCalledWith(['none']);
  });

  it('shows the first of thousands, those that are chosen before the others', async () => {
    const payees = Array.from({ length: 1200 }, (_, index) => ({
      id: testId(1000 + index),
      name: `Shop ${index}`,
      usageCount: 5,
      defaultCategoryId: null,
    }));
    const client = new QueryClient();
    renderWithReference(
      <Held initial={[testId(1900)]} onChange={() => {}}>
        {(value, change) => (
          <PayeePicker
            label="Payees"
            multiple
            offers={({ name }) => name !== 'Shop 0'}
            value={value}
            onChange={change}
          />
        )}
      </Held>,
      client,
    );
    act(() => client.setQueryData(referenceQueryOptions.queryKey, { ...testReference, payees }));
    fireEvent.click(screen.getByRole('combobox'));
    await screen.findByRole('listbox');
    expect(options()).toHaveLength(50);
    expect(options().slice(0, 2)).toEqual(['Shop 9005 times', 'Shop 15 times']);
    const note = () => screen.queryByText(/^The first 50/)?.textContent;
    expect(note()).toBe('The first 50 of 1,199. Search to find others.');

    // A row does not move away when it is chosen.
    fireEvent.click(option(/^Shop 3\b/));
    expect(options()[3]).toBe('Shop 35 times');
    search('shop 11');
    expect(options()).toHaveLength(50);
    expect(note()).toBe('The first 50 of 120. Search to find others.');
    search('shop 1199');
    expect(options()).toEqual(['Shop 11995 times']);
    expect(note()).toBeUndefined();
  });
});

interface Values {
  account: string | null;
  category: string | null;
  tags: string[];
  payee: string;
}
function RecordForm() {
  const { control, handleSubmit, formState } = useForm<Values>({
    defaultValues: { account: null, category: null, tags: [], payee: '' },
  });
  const rules = { validate: (value: string | string[] | null) => !!value?.length || 'Needed' };
  return (
    <form onSubmit={handleSubmit(() => {})}>
      <Controller
        control={control}
        name="account"
        rules={rules}
        render={({ field, fieldState }) => (
          <AccountPicker label="Account" {...field} aria-invalid={fieldState.invalid} />
        )}
      />
      <Controller
        control={control}
        name="category"
        rules={rules}
        render={({ field, fieldState }) => (
          <CategoryPicker label="Category" {...field} aria-invalid={fieldState.invalid} />
        )}
      />
      <Controller
        control={control}
        name="tags"
        rules={rules}
        render={({ field, fieldState }) => (
          <TagPicker label="Tags" {...field} aria-invalid={fieldState.invalid} />
        )}
      />
      <Controller
        control={control}
        name="payee"
        rules={rules}
        render={({ field, fieldState }) => (
          <PayeeInput aria-label="Payee" {...field} aria-invalid={fieldState.invalid} />
        )}
      />
      <output aria-label="Visited">{Object.keys(formState.touchedFields).join()}</output>
      <button type="submit">Save</button>
    </form>
  );
}

describe('in a react-hook-form Controller', () => {
  const picker = (name: RegExp) => screen.getByRole('combobox', { name });
  const visited = () => screen.getByLabelText('Visited');
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  it('marks what the form refuses and puts the focus on the first of them', async () => {
    renderWithReference(<RecordForm />);
    save();
    await waitFor(() => expect(document.activeElement).toBe(picker(/^Account/)));
    for (const name of [/^Account/, /^Category/, /^Tags/, /^Payee/]) {
      expect(picker(name).getAttribute('aria-invalid'), String(name)).toBe('true');
    }
    fireEvent.click(picker(/^Account/));
    fireEvent.click(await screen.findByRole('option', { name: 'Everyday' }));
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(picker(/^Account/).getAttribute('aria-invalid')).toBe('false');
    save();
    await waitFor(() => expect(document.activeElement).toBe(picker(/^Category/)));
  });

  it('counts a picker as visited once it is left, not while its list is open', async () => {
    renderWithReference(<RecordForm />);
    const button = picker(/^Account/);
    act(() => button.focus());
    fireEvent.click(button);
    await screen.findByRole('listbox');
    await waitFor(() => expect(document.activeElement).toBe(searchField()));
    expect(visited().textContent).toBe('');
    press('Escape');
    await waitFor(() => expect(document.activeElement).toBe(button));
    act(() => picker(/^Payee/).focus());
    expect(visited().textContent).toBe('account');
    act(() => picker(/^Tags/).focus());
    expect(visited().textContent).toBe('account,payee');
  });

  it('counts a picker as visited when its list is closed by a click elsewhere', async () => {
    renderWithReference(<RecordForm />);
    fireEvent.click(picker(/^Category/));
    await screen.findByRole('listbox');
    // A touch or click is only taken for one outside once the list has settled.
    await waitFor(() => {
      fireEvent.pointerDown(document.body);
      fireEvent.mouseDown(document.body);
      fireEvent.click(document.body);
      expect(screen.queryByRole('listbox')).toBeNull();
    });
    expect(visited().textContent).toBe('category');
  });
});

it('says so when there is nothing to choose from', async () => {
  const client = new QueryClient();
  renderWithReference(<PayeePicker label="Payee" value={null} onChange={() => {}} />, client);
  act(() => client.setQueryData(referenceQueryOptions.queryKey, { ...testReference, payees: [] }));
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

it('stays in use when a refresh of the lists fails', async () => {
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 400 }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithReference(
    <>
      <AccountPicker label="Account" value={testId(1)} onChange={() => {}} />
      <TagPicker label="Tags" value={[testId(30)]} onChange={() => {}} />
    </>,
    client,
  );
  await act(() => client.refetchQueries());
  expect(client.getQueryState(referenceQueryOptions.queryKey)?.status).toBe('error');
  expect(screen.queryByText(/could not load/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Remove Cottage' })).toBeTruthy();
  fireEvent.click(screen.getByRole('combobox', { name: 'Account: Everyday' }));
  expect(await screen.findByRole('option', { name: /Travel card/ })).toBeTruthy();
});

describe('A picker that takes the place of what was pressed', () => {
  it('starts open, and says when it closes after a choice or without one', async () => {
    const [onChange, onClose] = [vi.fn(), vi.fn()];
    const show = () =>
      renderWithReference(
        <CategoryPicker
          label="Category"
          value={testId(11)}
          onChange={onChange}
          onClose={onClose}
          defaultOpen
        />,
      );
    show();
    await screen.findByRole('listbox');
    fireEvent.click(option('Fuel'));
    expect(onChange).toHaveBeenCalledWith(testId(14));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    cleanup();
    show();
    await screen.findByRole('listbox');
    press('Escape');
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('names tags on its button instead of in chips', async () => {
    const onChange = await open<string[]>([testId(30)], (value, change) => (
      <TagPicker label="Tags" value={value} onChange={change} compact />
    ));
    expect(screen.queryByRole('button', { name: 'Remove Cottage' })).toBeNull();
    fireEvent.click(option('Work'));
    expect(onChange).toHaveBeenCalledWith([testId(30), testId(31)]);
    press('Escape');
    expect(await screen.findByRole('combobox', { name: 'Tags: Cottage, Work' })).toBeTruthy();
  });
});
