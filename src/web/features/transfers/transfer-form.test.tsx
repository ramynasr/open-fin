import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Toaster, toast } from 'sonner';
import { afterEach, expect, it, vi } from 'vitest';
import type { TransactionRow, TransferLink } from '@/shared/transactions';
import type { TransferCandidate } from '@/shared/transfers';
import { createQueryClient } from '@/web/lib/api';
import { referenceQueryOptions } from '@/web/lib/reference';
import { renderWithReference, testId, testReference, withRestore } from '@/web/lib/testing';
import { refusal, type SentRequest, stubServer, testPart, testRow } from '../transactions/testing';
import { TransactionDialog } from '../transactions/transaction-dialog';

afterEach(() => {
  toast.dismiss();
  cleanup();
  vi.unstubAllGlobals();
});

const [everyday, dollars, rainy, transfers] = [testId(1), testId(3), testId(4), testId(17)];
const [store, payment] = [testId(5), testId(19)];
const [first] = testReference.accounts;
const generic = testReference.categories.find(({ id }) => id === transfers);
if (!first || !generic) throw new Error('There are no accounts or no transfers');
const reference = {
  ...testReference,
  accounts: [
    ...testReference.accounts,
    { ...first, id: rainy, name: 'Rainy day' },
    { ...first, id: store, name: 'Store card', kind: 'credit' as const },
  ],
  categories: [
    ...testReference.categories,
    {
      ...generic,
      id: payment,
      name: 'Card payment',
      parentId: transfers,
      systemKey: 'card_payment' as const,
    },
  ],
  payees: [{ id: testId(42), name: 'Moved', usageCount: 3, defaultCategoryId: transfers }],
};

type Candidates = Partial<TransferCandidate>[] | Promise<Partial<TransferCandidate>[]>;

/** Opens the editor. `candidates` are what is in the other account already. */
function open(
  row?: TransactionRow,
  candidates: Candidates | ((request: SentRequest) => Candidates) = [],
  answer: (request: SentRequest) => object | null = ({ method }) =>
    method === 'DELETE' ? null : testRow(100),
) {
  const sent = stubServer((request) =>
    request.path !== 'transfers/candidates'
      ? answer(request)
      : typeof candidates === 'function'
        ? candidates(request)
        : candidates,
  );
  const client = createQueryClient();
  const [onOpenChange, onOpen] = [vi.fn(), vi.fn()];
  const { unmount } = renderWithReference(
    <TransactionDialog
      open
      onOpenChange={onOpenChange}
      onOpen={onOpen}
      row={row}
      accountId={everyday}
    />,
    client,
  );
  act(() => void client.setQueryData(referenceQueryOptions.queryKey, reference));
  return {
    leave: unmount,
    onOpenChange,
    onOpen,
    changes: () => sent.filter(({ method }) => method !== 'GET'),
    asked: () => sent.filter(({ path }) => path === 'transfers/candidates'),
  };
}
const side = (number: number, rest: Partial<TransferCandidate> = {}): TransferCandidate => ({
  id: testId(number),
  transactionId: testId(number),
  accountId: rainy,
  date: '2026-03-06',
  amount: 1250,
  name: 'Online Transfer',
  categoryId: null,
  isRejected: false,
  ...rest,
});

const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const picker = (label: string) => screen.getByLabelText(new RegExp(`^${label}: `));
async function choose(label: string, name: RegExp) {
  fireEvent.click(picker(label));
  fireEvent.click(await screen.findByRole('option', { name }));
}

it('adds a transfer with its other side', async () => {
  const { changes } = open();
  type('Amount', '40');
  press('Transfer to another account');
  await waitFor(() => expect(document.activeElement).toBe(picker('Transfer to')));
  expect(picker('Category').textContent).toContain('Transfers');
  await choose('Transfer to', /^Rainy day/);
  expect(await screen.findByText(/Adds the other side to Rainy day/)).toBeTruthy();
  press('Add transaction');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toMatchObject({
    amount: -4000,
    categoryId: transfers,
    excludeFromPlan: true,
    transfer: { accountId: rainy },
  });
});

it('says where money that comes in is from, and forgets it with another category', async () => {
  const { changes } = open(testRow(100, { amount: 700 }));
  press('Transfer from another account');
  await choose('Transfer from', /^Rainy day/);
  await choose('Category', /^Groceries/);
  expect(screen.queryByLabelText(/^Transfer from: /)).toBeNull();
  type('Notes', 'x');
  press('Save');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toEqual({ notes: 'x' });
});

