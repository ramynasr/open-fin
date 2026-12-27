import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { today } from '@/shared/dates';
import type { TransactionRow, TransferLink } from '@/shared/transactions';
import { Toaster } from '@/web/components/ui/sonner';
import { fetchData } from '@/web/lib/data-version';
import {
  browserAhead,
  letMessagesGo,
  renderWithReference,
  testId,
  typeInto,
  withRestore,
} from '@/web/lib/testing';
import { refusal, type SentRequest, stubServer, testRow } from './testing';
import { TransactionDialog } from './transaction-dialog';

let sent: SentRequest[];
beforeEach(() => {
  sent = stubServer(() => testRow(100));
});
afterEach(() => {
  toast.dismiss();
  cleanup();
  vi.unstubAllGlobals();
});
letMessagesGo();

function open(row?: TransactionRow, accountId?: string) {
  const onOpenChange = vi.fn();
  const props = { open: true, onOpenChange, row, accountId };
  renderWithReference(
    <>
      <TransactionDialog {...props} />
      <Toaster />
    </>,
  );
  return onOpenChange;
}

const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
// By label: while a list is open, only its field and the list have roles for screen readers.
const picker = (label: string) => screen.getByLabelText(new RegExp(`^${label}: `));
const toggle = (name: string) => screen.getByRole('switch', { name });
const isOn = (name: string) => toggle(name).getAttribute('aria-checked') === 'true';

async function choose(label: string, name: RegExp) {
  fireEvent.click(picker(label));
  fireEvent.click(await screen.findByRole('option', { name }));
}
async function changes() {
  await waitFor(() => expect(sent).toHaveLength(1));
  return sent[0];
}

it('adds money out by default, in the currency of the account', async () => {
  const onOpenChange = open(undefined, testId(3));
  expect(screen.getByText('USD')).toBeTruthy();
  type('Amount', '12.50');
  type('Notes', 'Cake');
  await choose('Account', /Everyday/);
  await waitFor(() => expect(screen.queryByText('USD')).toBeNull());
  expect(screen.getByText('CAD')).toBeTruthy();
  press('Add transaction');
  expect(await changes()).toEqual({
    method: 'POST',
    path: 'transactions',
    query: {},
    body: {
      date: today(),
      accountId: testId(1),
      amount: -1250,
      payeeName: null,
      categoryId: null,
      tagIds: [],
      notes: 'Cake',
      status: 'cleared',
      flag: null,
      excludeFromPlan: false,
      excludeFromReports: false,
    },
  });
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
});

it('says what is missing and sends nothing', async () => {
  open();
  press('Add transaction');
  expect(await screen.findByText('Enter an amount')).toBeTruthy();
  expect(screen.getByText('Choose an account')).toBeTruthy();
  expect(sent).toEqual([]);
});

it('keeps an income going in when another amount is typed over it', async () => {
  open(testRow(100, { amount: 268_400, categoryId: testId(16) }));
  expect(field('Amount').value).toBe('2,684.00');
  type('Amount', '2700');
  press('Save');
  expect(await changes()).toMatchObject({
    method: 'PATCH',
    path: `transactions/${testId(100)}`,
    body: { amount: 270_000 },
  });
});

it('sends only what was changed, and nothing when nothing was', async () => {
  const onOpenChange = open(testRow(100, { notes: 'old', tagIds: [testId(30)] }));
  press('Save');
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(sent).toEqual([]);
  type('Notes', '');
  press('Save');
  expect((await changes())?.body).toEqual({ notes: null });
});

it('cannot be changed while it is saved, and can be once that failed', async () => {
  const answer = Promise.withResolvers<object>();
  sent = stubServer(() => answer.promise);
  open(testRow(100));
  const isLocked = () => field('Notes').closest('fieldset')?.disabled ?? false;
  type('Notes', 'New');
  press('Save');
  await changes();
  await waitFor(() => expect(isLocked()).toBe(true));
  answer.resolve(refusal(422, 'x', 'Not like that'));
  await screen.findByText('Not like that');
  expect(isLocked()).toBe(false);
  expect(field('Notes').value).toBe('New');
});

it.each([
  [null, 'Blue', 'blue'],
  ['red', 'No flag', null],
] as const)('changes the flag from %s to %s', async (flag, name, sentFlag) => {
  open(testRow(100, { flag }));
  const select = screen.getByRole('combobox', { name: 'Flag' });
  expect(select.textContent).toContain(flag ? 'Red' : 'No flag');
  fireEvent.click(select);
  const option = await screen.findByRole('option', { name });
  act(() => option.focus());
  fireEvent.click(option);
  press('Save');
  expect((await changes())?.body).toEqual({ flag: sentFlag });
});

it('sends the tags that were added and taken away, and not the whole set', async () => {
  open(testRow(100, { tagIds: [testId(30)] }));
  await choose('Tags', /Cottage/);
  fireEvent.click(await screen.findByRole('option', { name: /Work/ }));
  press('Save');
  expect((await changes())?.body).toEqual({
    addTagIds: [testId(31)],
    removeTagIds: [testId(30)],
  });
});

