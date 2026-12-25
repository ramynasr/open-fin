import { useInfiniteQuery } from '@tanstack/react-query';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { TransactionRow } from '@/shared/transactions';
import { createQueryClient } from '@/web/lib/api';
import { renderWithReference, testId } from '@/web/lib/testing';
import { nameOf, transactionsQuery } from './queries';
import { partlyFound, stubServer, testRow } from './testing';
import { useTransactionEditor } from './use-transaction-editor';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Page() {
  const editor = useTransactionEditor();
  const list = useInfiniteQuery(transactionsQuery({}, { id: 'date', desc: true }));
  const rows = list.data?.pages.flatMap(({ items }) => items) ?? [];
  return (
    <>
      <button type="button" onClick={() => editor.add()}>
        Add
      </button>
      <ul>
        {rows.map((row) => (
          <li key={row.id}>
            <button type="button" onClick={() => editor.edit(row)}>
              {nameOf(row)}
            </button>
            <span>{`${row.matchedAmount} of ${row.amount}`}</span>
          </li>
        ))}
      </ul>
      {editor.dialog}
    </>
  );
}

/** Shows these rows. Every later request for the list is never answered, as on a slow network. */
async function show(rows: TransactionRow[], answer: (body: unknown) => object | null = () => null) {
  let isListed = false;
  const sent = stubServer(({ method, body }) => {
    if (method !== 'GET') return answer(body);
    if (isListed) return new Promise<object>(() => {});
    isListed = true;
    return { items: rows, nextCursor: null };
  });
  renderWithReference(<Page />, createQueryClient());
  await screen.findByText(nameOf(rows[0] as TransactionRow));
  return () => sent.filter(({ method }) => method !== 'GET');
}

const field = (name: string) =>
  screen.getByLabelText<HTMLInputElement>(name, { selector: 'input, textarea' });
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const isClosed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

it('starts each time from what it was opened for', async () => {
  await show([
    testRow(100, { notes: 'First', amount: -500 }),
    testRow(101, { payeeName: 'Northside Fuel', notes: 'Second', accountId: testId(3) }),
  ]);
  fireEvent.click(screen.getByText('Harbour Bakery'));
  type('Notes', 'Typed and dropped');
  press('Cancel');
  fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
  await isClosed();

  fireEvent.click(screen.getByText('Northside Fuel'));
  expect(field('Notes').value).toBe('Second');
  expect(field('Amount').value).toBe('12.50');
  press('Cancel');
  await isClosed();

  fireEvent.click(screen.getByText('Add'));
  expect(screen.getByRole('dialog', { name: 'Add a transaction' })).toBeTruthy();
  expect(['Payee', 'Amount', 'Notes'].map((name) => field(name).value)).toEqual(['', '', '']);
  expect(screen.getByLabelText(/^Account: /).textContent).not.toContain('Travel card');
});

it('shows what was just saved when the row is opened again before the list is back', async () => {
  const row = testRow(100, { tagIds: [testId(30)] });
  const { matchedAmount: _, ...transaction } = row;
  const sent = await show([row], () => ({
    ...transaction,
    notes: 'Just saved',
    tagIds: [testId(30), testId(31)],
  }));
  fireEvent.click(screen.getByText('Harbour Bakery'));
  type('Notes', 'Just saved');
  press('Save');
  await isClosed();

  fireEvent.click(screen.getByText('Harbour Bakery'));
  expect(field('Notes').value).toBe('Just saved');
  expect(screen.getByText('Work')).toBeTruthy();
  type('Notes', 'Again');
  press('Save');
  await waitFor(() => expect(sent()).toHaveLength(2));
  expect(sent()[1]?.body).toEqual({ notes: 'Again' });
});

it('counts the same parts of a split until the list is back', async () => {
  const row = testRow(100, partlyFound(100));
  const { matchedAmount: _, matchedPartIds: __, ...transaction } = row;
  const [first, second] = row.parts;
  if (!first || !second) throw new Error('It is not split');
  const answers = [
    { ...transaction, amount: -1000, parts: [{ ...first, amount: -700 }, second] },
    { ...transaction, amount: -1000, categoryId: testId(11), parts: [] },
  ];
  await show([row], () => answers.shift() ?? null);
  expect(screen.getByText('-600 of -900')).toBeTruthy();
  for (const text of ['-700 of -1000', '-1000 of -1000']) {
    fireEvent.click(screen.getByText('Harbour Bakery'));
    type('Notes', text);
    press('Save');
    await isClosed();
    expect(screen.getByText(text)).toBeTruthy();
  }
});

it('takes a deleted row away before the list is back', async () => {
  await show([testRow(100), testRow(101, { payeeName: 'Northside Fuel' })]);
  fireEvent.click(screen.getByText('Harbour Bakery'));
  press('Delete');
  await isClosed();
  expect(screen.queryByText('Harbour Bakery')).toBeNull();
  await act(async () => {});
  expect(screen.getByText('Northside Fuel')).toBeTruthy();
});