it('is a transfer without another side when no account is chosen', async () => {
  const { changes } = open(testRow(100));
  press('Transfer to another account');
  await choose('Transfer to', /^Rainy day/);
  press('Leave out the account');
  press('Save');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).not.toHaveProperty('transfer');
});

it('links what is there already, unless the owner says it is another one', async () => {
  const { changes, asked } = open(testRow(100), [side(300), side(301, { date: '2026-03-25' })]);
  press('Transfer to another account');
  await choose('Transfer to', /^Rainy day/);
  const group = within(await screen.findByRole('group', { name: /already in Rainy day/ }));
  const radio = (name: RegExp) => group.getByRole<HTMLInputElement>('radio', { name });
  expect(asked()[0]?.query).toMatchObject({ accountId: rainy, amount: '-1250' });
  // The same amount a day later is most likely the other side.
  expect(radio(/Mar 6/).checked).toBe(true);
  fireEvent.click(radio(/add it/));
  expect(screen.getByText(/Adds the other side/)).toBeTruthy();
  fireEvent.click(radio(/Mar 25/));
  press('Save');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toMatchObject({ transfer: { lineId: testId(301) } });
});

it('adds one when what is there is long before or after', async () => {
  const { changes } = open(testRow(100), [side(301, { date: '2026-03-25' })]);
  press('Transfer to another account');
  await choose('Transfer to', /^Rainy day/);
  press('Save');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toMatchObject({ transfer: { accountId: rainy } });
});

it('asks for the amount in another currency, and explains that it is independent', async () => {
  const { changes } = open(testRow(100));
  press('Transfer to another account');
  await choose('Transfer to', /^Travel card/);
  expect(screen.getByText(/a change to one never changes the other/)).toBeTruthy();
  expect(screen.queryByText(/both change together/)).toBeNull();
  press('Save');
  expect(await screen.findByText('Enter an amount')).toBeTruthy();
  expect(document.activeElement).toBe(field('Amount in USD'));
  // Again, when it is pressed again.
  field('Notes').focus();
  press('Save');
  await waitFor(() => expect(document.activeElement).toBe(field('Amount in USD')));
  expect(changes()).toEqual([]);
  type('Amount in USD', '9.10');
  press('Save');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toMatchObject({ transfer: { accountId: dollars, amount: 910 } });
});

it('does not link a transaction that it did not show yet', async () => {
  let answer = (_: TransferCandidate[]) => {};
  const slow = new Promise<TransferCandidate[]>((resolve) => {
    answer = resolve;
  });
  const { changes } = open(testRow(100), slow);
  press('Transfer to another account');
  await choose('Transfer to', /^Rainy day/);
  expect(screen.getByText('Looking for the other side in Rainy day…')).toBeTruthy();
  expect(screen.queryByText(/Adds the other side/)).toBeNull();
  // The list gives the focus back as it closes.
  await waitFor(() => expect(document.activeElement).toBe(picker('Transfer to')));
  press('Save');
  await act(async () => answer([side(300)]));
  expect(await screen.findByText(/This is there already/)).toBeTruthy();
  const radio = screen.getByRole<HTMLInputElement>('radio', { name: /Mar 6/ });
  await waitFor(() => expect(document.activeElement).toBe(radio));
  expect(radio.checked).toBe(true);
  expect(changes()).toEqual([]);
  press('Save');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toMatchObject({ transfer: { lineId: testId(300) } });
});

it('saves at once when a slow answer brings nothing to link', async () => {
  let answer = (_: TransferCandidate[]) => {};
  const slow = new Promise<TransferCandidate[]>((resolve) => {
    answer = resolve;
  });
  const { changes } = open(testRow(100), slow);
  press('Transfer to another account');
  await choose('Transfer to', /^Rainy day/);
  press('Save');
  await act(async () => answer([]));
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toMatchObject({ transfer: { accountId: rainy } });
});

/** Answers at once until it is told to wait, and then when `answer` is called. */
function slowly(found: TransferCandidate[] = []) {
  let gate: PromiseWithResolvers<void> | undefined;
  return {
    async candidates() {
      await gate?.promise;
      return found;
    },
    wait() {
      gate = Promise.withResolvers();
    },
    answer: () => act(async () => gate?.resolve()),
  };
}

