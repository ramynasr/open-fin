import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Filter } from '@/shared/filters';
import type { SavedFilter } from '@/shared/saved-filters';
import type { RegisterFilter } from '@/shared/transactions';
import { createQueryClient } from '@/web/lib/api';
import { Held, renderWithReference, testId } from '@/web/lib/testing';
import { PinnedFilters, SavedFilters } from './saved-filters';
import { refusal, type SentRequest, stubServer } from './testing';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const groceries: Filter = {
  categoryIds: [testId(11)],
  dates: { kind: 'recent', count: 1, unit: 'month' },
};
const list = (): SavedFilter[] => [
  { id: testId(50), name: 'Food', pinned: true, filter: groceries },
  { id: testId(51), name: 'Odd one', pinned: false, filter: null },
];

function setUp(
  initial: RegisterFilter,
  saved: SavedFilter[],
  answer: (request: SentRequest) => object | null = () => null,
) {
  const sent = stubServer(answer, saved);
  const applied: RegisterFilter[] = [];
  renderWithReference(
    <Held initial={initial} onChange={(filter) => applied.push(filter)}>
      {(value, onApply) => (
        <>
          <PinnedFilters value={value} onApply={onApply} />
          <SavedFilters value={value} onApply={onApply} />
        </>
      )}
    </Held>,
    createQueryClient(),
  );
  return { sent, applied };
}
const openMenu = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Saved' }));
  return screen.findByRole('menu');
};
const isOff = (item: HTMLElement) => item.getAttribute('aria-disabled') === 'true';

it('applies a filter from the menu or its pin, and marks the one in force', async () => {
  const { applied } = setUp({ flagged: true }, list());
  const pin = await screen.findByRole('button', { name: 'Food' });
  expect(pin.getAttribute('aria-current')).toBeNull();
  fireEvent.click(pin);
  expect(applied).toEqual([groceries]);
  expect(pin.getAttribute('aria-current')).toBe('true');
  const menu = await openMenu();
  expect(isOff(within(menu).getByRole('menuitem', { name: /^Odd one/ }))).toBe(true);
  fireEvent.click(within(menu).getByRole('menuitem', { name: /^Food/ }));
  expect(applied).toEqual([groceries, groceries]);
});

it('saves the filter in force under a name, and says when that is taken', async () => {
  const saved: SavedFilter[] = [];
  const { sent } = setUp(groceries, saved, ({ body }) => {
    const { name, pinned } = body as SavedFilter;
    if (name === 'Food') return refusal(409, 'name_taken', '“Food” already exists');
    saved.push({ id: testId(60), name, pinned, filter: groceries });
    return { id: testId(60) };
  });
  const menu = await openMenu();
  expect(within(menu).getByText('Nothing saved yet')).toBeTruthy();
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Save this filter…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Save this filter' });
  expect(within(dialog).getByText('category:Groceries date:this-month')).toBeTruthy();
  const save = () => fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  save();
  expect(await within(dialog).findByText('Enter a name')).toBeTruthy();
  const name = within(dialog).getByLabelText('Name');
  fireEvent.change(name, { target: { value: 'Food' } });
  save();
  expect(await within(dialog).findByText('“Food” already exists')).toBeTruthy();
  fireEvent.change(name, { target: { value: 'Monthly food' } });
  fireEvent.click(within(dialog).getByText('Pin it above the list'));
  save();
  expect(await screen.findByRole('button', { name: 'Monthly food' })).toBeTruthy();
  expect(sent.at(-1)).toMatchObject({
    path: 'transactions/saved',
    method: 'POST',
    body: { name: 'Monthly food', pinned: true, filter: groceries },
  });
});

it('does not save a filter that finds everything', async () => {
  setUp({}, list());
  await screen.findByRole('button', { name: 'Food' });
  const menu = await openMenu();
  expect(isOff(within(menu).getByRole('menuitem', { name: 'Save this filter…' }))).toBe(true);
});

it('unpins, replaces, renames and deletes, also one that cannot be read', async () => {
  const { sent } = setUp({ flagged: true }, list());
  await screen.findByRole('button', { name: 'Food' });
  const menu = await openMenu();
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Manage saved filters…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Saved filters' });
  expect(within(dialog).getByText('category:Groceries date:this-month')).toBeTruthy();
  expect(within(dialog).getByText(/can no longer be read/)).toBeTruthy();
  const act = async (name: string, action: string) => {
    fireEvent.click(within(dialog).getByRole('button', { name: `Actions for ${name}` }));
    fireEvent.click(await screen.findByRole('menuitem', { name: action }));
  };
  const last = () => {
    const { method, path, body } = sent.at(-1) as SentRequest;
    return [method, path.replace('transactions/saved/', ''), body];
  };

  await act('Food', 'Unpin');
  await waitFor(() => expect(last()).toEqual(['PATCH', testId(50), { pinned: false }]));
  await act('Odd one', 'Replace with the current filter');
  await waitFor(() => expect(last()).toEqual(['PATCH', testId(51), { filter: { flagged: true } }]));

  await act('Odd one', 'Rename…');
  const rename = await screen.findByRole('dialog', { name: 'Rename the filter' });
  const name = within(rename).getByLabelText<HTMLInputElement>('Name');
  expect(name.value).toBe('Odd one');
  fireEvent.change(name, { target: { value: 'Even one' } });
  fireEvent.click(within(rename).getByRole('button', { name: 'Save' }));
  const renamed = { name: 'Even one', pinned: false };
  await waitFor(() => expect(last()).toEqual(['PATCH', testId(51), renamed]));

  await act('Food', 'Delete…');
  const confirm = await screen.findByRole('alertdialog', { name: 'Delete Food?' });
  fireEvent.click(within(confirm).getByRole('button', { name: 'Delete filter' }));
  await waitFor(() => expect(last()).toEqual(['DELETE', testId(50), undefined]));
});

it('saves what is left to review as part of the filter, and says so', async () => {
  const view = 'review' as const;
  const saved = [{ id: testId(52), name: 'To do', pinned: true, filter: { ...groceries, view } }];
  const { applied } = setUp({ view }, saved);
  const pin = await screen.findByRole('button', { name: 'To do' });
  expect(pin.getAttribute('aria-current')).toBeNull();
  fireEvent.click(within(await openMenu()).getByRole('menuitem', { name: 'Save this filter…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Save this filter' });
  expect(within(dialog).getByText('Finds').textContent).toBe('Finds To review');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  fireEvent.click(pin);
  expect(applied).toEqual([{ ...groceries, view }]);
  expect(pin.getAttribute('aria-current')).toBe('true');
});
