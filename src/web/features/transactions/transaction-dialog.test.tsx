import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { today } from '@/shared/dates';
import type { TransactionRow } from '@/shared/transactions';
import { Toaster } from '@/web/components/ui/sonner';
import { renderWithReference, testId, typeInto } from '@/web/lib/testing';
import { refusal, type SentRequest, stubServer, testRow } from './testing';
import { TransactionDialog } from './transaction-dialog';

let sent: SentRequest[];
beforeEach(() => {
  sent = stubServer(() => testRow(100));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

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

it('shows the parts of a split, and edits what belongs to the whole', async () => {
  const part = { ...testRow(0), derivedExclusions: undefined, notes: null };
  open(
    testRow(100, {
      amount: -900,
      categoryId: null,
      parts: [
        { ...part, id: testId(101), amount: -600, categoryId: testId(11), notes: 'Bread' },
        { ...part, id: testId(102), amount: -300, categoryId: testId(14) },
      ],
    }),
  );
  const parts = within(screen.getByRole('list', { name: 'Parts' }));
  expect(parts.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
    expect.stringMatching(/Groceries.*Bread.*6\.00/),
    expect.stringMatching(/Fuel.*3\.00/),
  ]);
  expect(screen.queryByRole('combobox', { name: /^Category: / })).toBeNull();
  expect(field('Amount').readOnly).toBe(true);
  type('Notes', 'Big shop');
  press('Save');
  expect((await changes())?.body).toEqual({ notes: 'Big shop' });
});

it('locks what a linked transfer shares with its other side', () => {
  const transfer = {
    id: testId(200),
    transactionId: testId(101),
    partId: null,
    accountId: testId(2),
  };
  open(testRow(100, { transfer }));
  expect(field('Amount').readOnly).toBe(true);
  expect(field('Date').readOnly).toBe(true);
  expect(picker('Account').hasAttribute('disabled')).toBe(true);
  expect(screen.getByText(/linked.*Old savings/i)).toBeTruthy();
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