it('saves other changes when stored text is longer than the form takes', async () => {
  open(testRow(100, { notes: ` ${'n'.repeat(2500)} `, payeeName: 'P'.repeat(300) }));
  type('Date', '2026-03-10');
  press('Save');
  expect((await changes())?.body).toEqual({ date: '2026-03-10' });
});

it('says when changed text is too long', async () => {
  open(testRow(100));
  type('Notes', 'n'.repeat(2500));
  press('Save');
  expect(await screen.findByText('Use at most 2000 characters')).toBeTruthy();
  expect(sent).toEqual([]);
});

it('starts again after saving, with the same account and date', async () => {
  const onOpenChange = open(undefined, testId(1));
  type('Date', '2026-03-04');
  type('Amount', '5');
  type('Notes', 'Tea');
  press('Save and add another');
  await changes();
  await waitFor(() => expect(field('Amount').value).toBe(''));
  expect(field('Notes').value).toBe('');
  expect(field('Date').value).toBe('2026-03-04');
  expect(picker('Account').textContent).toContain('Everyday');
  await waitFor(() => expect(document.activeElement).toBe(field('Payee')));
  expect(onOpenChange).not.toHaveBeenCalled();
});

it('fills in the usual category of a payee, until the owner chooses one', async () => {
  open(undefined, testId(1));
  act(() => typeInto(field('Payee'), 'harbour bakery'));
  expect(picker('Category').textContent).toContain('Groceries');
  // It was only the beginning of another name.
  act(() => typeInto(field('Payee'), 'harbour bakery two'));
  expect(picker('Category').textContent).toContain('Uncategorised');
  await choose('Category', /Fuel/);
  act(() => typeInto(field('Payee'), 'harbour bakery'));
  expect(picker('Category').textContent).toContain('Fuel');
});

it('leaves the exclusions alone when the category stays outside transfers', async () => {
  open(testRow(100, { excludeFromReports: true }));
  await choose('Category', /^Fuel/);
  press('Save');
  expect((await changes())?.body).toEqual({ categoryId: testId(14) });
});

it('drops only the exclusions that came with a transfer when it gets another category', async () => {
  const transfer = { categoryId: testId(17), excludeFromPlan: true, excludeFromReports: true };
  open(testRow(100, { ...transfer, derivedExclusions: ['excludeFromPlan'] }));
  await choose('Category', /^Fuel/);
  expect([isOn('Leave out of the plan'), isOn('Leave out of reports')]).toEqual([false, true]);
  press('Save');
  expect((await changes())?.body).toEqual({
    categoryId: testId(14),
    excludeFromPlan: false,
    excludeFromReports: true,
  });
});

it('leaves a transfer out of the totals, and brings it back with another category', async () => {
  open(testRow(100));
  await choose('Category', /^Transfers/);
  expect([isOn('Leave out of the plan'), isOn('Leave out of reports')]).toEqual([true, true]);
  await choose('Category', /^Fuel/);
  expect([isOn('Leave out of the plan'), isOn('Leave out of reports')]).toEqual([false, false]);
  await choose('Category', /^Transfers/);
  // The label, because happy-dom counts a click on the switch inside it twice.
  fireEvent.click(screen.getByText('Leave out of reports'));
  press('Save');
  expect((await changes())?.body).toEqual({
    categoryId: testId(17),
    excludeFromPlan: true,
    excludeFromReports: false,
  });
});

it('shows why the server refused', async () => {
  sent = stubServer(() => refusal(422, 'unprocessable', 'That category no longer exists'));
  const onOpenChange = open(testRow(100));
  type('Notes', 'x');
  press('Save');
  expect(await screen.findByText('That category no longer exists')).toBeTruthy();
  expect(onOpenChange).not.toHaveBeenCalled();
});

it('deletes at once and offers to undo it', async () => {
  sent = stubServer(({ method }) => (method === 'DELETE' ? null : testRow(100)));
  const onOpenChange = open(testRow(100));
  press('Delete');
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() =>
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `DELETE transactions/${testId(100)}`,
      `POST transactions/${testId(100)}/restore`,
    ]),
  );
});

it('deletes once for two presses in one moment, and keeps the focus when that failed', async () => {
  let answer = (_: object) => {};
  sent = stubServer(() => new Promise((resolve) => (answer = resolve)));
  open(testRow(100));
  const button = screen.getByRole('button', { name: 'Delete' });
  await waitFor(() => expect(document.activeElement).toBe(field('Payee')));
  button.focus();
  // In one task, so before anything is drawn.
  act(() => {
    button.click();
    button.click();
  });
  await waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('true'));
  expect(sent.map(({ method }) => method)).toEqual(['DELETE']);
  expect(document.activeElement).toBe(button);
  answer(refusal(500, 'internal', 'Something went wrong'));
  await waitFor(() => expect(button.getAttribute('aria-disabled')).not.toBe('true'));
  expect(document.activeElement).toBe(button);
  press('Delete');
  await waitFor(() => expect(sent).toHaveLength(2));
});

