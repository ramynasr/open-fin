import {
  type InfiniteData,
  InfiniteQueryObserver,
  type QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type {
  RegisterFilter,
  Transaction,
  TransactionCreate,
  TransactionPage,
  TransactionRow,
  TransactionUpdate,
} from '@/shared/transactions';
import { Toaster } from '@/web/components/ui/sonner';
import { createQueryClient } from '@/web/lib/api';
import { fetchData, recordsNow, useReplacements } from '@/web/lib/data-version';
import { letMessagesGo, testId, withRestore } from '@/web/lib/testing';
import { allLists } from './loaded-lists';
import {
  type RowChanges,
  transactionsQuery,
  useBulkDelete,
  useDeleteTransaction,
  useEditRow,
  useSaveTransaction,
} from './queries';
import { refusal, type SentRequest, stubServer, testPart, testRow } from './testing';

afterEach(() => {
  toast.dismiss();
  cleanup();
  vi.unstubAllGlobals();
});
letMessagesGo();

const [own, savings, card] = [testId(1), testId(2), testId(3)];
const listOf = (account: string) =>
  transactionsQuery({ accountIds: [account] }, { id: 'date', desc: true }).queryKey;

/** Saves with a server that then has no list to give, and reads the balances that are left of each account. */
async function balancesAfter(
  id: string | undefined,
  json: TransactionUpdate | TransactionCreate,
  saved: Partial<Transaction>,
) {
  // What the server answers a save with has no balance.
  const { balance: _, ...answer } = testRow(100, saved);
  stubServer(({ method }) => (method === 'GET' ? refusal(400, 'validation', 'No list') : answer));
  const client = createQueryClient();
  const before = {
    [own]: [
      testRow(101, { balance: 98_000 }),
      testRow(100, { amount: -1000, balance: 99_000 }),
      testRow(102, { balance: 100_000 }),
    ],
    [savings]: [testRow(110, { accountId: savings, balance: 5000 })],
    [card]: [testRow(120, { accountId: card, balance: 7000 })],
  };
  for (const [account, items] of Object.entries(before)) {
    client.setQueryData(listOf(account), { pages: [{ items, nextCursor: null }], pageParams: [] });
  }
  const { result } = renderHook(() => useSaveTransaction(id, () => {}), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await act(() => result.current.mutateAsync({ json }));
  return [own, savings, card].map((account) =>
    client
      .getQueryData<InfiniteData<TransactionPage>>(listOf(account))
      ?.pages.flatMap(({ items }) => items.map(({ balance }) => balance)),
  );
}

const link = (accountId: string) => ({
  id: testId(200),
  transactionId: testId(110),
  partId: null,
  accountId,
  mirrorsAmount: true,
});
const [ownBefore, none] = [
  [98_000, 99_000, 100_000],
  [null, null, null],
];

describe('the balances after a save, until the list is back', () => {
  it.each<[string, TransactionUpdate]>([
    ['amount', { amount: -10_000 }],
    ['date', { date: '2026-03-01' }],
    ['status', { status: 'pending' }],
  ])('go for its account when the %s changes', async (_, json) => {
    // An account is also worked out backwards from a balance, so those of older rows can change too.
    expect(await balancesAfter(testId(100), json, {})).toEqual([none, [5000], [7000]]);
  });

  it('stay when nothing changes that they are made from', async () => {
    const json = { notes: 'Bread', reviewed: false, categoryId: testId(14) };
    expect(await balancesAfter(testId(100), json, {})).toEqual([ownBefore, [5000], [7000]]);
  });

  it('go for both accounts when it moves to another', async () => {
    const [before, after] = await balancesAfter(
      testId(100),
      { accountId: savings },
      { accountId: savings },
    );
    expect([before, after]).toEqual([none, [null]]);
  });

  it('go when one is added', async () => {
    const json: TransactionCreate = { accountId: own, amount: -500, date: '2026-03-05' };
    const saved = { id: testId(130) };
    expect(await balancesAfter(undefined, json, saved)).toEqual([none, [5000], [7000]]);
  });

  it('go for the account of the other side of a transfer, also of a part', async () => {
    const whole = await balancesAfter(
      testId(100),
      { amount: -10_000 },
      { transfer: link(savings) },
    );
    expect(whole).toEqual([none, [null], [7000]]);
    const parts = [testPart(140, { transfer: link(card) }), testPart(141)];
    const part = await balancesAfter(testId(100), { date: '2026-03-01' }, { parts });
    expect(part).toEqual([none, [5000], [null]]);
  });

  it('go everywhere when a new date moves a split, and with it the other sides of its parts', async () => {
    const transfer = { ...link(savings), partId: testId(111) };
    const date = await balancesAfter(testId(100), { date: '2026-03-01' }, { transfer });
    expect(date).toEqual([none, [null], [null]]);
    const amount = await balancesAfter(testId(100), { amount: -10_000 }, { transfer });
    expect(amount, 'an amount goes no further than the other side').toEqual([
      ...[none, [null], [7000]],
    ]);
  });

  it('stay in other accounts when one is added that is linked to a part of a split', async () => {
    const json: TransactionCreate = { accountId: own, amount: -500, date: '2026-03-05' };
    const transfer = { ...link(savings), partId: testId(111) };
    const saved = { id: testId(130), transfer };
    expect(await balancesAfter(undefined, json, saved)).toEqual([none, [null], [7000]]);
  });
});

describe('the balances after a delete and its undo, until the list is back', () => {
  /** A list of each account, with its balances. The server has no newer one to give. */
  function openLists(answer: (request: SentRequest) => object | null) {
    const sent = stubServer((request) =>
      request.method === 'GET' ? refusal(400, 'validation', 'No list') : answer(request),
    );
    const client = createQueryClient();
    const setBalances = () => {
      for (const [index, accountId] of [own, savings, card].entries()) {
        const items = [0, 1].map((row) =>
          testRow(100 + index * 10 + row, { accountId, balance: 1000 * (row + 1) }),
        );
        const pages = [{ items, nextCursor: null }];
        client.setQueryData(listOf(accountId), { pages, pageParams: [] });
      }
    };
    setBalances();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        {children}
        <Toaster />
      </QueryClientProvider>
    );
    const { result } = renderHook(() => ({ one: useDeleteTransaction(), bulk: useBulkDelete() }), {
      wrapper,
    });
    const balances = () =>
      [own, savings, card].map((account) =>
        client
          .getQueryData<InfiniteData<TransactionPage>>(listOf(account))
          ?.pages.flatMap(({ items }) => items.map(({ balance }) => balance)),
      );
    const undo = async () =>
      fireEvent.click((await screen.findAllByRole('button', { name: 'Undo' }))[0] as HTMLElement);
    return { sent, remove: result, balances, setBalances, undo };
  }
  const all = [1000, 2000];

  it('go for its account', async () => {
    const { remove, balances, setBalances, undo } = openLists(({ method }) =>
      method === 'DELETE' ? null : testRow(100),
    );
    await act(() => remove.current.one.mutateAsync({ transaction: testRow(100) }));
    expect(balances()).toEqual([[null], all, all]);
    // As if the list had come back meanwhile.
    act(setBalances);
    await undo();
    await waitFor(() => expect(balances()).toEqual([[null, null], all, all]));
  });

  it('go for the accounts of both sides when the whole transfer goes', async () => {
    const [id, otherId] = [testId(100), testId(110)];
    const { remove, balances, setBalances, undo } = openLists(({ path }) =>
      path.endsWith('delete')
        ? { ids: [id, otherId], missing: 0, transferSides: 0 }
        : { changed: 2, unlinked: 0 },
    );
    const transaction = testRow(100, { transfer: link(savings) });
    await act(() => remove.current.one.mutateAsync({ transaction, alsoIds: [otherId] }));
    expect(balances()).toEqual([[null], [null], all]);
    act(setBalances);
    await undo();
    await waitFor(() => expect(balances()).toEqual([[null, null], [null, null], all]));
  });

  it('go for the accounts of the other sides of a split that go too, and for no other', async () => {
    const [id, otherId] = [testId(100), testId(110)];
    const { remove, balances } = openLists(() => ({
      ...{ ids: [id, otherId], missing: 0, transferSides: 0 },
    }));
    const parts = [
      testPart(140, { transfer: link(savings) }),
      testPart(141, { transfer: { ...link(card), transactionId: testId(120) } }),
    ];
    const transaction = testRow(100, { parts });
    await act(() => remove.current.one.mutateAsync({ transaction, alsoIds: [otherId] }));
    expect(balances()).toEqual([[null], [null], all]);
  });

  it('stay when nothing was left to restore', async () => {
    const { remove, balances, setBalances, undo } = openLists(({ method }) =>
      method === 'DELETE' ? null : refusal(404, 'not_found', 'No such transaction'),
    );
    await act(() => remove.current.one.mutateAsync({ transaction: testRow(100) }));
    act(setBalances);
    await undo();
    expect(await screen.findByText('Nothing was left to restore')).toBeTruthy();
    expect(balances()).toEqual([all, all, all]);
  });

  it('go for every account when it is in bulk, as the answer does not name the accounts', async () => {
    const ids = [testId(100)];
    const { remove, balances, setBalances, undo } = openLists(({ path }) =>
      path.endsWith('delete') ? { ids, missing: 0, transferSides: 0 } : { changed: 1, unlinked: 0 },
    );
    await act(() => remove.current.bulk.mutateAsync({ target: { kind: 'rows', ids } }));
    expect(balances()).toEqual([[null], [null, null], [null, null]]);
    act(setBalances);
    await undo();
    await waitFor(() => expect(balances().flat()).toEqual(Array(6).fill(null)));
  });

  it('stay when nothing was left to delete or to restore in bulk', async () => {
    let ids: string[] = [];
    const { remove, balances, setBalances, undo } = openLists(({ path }) =>
      path.endsWith('delete') ? { ids, missing: 0, transferSides: 0 } : { changed: 0, unlinked: 0 },
    );
    const target = { kind: 'rows' as const, ids: [testId(100)] };
    await act(() => remove.current.bulk.mutateAsync({ target }));
    expect(balances()).toEqual([all, all, all]);
    ids = target.ids;
    await act(() => remove.current.bulk.mutateAsync({ target }));
    act(setBalances);
    await undo();
    expect(await screen.findByText('Nothing was left to restore')).toBeTruthy();
    expect(balances()).toEqual([all, all, all]);
  });
});

describe('the pages of the register after an edit', () => {
  const byDate = { id: 'date', desc: true } as const;
  const perPage = 200;

  /**
   * A server with `count` transactions, and a register on the page that has loaded all of them. An edit
   * is kept, and what the server works out by itself comes with `follows`.
   */
  async function loaded(
    count: number,
    { filter = {}, follows = {} }: { filter?: RegisterFilter; follows?: Partial<Transaction> } = {},
  ) {
    let stored = Array.from({ length: count }, (_, index) => testRow(1000 + index));
    const server: {
      edit: (id: string) => Promise<Response> | Promise<void> | Response | undefined;
      /** Holds back the pages that are asked for from now on, with the rows as they are by then. */
      page?: Promise<void>;
    } = {
      edit: () => undefined,
    };
    const sent = stubServer(async ({ method, path, query, body }) => {
      if (method === 'PATCH') {
        const id = path.split('/')[1] ?? '';
        const answer = await server.edit(id);
        if (answer) return answer;
        const { addTagIds = [], removeTagIds: _, ...values } = body as TransactionUpdate;
        stored = stored.map((row) =>
          row.id === id
            ? ({ ...row, ...values, ...follows, tagIds: [...row.tagIds, ...addTagIds] } as never)
            : row,
        );
        const { balance: __, ...saved } = stored.find((row) => row.id === id) as TransactionRow;
        return saved;
      }
      const from = Number(query.cursor ?? 0);
      const to = from + perPage;
      const page = { items: stored.slice(from, to), nextCursor: to < count ? String(to) : null };
      await server.page;
      return page;
    });
    const client = createQueryClient();
    const observer = new InfiniteQueryObserver(client, transactionsQuery(filter, byDate));
    onTestFinished(observer.subscribe(() => {}));
    await waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    while (observer.getCurrentResult().hasNextPage) await observer.fetchNextPage();
    const asked = () => sent.filter(({ method }) => method === 'GET').length;
    const before = asked();
    const shown = (index: number) =>
      observer.getCurrentResult().data?.pages.flatMap(({ items }) => items)[index];
    return { client, server, observer, shown, asked: () => asked() - before };
  }

  const hook = <T,>(client: QueryClient, use: () => T) =>
    renderHook(use, {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    }).result;
  const settled = (client: QueryClient) =>
    waitFor(() => expect(client.isMutating() + client.isFetching()).toBe(0));

  it.each<[string, RowChanges]>([
    ['a flag', { flag: 'purple' }],
    ['reviewed', { reviewed: false }],
    ['a tag', { addTagIds: [testId(30)] }],
    ['a category', { categoryId: testId(14) }],
  ])('are not asked for again for %s', async (_, changes) => {
    const { client, shown, asked } = await loaded(20_000);
    const edit = hook(client, useEditRow);
    act(() => edit.current.mutate({ row: shown(150) as TransactionRow, changes }));
    await settled(client);
    const { addTagIds, ...values } = changes;
    expect(shown(150)).toMatchObject({ ...values, ...(addTagIds && { tagIds: addTagIds }) });
    expect(asked()).toBe(0);
  });

  it('are not asked for again for a note that is saved in the form', async () => {
    const { client, shown, asked } = await loaded(20_000);
    const save = hook(client, () => useSaveTransaction(shown(150)?.id, () => {}));
    await act(() => save.current.mutateAsync({ json: { notes: 'Bread' } }));
    await settled(client);
    expect(shown(150)?.notes).toBe('Bread');
    expect(asked()).toBe(0);
  });

  it('show what the server made of the edit', async () => {
    const follows = { excludeFromPlan: true, excludeFromReports: true };
    const { client, shown } = await loaded(3, { follows });
    const edit = hook(client, useEditRow);
    const changes = { categoryId: testId(17) };
    act(() => edit.current.mutate({ row: shown(1) as TransactionRow, changes }));
    await settled(client);
    expect(shown(1)).toMatchObject({ ...changes, ...follows });
  });

  it.each<[RegisterFilter, RowChanges]>([
    [{ flagged: true }, { flag: null }],
    [{ reviewed: true }, { reviewed: false }],
    [{ view: 'review' }, { reviewed: true }],
    [{ view: 'review' }, { categoryId: testId(14) }],
    [{ tagIds: [testId(30)] }, { removeTagIds: [testId(30)] }],
    [{ untagged: true }, { addTagIds: [testId(30)] }],
    [{ categoryIds: [testId(11)] }, { categoryId: testId(14) }],
    [{ kinds: ['expense'] }, { categoryId: testId(17) }],
    [{ countsAs: 'expense' }, { categoryId: testId(17) }],
    [{ inReports: true }, { categoryId: testId(17) }],
  ])('are asked for again where %o is what they are found by', async (filter, changes) => {
    const { client, shown, asked } = await loaded(450, { filter });
    const edit = hook(client, useEditRow);
    act(() => edit.current.mutate({ row: shown(1) as TransactionRow, changes }));
    await settled(client);
    expect(asked()).toBe(3);
  });

  it.each<[TransactionUpdate, RegisterFilter]>([
    [{ notes: 'Bread' }, { text: 'bread' }],
    [{ excludeFromReports: true }, { inReports: true }],
    [{ payeeName: 'Rope' }, {}],
    [{ amount: -100 }, {}],
    [{ date: '2026-01-01' }, {}],
    [{ status: 'pending' }, {}],
    [{ accountId: savings }, {}],
  ])('are asked for again after %o is saved, found by %o', async (json, filter) => {
    const { client, shown, asked } = await loaded(450, { filter });
    const save = hook(client, () => useSaveTransaction(shown(1)?.id, () => {}));
    await act(() => save.current.mutateAsync({ json }));
    await settled(client);
    expect(asked()).toBe(3);
  });

  it('are asked for again when the edit is refused, as the row may be gone', async () => {
    const { client, server, shown, asked } = await loaded(450);
    server.edit = () => refusal(404, 'not_found', 'No such transaction');
    const edit = hook(client, useEditRow);
    act(() =>
      edit.current.mutate({ row: shown(1) as TransactionRow, changes: { flag: 'purple' } }),
    );
    await settled(client);
    expect(shown(1)?.flag).toBeNull();
    expect(asked()).toBe(3);
  });

  it('keep the row of restored records when an edit from before is answered late', async () => {
    const { client, server, shown } = await loaded(3);
    const records = await withRestore();
    const { headers } = recordsNow();
    hook(client, () => useReplacements(client));
    const answer = Promise.withResolvers<Response>();
    server.edit = () => answer.promise;
    const edit = hook(client, useEditRow);
    act(() =>
      edit.current.mutate({ row: shown(1) as TransactionRow, changes: { reviewed: false } }),
    );
    await waitFor(() => expect(shown(1)?.reviewed).toBe(false));
    records.restore();
    await act(() => fetchData('/api/health'));
    const { queryKey } = transactionsQuery({}, byDate);
    const items = [testRow(1000), testRow(1001, { reviewed: false })];
    client.setQueryData(queryKey, { pages: [{ items, nextCursor: null }], pageParams: [null] });
    // From the records of before.
    answer.resolve(Response.json({}, { headers }));
    const said = () => toast.getToasts().map((one) => ('title' in one ? String(one.title) : ''));
    await waitFor(() => expect(said().join()).toMatch(/Harbour Bakery is not changed\. Other/));
    expect(client.getQueryData(queryKey)?.pages[0]?.items).toEqual(items);
  });

  it('are asked for again when the row turns out to be changed elsewhere', async () => {
    const { client, shown, asked } = await loaded(450, { follows: { amount: -9900 } });
    const edit = hook(client, useEditRow);
    act(() =>
      edit.current.mutate({ row: shown(1) as TransactionRow, changes: { flag: 'purple' } }),
    );
    await settled(client);
    expect(asked()).toBe(3);
  });

  it('are asked for again when an edit stops them from being refreshed', async () => {
    const { client, observer, shown } = await loaded(450);
    void client.invalidateQueries({ queryKey: ['transactions'] });
    expect(observer.getCurrentResult().isRefetching).toBe(true);
    const at = observer.getCurrentResult().dataUpdatedAt;
    const edit = hook(client, useEditRow);
    const fetched = vi.fn();
    onTestFinished(
      client.getQueryCache().subscribe((event) => {
        if (event.type === 'updated' && event.action.type === 'success' && !event.action.manual) {
          fetched();
        }
      }),
    );
    act(() =>
      edit.current.mutate({ row: shown(1) as TransactionRow, changes: { flag: 'purple' } }),
    );
    await settled(client);
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(observer.getCurrentResult().dataUpdatedAt).toBeGreaterThanOrEqual(at);
    expect(shown(1)?.flag).toBe('purple');
  });

  it('keep every one of several edits, also those that are still on their way', async () => {
    const { client, server, shown, asked } = await loaded(450);
    const first = Promise.withResolvers<void>();
    const gates = [first.promise, new Promise<void>((resolve) => setTimeout(resolve, 20))];
    server.edit = () => gates.shift();
    const edit = hook(client, useEditRow);
    const row = shown(1) as TransactionRow;
    act(() => edit.current.mutate({ row, changes: { flag: 'purple' } }));
    act(() => edit.current.mutate({ row, changes: { reviewed: false } }));
    await waitFor(() => expect(shown(1)?.reviewed).toBe(false));
    const seen: unknown[] = [];
    onTestFinished(client.getQueryCache().subscribe(() => seen.push(shown(1)?.reviewed)));
    first.resolve();
    await settled(client);
    expect(new Set(seen), 'the answer to the first does not take the second back').toEqual(
      new Set([false]),
    );
    expect(shown(1)).toMatchObject({ flag: 'purple', reviewed: false });
    expect(asked()).toBe(0);
  });

  it('go on loading when an edit comes while the next one is on its way', async () => {
    const { client, observer, server, shown } = await loaded(450);
    // Back to one page, as if the others were still to come.
    client.setQueryData(transactionsQuery({}, byDate).queryKey, (list) => ({
      pages: list?.pages.slice(0, 1) ?? [],
      pageParams: list?.pageParams.slice(0, 1) ?? [],
    }));
    let next: Promise<unknown> = Promise.resolve();
    server.edit = async () => {
      next = observer.fetchNextPage();
    };
    const edit = hook(client, useEditRow);
    act(() =>
      edit.current.mutate({ row: shown(1) as TransactionRow, changes: { flag: 'purple' } }),
    );
    await settled(client);
    await next;
    expect(shown(1)?.flag, 'the page that came does not bring the old row back').toBe('purple');
  });

  it('keep what the server made of an edit when a next page was asked for before the answer', async () => {
    const follows = { excludeFromPlan: true, excludeFromReports: true };
    const { client, observer, server, shown } = await loaded(450, { follows });
    // Back to one page, as if the others were still to come.
    client.setQueryData(transactionsQuery({}, byDate).queryKey, (list) => ({
      pages: list?.pages.slice(0, 1) ?? [],
      pageParams: list?.pageParams.slice(0, 1) ?? [],
    }));
    const held = Promise.withResolvers<void>();
    let next: Promise<unknown> = Promise.resolve();
    server.edit = async () => {
      server.page = held.promise;
      next = observer.fetchNextPage();
    };
    const edit = hook(client, useEditRow);
    const changes = { categoryId: testId(17) };
    act(() => edit.current.mutate({ row: shown(1) as TransactionRow, changes }));
    await waitFor(() => expect(shown(1)).toMatchObject({ ...changes, ...follows }));
    await waitFor(() => expect(client.isMutating()).toBe(0));
    held.resolve();
    await settled(client);
    await next;
    expect(shown(1)).toMatchObject({ ...changes, ...follows });
  });

  it('are asked for again when a form is saved while they are being refreshed', async () => {
    const { client, observer, server, shown } = await loaded(3);
    const held = Promise.withResolvers<void>();
    server.page = held.promise;
    void client.invalidateQueries({ queryKey: ['transactions'] });
    expect(observer.getCurrentResult().isRefetching).toBe(true);
    server.page = undefined;
    const save = hook(client, () => useSaveTransaction(shown(1)?.id, () => {}));
    await act(() => save.current.mutateAsync({ json: { notes: 'Bread' } }));
    held.resolve();
    await settled(client);
    expect(shown(1)?.notes, 'the refresh from before the save does not end it').toBe('Bread');
  });

  it('are asked for again when their filter has a part that nothing is known about', async () => {
    const { client, shown } = await loaded(3);
    const { queryKey } = transactionsQuery({}, byDate);
    const unknown = [...allLists, { sort: 'date', order: 'desc', weather: 'rain' }];
    client.setQueryData(unknown, client.getQueryData(queryKey));
    const edit = hook(client, useEditRow);
    const changes = { flag: 'purple' as const };
    act(() => edit.current.mutate({ row: shown(1) as TransactionRow, changes }));
    await settled(client);
    const isOutdated = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
    expect([isOutdated(unknown), isOutdated(queryKey)]).toEqual([true, false]);
  });
});