const closing = { name: 'Cancel' };
it.each([
  ['a new transaction', undefined],
  ['an edit', testRow(100)],
  ['a split', testRow(100, { categoryId: null, parts: [testPart(101), testPart(102)] })],
])('can be discarded before %s is saved, but not once it is on its way', async (_, row) => {
  const lookup = slowly();
  const saving = Promise.withResolvers<object>();
  const { changes, onOpenChange } = open(row, lookup.candidates, () => saving.promise);
  if (row?.parts.length) {
    type('Amount', '2');
    await choose('Category of part 2', /^Transfers/);
    await choose('Transfer to of part 2', /^Rainy day/);
  } else {
    type('Amount', '12.34');
    press('Transfer to another account');
    await choose('Transfer to', /^Rainy day/);
  }
  // It has answered once already, so the form knows what it will do.
  await screen.findByText(/Adds the other side/);
  lookup.wait();
  press(row ? 'Save' : 'Add transaction');
  const cancel = await screen.findByRole<HTMLButtonElement>('button', closing);
  const cannotLeave = () => {
    expect(cancel.disabled).toBe(true);
    fireEvent.click(cancel);
    fireEvent.keyDown(field('Notes'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
  };
  cannotLeave();
  expect(changes()).toEqual([]);
  await lookup.answer();
  await waitFor(() => expect(changes()).toHaveLength(1));
  cannotLeave();
  await act(async () => saving.resolve(testRow(100)));
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(changes()).toHaveLength(1);
});

it('writes nothing after the changes are discarded', async () => {
  const lookup = slowly([side(300)]);
  lookup.wait();
  const { changes, onOpenChange } = open(testRow(100), lookup.candidates);
  press('Transfer to another account');
  await choose('Transfer to', /^Rainy day/);
  // Another line than the form showed, so nothing is saved and it can be left again.
  press('Save');
  await lookup.answer();
  await screen.findByText(/This is there already/);
  fireEvent.click(await screen.findByRole('button', closing));
  fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
  expect(onOpenChange).toHaveBeenCalledWith(false);
  await act(async () => {});
  expect(changes()).toEqual([]);
});

it.each([
  ['the first time', false],
  ['again', true],
])(
  'saves nothing when the form changes while it looks for the other side %s',
  async (_, isAgain) => {
    const lookup = slowly();
    if (!isAgain) lookup.wait();
    const { changes } = open(testRow(100), lookup.candidates);
    render(<Toaster />);
    press('Transfer to another account');
    await choose('Transfer to', /^Rainy day/);
    if (isAgain) {
      await screen.findByText(/Adds the other side/);
      lookup.wait();
    }
    press('Save');
    type('Amount', '71.50');
    await lookup.answer();
    const message = await screen.findByText(/changed while it was being saved|CancelledError/);
    expect(message.textContent).not.toContain('CancelledError');
    expect(changes()).toEqual([]);
    press('Save');
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]?.body).toMatchObject({ amount: -7150, transfer: { accountId: rainy } });
  },
);

it('says what was not saved to someone who has left the page', async () => {
  const lookup = slowly([side(300)]);
  lookup.wait();
  const { changes, leave } = open(testRow(100), lookup.candidates);
  render(<Toaster />);
  press('Transfer to another account');
  await choose('Transfer to', /^Rainy day/);
  press('Save');
  leave();
  await lookup.answer();
  expect(
    await screen.findByText(/^Harbour Bakery is not saved\. .* in Rainy day already/),
  ).toBeTruthy();
  expect(changes()).toEqual([]);
  cleanup();

  // It can also be the server that says no.
  const answer = Promise.withResolvers<object>();
  const refused = open(testRow(100), [], () => answer.promise);
  render(<Toaster />);
  type('Notes', 'x');
  press('Save');
  await waitFor(() => expect(refused.changes()).toHaveLength(1));
  refused.leave();
  await act(async () => answer.resolve(refusal(422, 'x', 'That account no longer exists')));
  const text = 'Harbour Bakery is not saved. That account no longer exists';
  expect(await screen.findByText(text)).toBeTruthy();
});

