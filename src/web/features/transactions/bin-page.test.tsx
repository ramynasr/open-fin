import { focusManager } from '@tanstack/react-query';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DeletedTransaction, PurgeResult } from '@/shared/transactions';
import { App } from '@/web/app';
import { testId } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';
import { refusal, stubServer } from './testing';

beforeEach(() => {
  // happy-dom does no layout, and the virtualizer draws nothing in a box without height.
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
});
afterEach(() => {
  toast.dismiss();
  focusManager.setFocused(undefined);
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const deleted = (number: number, payeeName: string, rest = {}): DeletedTransaction => ({
  ...{ id: testId(number), accountId: testId(1), currency: 'CAD', date: '2026-03-09' },
  ...{ amount: -1250, payeeName, originalDescription: null, files: [] },
  deletedAt: `2026-04-0${number - 99}T16:00:00.000Z`,
  ...rest,
});
const three = [
  deleted(102, 'Ferry'),
  deleted(101, 'Harbour Bakery', { files: [{ id: testId(900), fileName: 'receipt.pdf' }] }),
  deleted(100, 'Cinema'),
];
const ids = three.map(({ id }) => id);

/** Opens the bin on a server that takes what is restored or deleted for good out of it. */
async function show(rows = three, answer: Partial<PurgeResult> | Response = {}) {
  let left = rows;
  const sent = stubServer(({ method, path, body }) => {
    if (path === 'transactions/deleted') return left;
    if (method !== 'POST') return { items: [], nextCursor: null, count: 0, currencies: [] };
    if (answer instanceof Response) return answer;
    const { ids } = body as { ids: string[] };
    if (!answer.kept) left = left.filter(({ id }) => !ids.includes(id));
    return path.endsWith('purge')
      ? { purged: ids.length, kept: 0, ...answer }
      : { changed: ids.length, unlinked: 0 };
  });
  const history = createMemoryHistory({ initialEntries: ['/transactions/deleted'] });
  render(<App router={createAppRouter(history)} />);
  await screen.findByRole('heading', { name: 'Deleted transactions' });
  if (rows.length > 0) await screen.findByRole('grid', { name: 'Deleted transactions' });
  const changes = () =>
    sent.filter(({ method }) => method === 'POST').map(({ path, body }) => [path, body]);
  /** Something is deleted elsewhere, and the page hears of it. */
  const alsoDelete = async (row: DeletedTransaction) => {
    left = [row, ...left];
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await screen.findByText(row.payeeName ?? '');
  };
  return Object.assign(changes, { alsoDelete });
}
const press = (name: string, area: HTMLElement = document.body) =>
  fireEvent.click(within(area).getByRole('button', { name }));
const choose = async (row: string, item: string) => {
  press(`Actions for ${row}`);
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
};
const select = (name: string) =>
  fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(name) }));

it('restores one from its menu', async () => {
  const changes = await show();
  await choose('Ferry', 'Restore');
  expect(await screen.findByText('Ferry is restored')).toBeTruthy();
  expect(changes()).toEqual([['transactions/bulk/restore', { ids: [ids[0]] }]]);
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Actions for Ferry' })).toBeNull(),
  );
});

it('restores what is selected', async () => {
  const changes = await show();
  select('Ferry');
  select('Cinema');
  press('Restore');
  expect(await screen.findByText('2 transactions are restored')).toBeTruthy();
  expect(changes()).toEqual([['transactions/bulk/restore', { ids: [ids[0], ids[2]] }]]);
});

it('asks before it deletes one for good', async () => {
  const changes = await show();
  await choose('Cinema', 'Delete for good…');
  const question = await screen.findByRole('alertdialog', { name: 'Delete Cinema for good?' });
  expect(question.textContent).toContain('You cannot undo this.');
  press('Cancel', question);
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(changes()).toEqual([]);
  await choose('Cinema', 'Delete for good…');
  press('Delete for good', await screen.findByRole('alertdialog'));
  expect(await screen.findByText('1 transaction deleted for good')).toBeTruthy();
  expect(changes()).toEqual([['transactions/deleted/purge', { ids: [ids[2]] }]]);
});

