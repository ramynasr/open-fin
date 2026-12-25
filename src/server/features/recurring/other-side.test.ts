import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { accounts, transactions, transfers } from '../../../db/schema/index.ts';
import type { PaidOccurrence } from '../../../shared/recurring.ts';
import {
  addAccount,
  addCategory,
  addTransaction,
  heardDuring,
  requester,
  testApp,
} from '../../lib/testing.ts';

const today = '2026-03-10';
let db: Db;
let request: ReturnType<typeof requester>;
let accountId: string;
let savings: string;
let transfer: string;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${today}T12:00:00`) });
  const made = testApp();
  db = made.db;
  request = requester(made.app, '/api');
  accountId = addAccount(db).id;
  savings = addAccount(db, { name: 'Rainy Day', type: 'savings' }).id;
  transfer = addCategory(db, 'Moves', { kind: 'transfer', systemKey: 'transfer' }).id;
});
afterEach(() => {
  vi.useRealTimers();
});

/** Marks a transfer of 100.00 to the savings account as paid today. */
async function pay(before = () => {}): Promise<PaidOccurrence> {
  const made = await request('POST', '/recurring', {
    ...{ kind: 'transfer', payeeName: 'Rainy Day', amount: -10_000, accountId },
    ...{ toAccountId: savings, startDate: '2026-03-15' },
    schedule: { every: 'month', interval: 1, days: [15] },
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  before();
  const query = `seriesId=${made.body.id}&from=2026-03-15&to=2026-03-15`;
  const { occurrences } = (await request('GET', `/recurring/occurrences?${query}`)).body;
  const values = { date: today, amount: -10_000 };
  const paid = await request('POST', `/recurring/occurrences/${occurrences[0].id}/pay`, values);
  expect(paid.status, JSON.stringify(paid.body)).toBe(200);
  expect(paid.body.status).toBe('paid');
  return paid.body;
}
const lines = (inAccount: string) =>
  db.select().from(transactions).where(eq(transactions.accountId, inAccount)).all();
const links = () =>
  db
    .select({ out: transfers.outTransactionId, into: transfers.inTransactionId })
    .from(transfers)
    .all();
const paymentId = (paid: PaidOccurrence) => paid.transaction?.id ?? '';

it('adds the side that arrives and links the two', async () => {
  let paid: PaidOccurrence | undefined;
  const heard = await heardDuring(async () => {
    paid = await pay();
  });
  const [arrived] = lines(savings);
  expect(arrived).toMatchObject({ amount: 10_000, date: today, categoryId: transfer });
  expect(arrived).toMatchObject({ excludeFromPlan: true, excludeFromReports: true });
  expect(paid?.undo).toEqual({ addedIds: [arrived?.id], linked: null });
  expect(links()).toEqual([{ out: paid?.transaction?.id, into: arrived?.id }]);
  expect(heard).toEqual([[paid?.transaction?.id, arrived?.id]]);
});

it('takes the side that is there already, and undoing gives it back as it was', async () => {
  const food = addCategory(db, 'Food').id;
  const values = { accountId: savings, date: '2026-03-14', amount: 10_000, categoryId: food };
  const there = addTransaction(db, values, 'import').id;
  const paid = await pay();
  expect(lines(savings)).toMatchObject([{ id: there, categoryId: transfer }]);
  expect(links()).toEqual([{ out: paymentId(paid), into: there }]);
  expect(paid.undo).toMatchObject({ addedIds: [] });

  expect((await request('POST', '/transfers/undo', paid.undo.linked ?? {})).status).toBe(204);
  expect((await request('DELETE', `/transactions/${paymentId(paid)}`)).status).toBe(204);
  expect(lines(savings)).toMatchObject([{ id: there, categoryId: food, deletedAt: null }]);
  expect(links()).toEqual([]);
});

it.each([
  ['came six days later', { date: '2026-03-16' }],
  ['is of another amount', { amount: 10_001 }],
  ['was given another category by the owner', { date: today, isGift: true }],
])(
  'adds a side when the one that %s',
  async (_, { isGift, ...values }: Record<string, unknown>) => {
    const categoryId = isGift ? addCategory(db, 'Gifts').id : null;
    const line = { accountId: savings, date: today, amount: 10_000, categoryId, ...values };
    const other = addTransaction(db, line, isGift ? 'manual' : 'import').id;
    const { undo } = await pay();
    expect(undo.addedIds).toHaveLength(1);
    expect(links()).toMatchObject([{ into: undo.addedIds[0] }]);
    expect(lines(savings).find(({ id }) => id === other)).toMatchObject({ categoryId });
  },
);

it('leaves alone what is linked to something else', async () => {
  const card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
  const out = addTransaction(db, { accountId: card, date: today, amount: -10_000 }).id;
  const into = addTransaction(db, { accountId: savings, date: today, amount: 10_000 }).id;
  expect((await request('POST', '/transfers', { lineIds: [out, into] })).status).toBe(200);
  const { undo } = await pay();
  expect(undo.addedIds).toHaveLength(1);
  expect(links()).toHaveLength(2);
});

it('pays only the side it leaves when the other account is closed', async () => {
  const paid = await pay(() => {
    const closedAt = new Date().toISOString();
    db.update(accounts).set({ closedAt }).where(eq(accounts.id, savings)).run();
  });
  expect(paid.undo).toEqual({ addedIds: [], linked: null });
  expect(lines(accountId)).toHaveLength(1);
  expect(lines(savings)).toEqual([]);
});
