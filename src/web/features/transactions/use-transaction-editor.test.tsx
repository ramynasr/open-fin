import { useInfiniteQuery } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Toaster, toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TransactionRow } from '@/shared/transactions';
import { createQueryClient } from '@/web/lib/api';
import { renderWithReference, testId } from '@/web/lib/testing';
import { useReport } from '../reports/queries';
import { nameOf, transactionsQuery } from './queries';
import { partlyFound, refusal, stubServer, testPart, testRow } from './testing';
import { useTransactionEditor } from './use-transaction-editor';

afterEach(() => {
  toast.dismiss();
  cleanup();
  vi.unstubAllGlobals();
});

const hasNoDialog = () => !document.querySelector('[role$=dialog]');

function Page({ finalFocus }: NonNullable<Parameters<typeof useTransactionEditor>[0]>) {
  const editor = useTransactionEditor({ finalFocus });
  const list = useInfiniteQuery(transactionsQuery({}, { id: 'date', desc: true }));
  const rows = list.data?.pages.flatMap(({ items }) => items) ?? [];
  return (
    <>
      <button type="button" onClick={() => editor.add()}>
        Add
      </button>
      <button type="button" onClick={() => editor.open(testId(100))}>
        Open by id
      </button>
      <button type="button" onClick={() => editor.open(testId(100), hasNoDialog)}>
        Open if free
      </button>
      <button type="button" onClick={editor.forget}>
        Forget
      </button>
      <p>{editor.isOpen ? 'Open now' : 'Closed now'}</p>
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

const Report = () => <p>{useReport({}, {}).isSuccess ? 'Report' : 'Loading'}</p>;

/** Shows these rows. Every later request for the list is never answered, as on a slow network. */
async function show(
  rows: TransactionRow[],
  answer: (body: unknown, method: string) => object | null = () => null,
) {
  let isListed = false;
  const sent = stubServer(({ method, path, body }) => {
    if (method !== 'GET' || path !== 'transactions') return answer(body, method);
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

it('opens a transaction of which only the id is known', async () => {
  await show([testRow(100)], () => testRow(100, { notes: 'From the server' }));
  press('Open by id');
  expect(await screen.findByRole('dialog', { name: 'Edit transaction' })).toBeTruthy();
  expect(field('Notes').value).toBe('From the server');
});

it('says so when a transaction of which only the id is known is gone', async () => {
  const error = vi.spyOn(toast, 'error');
  await show([testRow(100)], () => refusal(404, 'not_found', 'No such transaction'));
  press('Open by id');
  await waitFor(() => expect(error).toHaveBeenCalledWith('No such transaction'));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each([
  ['a transaction', () => testRow(100)],
  ['an error', () => refusal(404, 'not_found', 'No such transaction')],
])(
  'shows nothing of %s that arrives once it is forgotten or the page is left',
  async (_, answer) => {
    const error = vi.spyOn(toast, 'error');
    let arrive = () => {};
    stubServer(({ path }) => {
      if (path === 'transactions') return { items: [testRow(100)], nextCursor: null };
      return new Promise<object>((resolve) => {
        arrive = () => resolve(answer());
      });
    });
    const { unmount } = renderWithReference(<Page />, createQueryClient());
    await screen.findByText('Harbour Bakery');
    const settle = () => act(async () => arrive());
    press('Open by id');
    press('Forget');
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    press('Open by id');
    unmount();
    await settle();
    expect(error).not.toHaveBeenCalled();
  },
);

it('says whether it is open, and gives the focus to where the page wants it', async () => {
  stubServer(() => ({ items: [testRow(100)], nextCursor: null }));
  const finalFocus = () => screen.getByRole('button', { name: 'Add' });
  renderWithReference(<Page finalFocus={finalFocus} />, createQueryClient());
  fireEvent.click(await screen.findByText('Harbour Bakery'));
  expect(screen.getByText('Open now')).toBeTruthy();
  press('Cancel');
  await isClosed();
  expect(screen.getByText('Closed now')).toBeTruthy();
  expect(document.activeElement).toBe(finalFocus());
});

it('offers to load a split again that was changed elsewhere, and saves nothing over it', async () => {
  const parts = (amount: number) => [
    testPart(101, { amount, notes: 'Bread' }),
    testPart(102, { amount: -1250 - amount }),
  ];
  const changes = await show([testRow(100, { parts: parts(-600) })], (_, method) =>
    method === 'GET'
      ? testRow(100, { parts: parts(-500) })
      : refusal(409, 'split_changed', 'The parts of this split were changed elsewhere'),
  );
  fireEvent.click(screen.getByText('Harbour Bakery'));
  type('Notes of part 1', 'Milk');
  press('Save');
  const again = await screen.findByRole('button', { name: 'Load it again' });
  expect(screen.getByRole('alert').textContent).toMatch(/changed elsewhere/);
  expect(document.activeElement).toBe(again);
  expect(field('Notes of part 1').value).toBe('Milk');
  fireEvent.click(again);
  await waitFor(() => expect(field('Amount of part 1').value).toBe('5.00'));
  expect(field('Notes of part 1').value).toBe('Bread');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(changes()).toHaveLength(1);
});

it('drops what was loaded again when that dialog is gone by then', async () => {
  let arrive = (_: object) => {};
  const parts = [testPart(101, { amount: -600 }), testPart(102, { amount: -650 })];
  await show(
    [testRow(100, { parts }), testRow(110, { payeeName: 'Northside Fuel' })],
    (_, method) =>
      method === 'GET'
        ? new Promise<object>((resolve) => {
            arrive = resolve;
          })
        : refusal(409, 'split_changed', 'Changed elsewhere'),
  );
  const reload = async () => {
    fireEvent.click(screen.getByText('Harbour Bakery'));
    press('Remove the split');
    press('Save');
    fireEvent.click(await screen.findByRole('button', { name: 'Load it again' }));
    press('Cancel');
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await isClosed();
  };
  const settle = () => act(async () => arrive(testRow(100, { notes: 'Late', parts })));
  await reload();
  await settle();
  expect(screen.queryByRole('dialog')).toBeNull();
  await reload();
  fireEvent.click(screen.getByText('Northside Fuel'));
  await settle();
  expect(field('Payee').value).toBe('Northside Fuel');
});

describe('opening the other side of a transfer', () => {
  const link = { id: testId(200), transactionId: testId(110), partId: null, accountId: testId(2) };
  /** Asks for the other side, which comes when `arrive` is called. A save waits for `save`. */
  async function ask() {
    const other = Promise.withResolvers<void>();
    const saving = Promise.withResolvers<void>();
    const changes = await show(
      [testRow(100, { transfer: { ...link, mirrorsAmount: true } })],
      async (_, method) => {
        await (method === 'GET' ? other : saving).promise;
        return method === 'GET'
          ? testRow(110, { payeeName: 'Northside Fuel', amount: 1250 })
          : testRow(100, { notes: 'Typed' });
      },
    );
    render(<Toaster />);
    fireEvent.click(screen.getByText('Harbour Bakery'));
    press('Open the other side');
    return {
      changes,
      arrive: () => act(async () => other.resolve()),
      save: () => act(async () => saving.resolve()),
    };
  }

  it('takes the place of a form that nothing was changed in', async () => {
    const { arrive } = await ask();
    await arrive();
    await waitFor(() => expect(field('Payee').value).toBe('Northside Fuel'));
  });

  it('does not take the place of a form that was changed meanwhile, and says so', async () => {
    const { arrive, changes } = await ask();
    type('Notes', 'Typed');
    await arrive();
    expect(await screen.findByText(/Save or cancel your changes first/)).toBeTruthy();
    expect(field('Payee').value).toBe('Harbour Bakery');
    expect(field('Notes').value).toBe('Typed');
    expect(changes()).toEqual([]);
  });

  it('does not take the place of a form that is being saved', async () => {
    const { arrive, save, changes } = await ask();
    type('Notes', 'Typed');
    press('Save');
    await waitFor(() => expect(changes()).toHaveLength(1));
    await arrive();
    expect(field('Payee').value).toBe('Harbour Bakery');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel' }).disabled).toBe(true);
    await save();
    await isClosed();
  });

  it('does not take the place of the question about deleting both sides', async () => {
    const { arrive } = await ask();
    press('Delete');
    await screen.findByRole('alertdialog');
    await arrive();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    press('Delete only this');
  });
});

it('makes an open report ask again after a split is saved', async () => {
  const report = { currencies: [] };
  let asked = 0;
  stubServer(({ method, path }) => {
    if (path === 'reports') asked += 1;
    if (path === 'reports') return report;
    return method === 'GET' ? { items: [testRow(100)], nextCursor: null } : testRow(100);
  });
  renderWithReference(
    <>
      <Page />
      <Report />
    </>,
    createQueryClient(),
  );
  await screen.findByText('Report');
  fireEvent.click(await screen.findByText('Harbour Bakery'));
  press('Split into parts');
  type('Amount of part 1', '5');
  press('Put the rest in the empty part');
  expect(asked).toBe(1);
  press('Save');
  await isClosed();
  await waitFor(() => expect(asked).toBe(2));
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

it('opens a transaction by its id only while the page says that it may', async () => {
  const answers: ((row: object) => void)[] = [];
  await show([testRow(100)], () => new Promise<object>((resolve) => answers.push(resolve)));
  const answer = () => act(async () => answers.shift()?.(testRow(100, { notes: 'New' })));

  press('Open if free');
  const { unmount } = render(<div role="dialog">Of the page itself</div>);
  await answer();
  expect(screen.getByRole('dialog').textContent).toBe('Of the page itself');
  unmount();

  press('Open if free');
  await answer();
  expect(field('Notes').value).toBe('New');
});