it('moves the focus once for each error, and not when the choices come back', async () => {
  const lookup = slowly([side(300)]);
  lookup.wait();
  const { changes } = open(testRow(100), lookup.candidates);
  press('Transfer to another account');
  await choose('Transfer to', /^Rainy day/);
  await waitFor(() => expect(document.activeElement).toBe(picker('Transfer to')));
  press('Save');
  await lookup.answer();
  await screen.findByText(/This is there already/);
  const radio = () => screen.getByRole<HTMLInputElement>('radio', { name: /Mar 6/ });
  await waitFor(() => expect(document.activeElement).toBe(radio()));
  for (const [name, value] of [
    ['Amount', '71'],
    ['Amount', '71.50'],
    ['Date', '2026-03-10'],
  ] as const) {
    field(name).focus();
    type(name, value);
    await waitFor(() => expect(radio()).toBeTruthy());
    await act(async () => {});
    expect(document.activeElement).toBe(field(name));
    // It was about the line before.
    expect(screen.queryByText(/This is there already/)).toBeNull();
    expect(screen.queryByText(/no longer free/)).toBeNull();
  }
  expect(changes()).toEqual([]);
});

it('does not propose an equal figure in another currency', async () => {
  const { changes } = open(testRow(100, { amount: -7000 }), [
    side(300, { accountId: dollars, amount: 7000, name: 'Refund' }),
  ]);
  press('Transfer to another account');
  await choose('Transfer to', /^Travel card/);
  const add = await screen.findByRole<HTMLInputElement>('radio', { name: /add it/ });
  expect(add.checked).toBe(true);
  type('Amount in USD', '51.20');
  press('Save');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toMatchObject({ transfer: { accountId: dollars, amount: 5120 } });
});

it('gives a line to one part of a split only', async () => {
  const equal = { amount: -1250, categoryId: transfers };
  const parts = [testPart(101, equal), testPart(102, equal), testPart(103, equal)];
  const row = testRow(100, { amount: -3750, categoryId: null, parts });
  const { changes } = open(row, [side(300), side(301, { date: '2026-03-07' })]);
  const partOf = (number: number) =>
    within(screen.getByRole('listitem', { name: `Part ${number}` }));
  for (const number of [1, 2, 3]) await choose(`Transfer to of part ${number}`, /^Rainy day/);
  const radio = (number: number, name: RegExp) =>
    partOf(number).findByRole<HTMLInputElement>('radio', { name });
  expect((await radio(1, /Mar 6/)).checked).toBe(true);
  expect((await radio(2, /Mar 7/)).checked).toBe(true);
  expect((await radio(3, /add it/)).checked).toBe(true);
  // One that was only proposed can be chosen for another, and is gone from the rest then.
  fireEvent.click(await radio(3, /Mar 6/));
  expect((await radio(1, /Mar 7/)).checked).toBe(true);
  expect((await radio(2, /add it/)).checked).toBe(true);
  expect(partOf(1).queryByRole('radio', { name: /Mar 6/ })).toBeNull();
  // What one gives up is there for the others.
  fireEvent.click(await radio(1, /add it/));
  expect((await radio(2, /Mar 7/)).checked).toBe(true);
  press('Save');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toMatchObject({
    parts: [
      { transfer: { accountId: rainy } },
      { transfer: { lineId: testId(301) } },
      { transfer: { lineId: testId(300) } },
    ],
  });
});

it('keeps the account that was chosen when the payee is corrected', async () => {
  const { changes } = open();
  await waitFor(() => {
    type('Payee', 'Move');
    type('Payee', 'Moved');
    expect(picker('Category').textContent).toContain('Transfers');
  });
  type('Amount', '40');
  await choose('Transfer to', /^Rainy day/);
  type('Payee', 'Moved to savings');
  expect(picker('Transfer to').textContent).toContain('Rainy day');
  press('Add transaction');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toMatchObject({
    payeeName: 'Moved to savings',
    categoryId: transfers,
    transfer: { accountId: rainy },
  });
});

it('does not propose what was unlinked or turned down before', async () => {
  const { changes, asked } = open(testRow(100), [side(300, { isRejected: true })]);
  press('Transfer to another account');
  await choose('Transfer to', /^Rainy day/);
  const add = await screen.findByRole<HTMLInputElement>('radio', { name: /add it/ });
  expect(asked()[0]?.query).toMatchObject({ lineId: testId(100) });
  expect(add.checked).toBe(true);
  // The owner may change their mind.
  fireEvent.click(screen.getByRole('radio', { name: /Mar 6/ }));
  press('Save');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toMatchObject({ transfer: { lineId: testId(300) } });
});

