import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  expectedRefunds,
  rules,
  transactions,
  transactionTags,
  transfers,
} from '../../../db/schema/index.ts';
import type { PaidOccurrence } from '../../../shared/recurring.ts';
import { fail } from '../../lib/errors.ts';
import {
  addAccount,
  addCategory,
  addTag,
  addTransaction,
  heardDuring,
  requester,
  testApp,
} from '../../lib/testing.ts';
import { linkWithUndo } from '../transfers/link.ts';

vi.mock('../transfers/link.ts', async (original) => {
  const actual = await original<typeof import('../transfers/link.ts')>();
  return { ...actual, linkWithUndo: vi.fn(actual.linkWithUndo) };
});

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
  const paid = await tryToPay(before);
  expect(paid.status, JSON.stringify(paid.body)).toBe(200);
  expect(paid.body.status).toBe('paid');
  return paid.body;
}
async function tryToPay(before = () => {}) {
  const made = await request('POST', '/recurring', {
    ...{ kind: 'transfer', payeeName: 'Rainy Day', amount: -10_000, accountId },
    ...{ toAccountId: savings, startDate: '2026-03-15' },
    schedule: { every: 'month', interval: 1, days: [15] },
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const query = `seriesId=${made.body.id}&from=2026-03-15&to=2026-03-15`;
  const { occurrences } = (await request('GET', `/recurring/occurrences?${query}`)).body;
  before();
  const values = { date: today, amount: -10_000 };
  return request('POST', `/recurring/occurrences/${occurrences[0].id}/pay`, values);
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

it('leaves a refund that the owner waited for, and adds the side', async () => {
  const values = { accountId: savings, date: today, amount: 10_000 };
  const refund = addTransaction(db, values, 'import').id;
  db.insert(expectedRefunds)
    .values({ accountId: savings, amount: 10_000, expectedDate: today, transactionId: refund })
    .run();
  const paid = await pay();
  expect(paid.undo.addedIds).toHaveLength(1);
  expect(links()).toEqual([{ out: paymentId(paid), into: paid.undo.addedIds[0] }]);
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

it('finds the side behind any number that are something else', async () => {
  const gifts = addCategory(db, 'Gifts').id;
  const values = { accountId: savings, amount: 10_000 };
  for (let i = 0; i < 6; i += 1) {
    addTransaction(db, { ...values, date: today, categoryId: gifts }, 'manual');
  }
  addTransaction(db, { ...values, date: '2026-03-07' }, 'import');
  const there = addTransaction(db, { ...values, date: '2026-03-09' }, 'import').id;
  const paid = await pay();
  expect(paid.undo.addedIds).toEqual([]);
  expect(links()).toEqual([{ out: paymentId(paid), into: there }]);
  expect(lines(savings)).toHaveLength(8);
});

it('leaves alone what is linked to something else', async () => {
  const card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
  const out = addTransaction(db, { accountId: card, date: today, amount: -10_000 }).id;
  const into = addTransaction(db, { accountId: savings, date: today, amount: 10_000 }).id;
  expect((await request('POST', '/transfers', { lineIds: [out, into] })).status).toBe(200);
  const { undo } = await pay();
  expect(undo.addedIds).toHaveLength(1);
  expect(links()).toHaveLength(2);
});

it.each([
  ['is closed', () => ({ closedAt: new Date().toISOString() })],
  ['has another currency by now', () => ({ currency: 'USD' as const })],
])('pays only the side it leaves when the other account %s', async (_, changes) => {
  const paid = await pay(() => {
    db.update(accounts).set(changes()).where(eq(accounts.id, savings)).run();
  });
  expect(paid.undo).toEqual({ addedIds: [], linked: null });
  expect(lines(accountId)).toHaveLength(1);
  expect(lines(savings)).toEqual([]);
});

const there = () =>
  addTransaction(db, { accountId: savings, date: today, amount: 10_000 }, 'import').id;

describe('when the two cannot be linked', () => {
  it('keeps the payment and leaves a side that is there as it was', async () => {
    const id = there();
    vi.mocked(linkWithUndo).mockImplementationOnce(() =>
      fail(422, 'No', { code: 'already_linked' }),
    );
    const paid = await pay();
    expect(paid.undo).toEqual({ addedIds: [], linked: null });
    expect(lines(accountId)).toMatchObject([{ id: paymentId(paid), amount: -10_000 }]);
    expect(lines(savings)).toMatchObject([{ id, categoryId: null }]);
    expect(links()).toEqual([]);
  });

  it('keeps the payment and the side that was added, and undoing takes back both', async () => {
    vi.mocked(linkWithUndo).mockImplementationOnce(() => fail(422, 'No', { code: 'other_amount' }));
    const { undo } = await pay();
    expect(lines(savings)).toMatchObject([{ id: undo.addedIds[0], amount: 10_000 }]);
    expect(links()).toEqual([]);
  });

  it('pays nothing at all when something else goes wrong', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    vi.mocked(linkWithUndo).mockImplementationOnce(() => {
      throw new Error('Broken');
    });
    expect((await tryToPay()).status).toBe(500);
    expect(db.select().from(transactions).all()).toEqual([]);
  });
});

describe('the rules of the owner', () => {
  const addRule = async (values: object) => {
    const made = await request('POST', '/rules', {
      ...{ name: 'Savings', conditions: { accountIds: [savings] } },
      ...values,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body.id as string;
  };
  const usesOf = (id: string) =>
    db.select().from(rules).where(eq(rules.id, id)).get()?.matchCount ?? null;

  it('are not counted for a side that was linked, and do not take its category later', async () => {
    const food = addCategory(db, 'Food').id;
    const rule = await addRule({ actions: { categoryId: food } });
    const values = { accountId: savings, date: today, amount: 10_000, originalDescription: 'TRF' };
    const side = addTransaction(db, values, 'import').id;
    await pay();
    expect(lines(savings)).toMatchObject([{ id: side, categoryId: transfer }]);
    expect(usesOf(rule)).toBe(0);

    const run = { ruleId: rule };
    const { token, matched, changed } = (await request('POST', '/rules/preview', run)).body;
    expect([matched, changed]).toEqual([1, 0]);
    await request('POST', '/rules/apply', { ...run, token });
    expect(lines(savings)).toMatchObject([{ id: side, categoryId: transfer }]);
    expect(usesOf(rule)).toBe(0);
  });

  it('run on what is added when they are for entries by hand', async () => {
    const trip = addTag(db, 'Trip').id;
    const rule = await addRule({ actions: { addTagIds: [trip] }, applyToManual: true });
    const { undo } = await pay();
    const tagged = db.select().from(transactionTags).all();
    expect(tagged).toEqual([{ transactionId: undo.addedIds[0], tagId: trip }]);
    expect(usesOf(rule)).toBe(1);
  });

  it('run on the payment itself', async () => {
    const trip = addTag(db, 'Trip').id;
    const conditions = { accountIds: [accountId] };
    await addRule({ conditions, actions: { addTagIds: [trip] }, applyToManual: true });
    const { transaction } = await pay();
    const tagged = db.select().from(transactionTags).all();
    expect(tagged).toEqual([{ transactionId: transaction?.id, tagId: trip }]);
  });

  it('do not run on a side that was there, which is announced together with the payment', async () => {
    const trip = addTag(db, 'Trip').id;
    await addRule({ actions: { addTagIds: [trip] }, applyToManual: true });
    const id = there();
    let paid: PaidOccurrence | undefined;
    const heard = await heardDuring(async () => {
      paid = await pay();
    });
    expect(heard).toEqual([[paid?.transaction?.id, id].toSorted()]);
    expect(links()).toHaveLength(1);
    expect(db.select().from(transactionTags).all()).toEqual([]);
  });
});
