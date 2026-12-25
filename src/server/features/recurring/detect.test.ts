import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { expectedRefunds, transfers } from '../../../db/schema/index.ts';
import { seedBase } from '../../../db/seed/base.ts';
import { randomFor } from '../../../db/seed/index.ts';
import { seedRecurring } from '../../../db/seed/recurring.ts';
import type { DetectedSeries, SeriesCreate } from '../../../shared/recurring.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTransaction,
  createTestDb,
  requester,
  testApp,
} from '../../lib/testing.ts';
import { detectSeries } from './detect.ts';

const today = '2026-12-10';
let db: Db;
let call: ReturnType<typeof requester>;
let accountId: string;
let payeeId: string;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${today}T12:00:00`) });
  const test = testApp();
  db = test.db;
  call = requester(test.app, '/api/recurring');
  accountId = addAccount(db).id;
  payeeId = addPayee(db, 'Humming Walnut Music').id;
});
afterEach(() => {
  vi.useRealTimers();
});

const list = async (): Promise<DetectedSeries[]> => (await call('GET', '/detected')).body.detected;
/** One payment on the 4th of each of the last months, the latest one this month. */
function addMonthly(count: number, amount: number, values: object = {}) {
  for (let month = 13 - count; month <= 12; month++) {
    const date = `2026-${String(month).padStart(2, '0')}-04`;
    addTransaction(db, { accountId, payeeId, amount, date, ...values });
  }
}
const seriesOf = (found: DetectedSeries): SeriesCreate => {
  const { payeeName, kind, amount, schedule, startDate, matchMode } = found;
  return { payeeName, kind, amount, accountId: found.accountId, schedule, startDate, matchMode };
};

it('says what it found, with what a series needs', async () => {
  const categoryId = addCategory(db, 'Streaming').id;
  addMonthly(5, -1199, { categoryId });
  const [found, ...others] = await list();
  expect(others).toEqual([]);
  expect(found).toEqual({
    key: `${payeeId}:${accountId}:out:-1199`,
    payeeName: 'Humming Walnut Music',
    ...{ kind: 'subscription', amount: -1199, currency: 'CAD', accountId, categoryId },
    schedule: { every: 'month', interval: 1, days: [4] },
    ...{ startDate: '2026-08-04', matchMode: 'auto', count: 5 },
    ...{ excludeFromPlan: false, excludeFromReports: false },
    ...{ lastDate: '2026-12-04', nextDate: '2027-01-04' },
  });
});

it('is not proposed once it is a series, also after that has ended', async () => {
  addMonthly(5, -1199);
  const [found] = await list();
  if (!found) throw new Error('Nothing was found');
  const { status, body } = await call('POST', '', seriesOf(found));
  expect(status).toBe(201);
  expect(await list()).toEqual([]);
  await call('POST', `/${body.id}/end`);
  expect(await list()).toEqual([]);
  // Deleting it says nothing about the payments, so they can be proposed again.
  await call('DELETE', `/${body.id}`);
  expect(await list()).toEqual([found]);
});

it('finds nothing in the refunds that the owner waited for', async () => {
  addMonthly(5, 1199);
  expect(await list()).toHaveLength(1);
  const credits = db.query.transactions.findMany().sync();
  const refund = { accountId, amount: 1199, expectedDate: today };
  db.insert(expectedRefunds)
    .values(credits.map(({ id }) => ({ ...refund, transactionId: id })))
    .run();
  expect(await list()).toEqual([]);
});

it('stays dismissed when the price changes a little, and comes back when that is undone', async () => {
  addMonthly(5, -1199);
  const [found] = await list();
  const key = found?.key;
  expect((await call('POST', '/detected/dismiss', { key })).status).toBe(204);
  // Twice is no mistake: another window can do the same.
  expect((await call('POST', '/detected/dismiss', { key })).status).toBe(204);
  expect(await list()).toEqual([]);
  addTransaction(db, { accountId, payeeId, amount: -1299, date: '2027-01-04' });
  vi.setSystemTime(new Date('2027-01-05T12:00:00'));
  expect(await list()).toEqual([]);
  expect((await call('POST', '/detected/restore', { key })).status).toBe(204);
  expect(await list()).toMatchObject([{ amount: -1299, count: 6 }]);
});

it.each([
  ['goes up a lot', [-1499, -1499, -1499, -1499, -1499, -1499, -1499, -1499]],
  ['varies by now', [-1300, -1700, -2200, -1500, -2600, -1900, -2900, -2100]],
])('stays dismissed when the price %s', async (_, later) => {
  addMonthly(5, -1199);
  const [found] = await list();
  await call('POST', '/detected/dismiss', { key: found?.key });
  later.forEach((amount, index) => {
    addTransaction(db, { accountId, payeeId, amount, date: `2027-0${index + 1}-04` });
  });
  vi.setSystemTime(new Date('2027-08-05T12:00:00'));
  expect(await list()).toEqual([]);
  // It would be found if it was not for that.
  await call('POST', '/detected/restore', { key: found?.key });
  expect(await list()).toHaveLength(1);
});

it('proposes another bill of the same payee beside the one that was dismissed', async () => {
  addMonthly(5, -1199);
  const [found] = await list();
  await call('POST', '/detected/dismiss', { key: found?.key });
  addMonthly(5, -4500);
  expect(await list()).toMatchObject([{ amount: -4500 }]);
});

it.each([
  ['the plan', { excludeFromPlan: true }, [true, false]],
  ['reports', { excludeFromReports: true }, [true, true]],
])(
  'says when what it found is left out of %s, by itself or with its account',
  async (_, out, is) => {
    addMonthly(5, -1199, out);
    addMonthly(5, -1300, { accountId: addAccount(db, { name: 'Aside', ...out }).id });
    const found = await list();
    expect(found.map((each) => [each.excludeFromPlan, each.excludeFromReports])).toEqual([is, is]);
  },
);

it('does not call a date the next one that is paid already', async () => {
  addMonthly(5, -1199);
  vi.setSystemTime(new Date('2026-12-04T12:00:00'));
  expect(await list()).toMatchObject([{ lastDate: '2026-12-04', nextDate: '2027-01-04' }]);
  // Paid on the 2nd for the 4th.
  addTransaction(db, { accountId, payeeId, amount: -1199, date: '2027-01-02' });
  vi.setSystemTime(new Date('2027-01-03T12:00:00'));
  expect(await list()).toMatchObject([{ lastDate: '2027-01-02', nextDate: '2027-02-04' }]);
});

it('refuses a key that is none', async () => {
  for (const key of ['', 'x:y:out:any', `${payeeId}:${accountId}:out:1.5`]) {
    expect((await call('POST', '/detected/dismiss', { key })).status).toBe(400);
  }
});

it('leaves out what is deleted, a loan, a closed account and money from another account', async () => {
  const moves = addCategory(db, 'Transfer', { kind: 'transfer' }).id;
  addMonthly(5, -1000, { deletedAt: '2026-12-05T00:00:00Z' });
  addMonthly(5, -1100, { accountId: addAccount(db, { name: 'Loan', type: 'loan' }).id });
  const closedAt = '2026-12-05T00:00:00Z';
  addMonthly(5, -1200, { accountId: addAccount(db, { name: 'Old', closedAt }).id });
  addMonthly(5, 1300, { categoryId: moves });
  expect(await list()).toEqual([]);
  addMonthly(5, -1300, { categoryId: moves });
  expect(await list()).toMatchObject([{ kind: 'transfer', amount: -1300 }]);
});

it('leaves out the side of a transfer that arrives, whatever its category', async () => {
  const categoryId = addCategory(db, 'Side work', { kind: 'income' }).id;
  const savings = addAccount(db, { name: 'Savings' }).id;
  for (const month of ['08', '09', '10', '11', '12']) {
    const values = { payeeId, date: `2026-${month}-04` };
    const from = addTransaction(db, {
      ...values,
      accountId: savings,
      amount: -5000,
      payeeId: null,
    });
    const into = addTransaction(db, { ...values, accountId, amount: 5000, categoryId });
    db.insert(transfers).values({ outTransactionId: from.id, inTransactionId: into.id }).run();
  }
  expect(await list()).toEqual([]);
  db.delete(transfers).run();
  expect(await list()).toMatchObject([{ kind: 'income', amount: 5000 }]);
});

describe('in the demo data', () => {
  /** All that repeats there and is no series, and none of the shops, restaurants and trips. */
  const expected = [
    ...['income Boreal Heron Credit Union any', 'income Family Benefit auto'],
    'income Plaid Heron Studio any',
    'bill Toasty Badger Gas Co-op any',
    ...['subscription Copper Loon Bank auto', 'subscription Drowsy Teapot Cloud Storage auto'],
    ...['subscription Humming Walnut Music auto', 'subscription Paper Lantern Food Shelf auto'],
    ...['transfer Cash Back Card any', 'transfer Rainy Day Savings auto'],
    ...['transfer Rainy Day Savings auto', 'transfer Travel Card any'],
  ];

  it.each(['2026-12-24', '2027-03-01', '2028-02-29'])('finds what is left, on %s', (on) => {
    const demo = createTestDb();
    seedBase({ db: demo, today: on, random: randomFor('base') });
    seedRecurring({ db: demo, today: on, random: randomFor('recurring') });
    const found = detectSeries(demo, on);
    expect(found).toEqual(detectSeries(demo, on));
    expect(
      found.map(({ kind, payeeName, matchMode }) => `${kind} ${payeeName} ${matchMode}`),
    ).toEqual(expected);
  });
});