it('is a card payment when the money goes to a card, until another category is chosen', async () => {
  const { changes } = open(testRow(100));
  press('Transfer to another account');
  await choose('Transfer to', /^Store card/);
  await waitFor(() => expect(picker('Category').textContent).toContain('Card payment'));
  await choose('Transfer to', /^Rainy day/);
  await waitFor(() => expect(picker('Category').textContent).toContain('Transfers'));
  await choose('Transfer to', /^Store card/);
  await waitFor(() => expect(picker('Category').textContent).toContain('Card payment'));
  press('Save');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toMatchObject({ categoryId: payment, transfer: { accountId: store } });
  cleanup();

  const parts = [testPart(101, { amount: -1000 }), testPart(102, { amount: -250 })];
  const split = open(testRow(100, { categoryId: null, parts }));
  await choose('Category of part 2', /^Transfers/);
  await choose('Transfer to of part 2', /^Store card/);
  await waitFor(() => expect(picker('Category of part 2').textContent).toContain('Card payment'));
  await choose('Category of part 2', /^Transfers/);
  press('Save');
  await waitFor(() => expect(split.changes()).toHaveLength(1));
  expect(split.changes()[0]?.body).toMatchObject({
    parts: [{ id: testId(101) }, { categoryId: transfers, transfer: { accountId: store } }],
  });
});

it('keeps the account that was chosen while it is split and made whole again', async () => {
  const { changes } = open(testRow(100));
  press('Transfer to another account');
  await choose('Transfer to', /^Rainy day/);
  press('Split into parts');
  expect(picker('Transfer to of part 1').textContent).toContain('Rainy day');
  press('Remove the split');
  expect(picker('Transfer to').textContent).toContain('Rainy day');
  press('Save');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toMatchObject({ transfer: { accountId: rainy } });
});

it('gives the other side the opposite direction, also when this one turns last', async () => {
  const { changes } = open();
  const turn = () =>
    fireEvent.click(screen.getAllByRole('button', { name: /^Money / })[0] as HTMLElement);
  turn();
  press('Transfer from another account');
  await choose('Transfer from', /^Travel card/);
  type('Amount', '12.50');
  type('Amount in USD', '9.10');
  turn();
  expect(picker('Transfer to')).toBeTruthy();
  press('Add transaction');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toMatchObject({
    amount: -1250,
    transfer: { accountId: dollars, amount: 910 },
  });
  cleanup();
  const incoming = open(testRow(100, { amount: 1250 }));
  press('Transfer from another account');
  await choose('Transfer from', /^Travel card/);
  type('Amount in USD', '9.10');
  press('Save');
  await waitFor(() => expect(incoming.changes()).toHaveLength(1));
  expect(incoming.changes()[0]?.body).toMatchObject({ transfer: { amount: -910 } });
});

it('links a stored part of a split when nothing else about it changes', async () => {
  const parts = [
    testPart(101, { amount: -1000, categoryId: transfers }),
    testPart(102, { amount: -250 }),
  ];
  const { changes } = open(testRow(100, { categoryId: null, parts }));
  await choose('Transfer to of part 1', /^Rainy day/);
  press('Save');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toMatchObject({
    amountBefore: -1250,
    parts: [{ id: testId(101), transfer: { accountId: rainy } }, { id: testId(102) }],
  });
});

const link: TransferLink = {
  id: testId(200),
  transactionId: testId(101),
  partId: null,
  accountId: testId(4),
  mirrorsAmount: true,
};

it('changes both sides of a linked transfer, and says so', async () => {
  const { changes, onOpen } = open(testRow(100, { categoryId: transfers, transfer: link }));
  expect(
    await screen.findByText(/^Linked to the transfer in Rainy day.*changes both sides/),
  ).toBeTruthy();
  expect(picker('Account').hasAttribute('disabled')).toBe(true);
  press('Open the other side');
  expect(onOpen).toHaveBeenCalledWith(testId(101), expect.any(Function));
  type('Amount', '13');
  // Going there would lose the change.
  press('Open the other side');
  expect(onOpen).toHaveBeenCalledTimes(1);
  press('Save');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toEqual({ amount: -1300 });
});

