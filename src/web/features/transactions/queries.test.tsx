import { type InfiniteData, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  Transaction,
  TransactionCreate,
  TransactionPage,
  TransactionUpdate,
} from '@/shared/transactions';
import { createQueryClient } from '@/web/lib/api';
import { testId } from '@/web/lib/testing';
import { transactionsQuery, useSaveTransaction } from './queries';
import { refusal, stubServer, testPart, testRow } from './testing';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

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
  await act(() => result.current.mutateAsync(json));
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
});