it('tries to undo again when that failed', async () => {
  let isOffline = true;
  sent = stubServer(({ method }) => {
    if (method === 'DELETE') return null;
    return isOffline ? refusal(500, 'internal', 'Something went wrong') : testRow(100);
  });
  open(testRow(100));
  press('Delete');
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(await screen.findByText('Something went wrong')).toBeTruthy();
  isOffline = false;
  press('Try again');
  await waitFor(() => expect(sent.map(({ method }) => method)).toEqual(['DELETE', 'POST', 'POST']));
  await waitFor(() => expect(screen.queryByText('Something went wrong')).toBeNull());
});

it('does not offer to try again when it was deleted for good since', async () => {
  sent = stubServer(({ method }) =>
    method === 'DELETE' ? null : refusal(404, 'not_found', 'No such transaction'),
  );
  open(testRow(100));
  press('Delete');
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(await screen.findByText('Nothing was left to restore')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

it('does not offer to try again in other records than it was deleted from', async () => {
  sent = stubServer(({ method }) => (method === 'DELETE' ? null : testRow(100)));
  const server = await withRestore();
  open(testRow(100));
  press('Delete');
  const undo = await screen.findByRole('button', { name: 'Undo' });
  server.restore();
  fireEvent.click(undo);
  expect(await screen.findByText(/^Other records were restored/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(server.changed).toEqual([]);
});

it('does not offer to try again when the undo is lost and other records are there by then', async () => {
  const gate = Promise.withResolvers<object>();
  sent = stubServer(({ method }) => (method === 'DELETE' ? null : gate.promise));
  const server = await withRestore();
  open(testRow(100));
  press('Delete');
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(sent).toHaveLength(2));
  server.restore();
  await fetchData('/api/health');
  gate.reject(new TypeError('Failed to fetch'));
  expect(await screen.findByText(/^Other records were restored/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

describe('the undo of deleting both sides of a transfer', () => {
  const transfer: TransferLink = {
    ...{ id: testId(200), transactionId: testId(110), partId: null, accountId: testId(3) },
    mirrorsAmount: true,
  };
  /** Deletes both sides, of which the server still has these. */
  async function deleteBoth(ids: string[]) {
    sent = stubServer(({ path }) =>
      path === 'transactions/bulk/delete'
        ? { ids, missing: 2 - ids.length, transferSides: 0 }
        : { changed: ids.length, unlinked: 0 },
    );
    const onOpenChange = open(testRow(100, { transfer }));
    press('Delete');
    fireEvent.click(await screen.findByRole('button', { name: 'Delete both sides' }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(sent[0]?.body).toEqual({ target: { kind: 'rows', ids: [testId(100), testId(110)] } });
  }

  it.each([
    ['both', [testId(100), testId(110)]],
    ['only the one that was still there', [testId(100)]],
  ])('brings back %s', async (_, ids) => {
    await deleteBoth(ids);
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(sent.at(-1)).toMatchObject({ path: 'transactions/bulk/restore', body: { ids } }),
    );
  });

  it('is not offered when neither was still there', async () => {
    await deleteBoth([]);
    expect(await screen.findByText('Nothing was left to delete')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });
});

it('says when a transfer comes back without its link', async () => {
  sent = stubServer(({ method }) =>
    method === 'DELETE' ? null : { ...testRow(100), unlinked: true },
  );
  open(testRow(100));
  press('Delete');
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(
    await screen.findByText(
      /Harbour Bakery is back, but no longer linked to its transfer: one of its sides has/,
    ),
  ).toBeTruthy();
});

it.each([
  ['the whole', 'Tags', { tagIds: [testId(99)] }],
  ['a part', 'Tags of part 1', { parts: [{ tagIds: [testId(99)] }, { tagIds: [] }] }],
])('waits with saving for a tag of %s that is still being made', async (_, label, body) => {
  const made = Promise.withResolvers<object>();
  sent = stubServer(({ path }) => (path === 'tags' ? made.promise : testRow(100)));
  open(undefined, testId(1));
  type('Amount', '9');
  if (label !== 'Tags') {
    press('Split into parts');
    type('Amount of part 1', '5');
    type('Amount of part 2', '4');
    press('Tags, notes and exclusions of part 1');
  }
  fireEvent.click(picker(label));
  type(`Search: ${label}`, 'Brand new');
  fireEvent.click(await screen.findByRole('option', { name: /Brand new/ }));
  const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Add transaction' });
  await waitFor(() => expect(save.disabled).toBe(true));
  fireEvent.submit(save.closest('form') as HTMLFormElement);
  await act(async () => {});
  const saved = () => sent.filter(({ path }) => path === 'transactions');
  expect(saved()).toEqual([]);
  await act(async () => made.resolve({ id: testId(99), name: 'Brand new' }));
  await waitFor(() => expect(save.disabled).toBe(false));
  press('Add transaction');
  await waitFor(() => expect(saved()).toHaveLength(1));
  expect(saved()[0]?.body).toMatchObject(body);
});

it('dates a new transaction on the day of the server, as a later one would not count yet', () => {
  browserAhead();
  open();
  expect(field('Date').value).toBe('2026-04-30');
});