it('deletes what is selected for good, and nothing else', async () => {
  const changes = await show();
  select('Ferry');
  select('Cinema');
  press('Delete for good…');
  const question = await screen.findByRole('alertdialog', {
    name: 'Delete 2 transactions for good?',
  });
  press('Delete for good', question);
  expect(await screen.findByText('2 transactions deleted for good')).toBeTruthy();
  expect(changes()).toEqual([['transactions/deleted/purge', { ids: [ids[0], ids[2]] }]]);
  await waitFor(() =>
    expect(screen.getAllByRole('button', { name: /^Actions for/ })).toHaveLength(1),
  );
  expect(screen.getByRole('button', { name: 'Actions for Harbour Bakery' })).toBeTruthy();
});

it('keeps what is deleted while it asks whether to empty the bin', async () => {
  const changes = await show();
  press('Empty the bin…');
  const question = await screen.findByRole('alertdialog', { name: 'Empty the bin?' });
  await changes.alsoDelete(deleted(103, 'Bookshop'));
  expect(question.textContent).toContain('This deletes 3 transactions for good.');
  press('Empty the bin', question);
  expect(await screen.findByText('3 transactions deleted for good')).toBeTruthy();
  expect(changes()).toEqual([['transactions/deleted/purge', { ids }]]);
  await waitFor(() =>
    expect(screen.getAllByRole('button', { name: /^Actions for/ })).toHaveLength(1),
  );
  expect(screen.getByRole('button', { name: 'Actions for Bookshop' })).toBeTruthy();
});

it('names one without a payee within the question', async () => {
  await show([deleted(100, 'x', { payeeName: null })]);
  press('Empty the bin…');
  press('Cancel', await screen.findByRole('alertdialog'));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: /^Actions for/ }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete for good…' }));
  expect(
    await screen.findByRole('alertdialog', { name: 'Delete this transaction for good?' }),
  ).toBeTruthy();
});

it('says how many go when the bin is emptied, and sends just those', async () => {
  const changes = await show();
  press('Empty the bin…');
  const question = await screen.findByRole('alertdialog', { name: 'Empty the bin?' });
  expect(question.textContent).toContain('This deletes 3 transactions for good.');
  press('Empty the bin', question);
  expect(await screen.findByText('The bin is empty')).toBeTruthy();
  expect(changes()).toEqual([['transactions/deleted/purge', { ids }]]);
  expect(screen.queryByRole('button', { name: 'Empty the bin…' })).toBeNull();
});

it('says what stays because the bank may have posted it', async () => {
  await show(three, { purged: 2, kept: 1 });
  press('Empty the bin…');
  press('Empty the bin', await screen.findByRole('alertdialog'));
  expect(await screen.findByText('2 transactions deleted for good')).toBeTruthy();
  expect(
    screen.getByText(/^1 transaction stays, because your bank may have posted it/),
  ).toBeTruthy();
});

it('leads to the files of a row', async () => {
  await show();
  press('Actions for Harbour Bakery');
  const link = await screen.findByRole('menuitem', { name: 'Download receipt.pdf' });
  expect(link.getAttribute('href')).toBe(`/api/attachments/${testId(900)}/file`);
});

it('says why nothing was deleted', async () => {
  await show(three, refusal(500, 'internal', 'Something went wrong'));
  press('Empty the bin…');
  press('Empty the bin', await screen.findByRole('alertdialog'));
  expect(await screen.findByText('Something went wrong')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: /^Actions for/ })).toHaveLength(3);
});

it('says when there is nothing in it', async () => {
  await show([]);
  expect(await screen.findByText('The bin is empty')).toBeTruthy();
});