it('says which amounts do not follow', async () => {
  const free = { ...link, mirrorsAmount: false };
  open(testRow(100, { transfer: { ...free, accountId: dollars, partId: testId(102) } }));
  expect(await screen.findByText(/two currencies, so each keeps its own/)).toBeTruthy();
  expect(field('Amount').readOnly).toBe(false);
  cleanup();
  // The account got this currency after the two were linked.
  open(testRow(100, { transfer: free }));
  expect(await screen.findByText(/not the same, so each keeps its own/)).toBeTruthy();
  cleanup();
  open(testRow(100, { transfer: { ...link, partId: testId(102) } }));
  expect(await screen.findByText(/a part of a split, so change the amount there/)).toBeTruthy();
  expect(field('Amount').readOnly).toBe(true);
});

it('unlinks at once, and then both sides are free', async () => {
  const { changes } = open(testRow(100, { categoryId: transfers, transfer: link }), [], () => null);
  press('Unlink');
  await waitFor(() => expect(screen.queryByText(/^Linked to/)).toBeNull());
  expect(changes()).toMatchObject([{ method: 'DELETE', path: `transfers/${link.id}` }]);
  expect(picker('Account').hasAttribute('disabled')).toBe(false);
  expect(picker('Transfer to')).toBeTruthy();
});

it('asks whether the other side is deleted as well', async () => {
  const row = testRow(100, { transfer: link });
  const { changes, onOpenChange } = open(row, [], () => ({ ids: [], missing: 0 }));
  press('Delete');
  const dialog = within(await screen.findByRole('alertdialog'));
  expect(dialog.getByText(/linked to a transfer in Rainy day/)).toBeTruthy();
  expect(changes()).toEqual([]);
  fireEvent.click(dialog.getByRole('button', { name: 'Delete both sides' }));
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(changes()).toMatchObject([
    {
      path: 'transactions/bulk/delete',
      body: { target: { kind: 'rows', ids: [testId(100), testId(101)] } },
    },
  ]);
});

it('deletes one side without a question when the other is in a split', async () => {
  const row = testRow(100, { transfer: { ...link, partId: testId(102) } });
  const { changes } = open(row, [], () => null);
  render(<Toaster />);
  press('Delete');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  // Not asked, but told.
  expect(await screen.findByText(/a part of a split, and stays/)).toBeTruthy();
  expect(changes()[0]).toMatchObject({ method: 'DELETE', path: `transactions/${testId(100)}` });
});

it('gives a part of a split its other side', async () => {
  const parts = [testPart(101, { amount: -1000 }), testPart(102, { amount: -250 })];
  const { changes } = open(testRow(100, { categoryId: null, parts }));
  await choose('Category of part 2', /^Transfers/);
  await choose('Transfer to of part 2', /^Rainy day/);
  press('Save');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toMatchObject({
    parts: [
      { id: testId(101), amount: -1000 },
      { id: testId(102), categoryId: transfers, transfer: { accountId: rainy } },
    ],
  });
});

it('can be made whole once its part is unlinked', async () => {
  const parts = [
    testPart(101, { amount: -1000, categoryId: transfers, transfer: link }),
    testPart(102, { amount: -250 }),
  ];
  open(testRow(100, { categoryId: null, parts }), [], () => null);
  const remove = screen.getByRole<HTMLButtonElement>('button', { name: 'Remove the split' });
  expect(remove.disabled).toBe(true);
  press('Unlink of part 1');
  await waitFor(() => expect(remove.disabled).toBe(false));
});

it.each([
  ['a new transaction', 'as it asks', 'Add transaction', undefined],
  ['a new transaction', 'as it reads the answer', 'Add transaction', undefined],
  ['an edit', 'as it asks', 'Save', testRow(100)],
  ['an edit', 'as it reads the answer', 'Save', testRow(100)],
])(
  'keeps %s out of the records that a restore brings %s about the other side',
  async (_, moment, button, row) => {
    // A refused lookup is said in a message, a refused change in the form.
    render(<Toaster />);
    let restore = () => {};
    const { asked } = open(row, () => {
      restore();
      return [];
    });
    const server = await withRestore();
    type('Amount', '40');
    press('Transfer to another account');
    await choose('Transfer to', /^Rainy day/);
    await screen.findByText(/Adds the other side to Rainy day/);
    const before = asked().length;
    if (moment === 'as it asks') restore = server.restore;
    else server.restoreWhileReading('/api/transfers/candidates');
    press(button);
    expect(await screen.findByText(/^Other records were restored/)).toBeTruthy();
    expect(asked().length).toBeGreaterThan(before);
    expect(server.changed).toEqual([]);
  },
);
