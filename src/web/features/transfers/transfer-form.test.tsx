import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { TransactionRow, TransferLink } from '@/shared/transactions';
import type { TransferSide } from '@/shared/transfers';
import { createQueryClient } from '@/web/lib/api';
import { referenceQueryOptions } from '@/web/lib/reference';
import { renderWithReference, testId, testReference } from '@/web/lib/testing';
import { type SentRequest, stubServer, testPart, testRow } from '../transactions/testing';
import { TransactionDialog } from '../transactions/transaction-dialog';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const [everyday, dollars, rainy, transfers] = [testId(1), testId(3), testId(4), testId(17)];
const [first] = testReference.accounts;
if (!first) throw new Error('There are no accounts');
const reference = {
  ...testReference,
  accounts: [...testReference.accounts, { ...first, id: rainy, name: 'Rainy day' }],
};

/** Opens the editor. `candidates` are what is in the other account already. */
function open(
  row?: TransactionRow,
  candidates: Partial<TransferSide>[] = [],
  answer: (request: SentRequest) => object | null = ({ method }) =>
    method === 'DELETE' ? null : testRow(100),
) {
  const sent = stubServer((request) =>
    request.path === 'transfers/candidates' ? candidates : answer(request),
  );
  const client = createQueryClient();
  const [onOpenChange, onOpen] = [vi.fn(), vi.fn()];
  renderWithReference(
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
    onOpenChange,
    onOpen,
    changes: () => sent.filter(({ method }) => method !== 'GET'),
    asked: () => sent.filter(({ path }) => path === 'transfers/candidates'),
  };
}
const side = (number: number, rest: Partial<TransferSide> = {}): TransferSide => ({
  id: testId(number),
  transactionId: testId(number),
  accountId: rainy,
  date: '2026-03-06',
  amount: 1250,
  name: 'Online Transfer',
  categoryId: null,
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
  expect(changes()).toEqual([]);
  type('Amount in USD', '9.10');
  press('Save');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toMatchObject({ transfer: { accountId: dollars, amount: 910 } });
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
};

it('changes both sides of a linked transfer, and says so', async () => {
  const { changes, onOpen } = open(testRow(100, { categoryId: transfers, transfer: link }));
  expect(
    await screen.findByText(/^Linked to the transfer in Rainy day.*changes both sides/),
  ).toBeTruthy();
  expect(picker('Account').hasAttribute('disabled')).toBe(true);
  press('Open the other side');
  expect(onOpen).toHaveBeenCalledWith(testId(101));
  type('Amount', '13');
  // Going there would lose the change.
  press('Open the other side');
  expect(onOpen).toHaveBeenCalledTimes(1);
  press('Save');
  await waitFor(() => expect(changes()).toHaveLength(1));
  expect(changes()[0]?.body).toEqual({ amount: -1300 });
});

it('says which amounts do not follow', async () => {
  open(testRow(100, { transfer: { ...link, accountId: dollars } }));
  expect(await screen.findByText(/two currencies, so each keeps its own/)).toBeTruthy();
  expect(field('Amount').readOnly).toBe(false);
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

it('deletes one side alone, which is all there is when the other is in a split', async () => {
  const row = testRow(100, { transfer: { ...link, partId: testId(102) } });
  const { changes } = open(row, [], () => null);
  press('Delete');
  const dialog = within(await screen.findByRole('alertdialog'));
  expect(dialog.queryByRole('button', { name: 'Delete both sides' })).toBeNull();
  fireEvent.click(dialog.getByRole('button', { name: 'Delete only this' }));
  await waitFor(() => expect(changes()).toHaveLength(1));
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
