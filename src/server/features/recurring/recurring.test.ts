import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { accounts, recurringSeries, transactions } from '../../../db/schema/index.ts';
import { addDays, addMonths } from '../../../shared/dates.ts';
import type { Schedule } from '../../../shared/recurrence.ts';
import type {
  Occurrence,
  OccurrenceQuery,
  PaymentCandidate,
  RecurringList,
  Series,
  SeriesCreate,
  TransactionLinks,
} from '../../../shared/recurring.ts';
import { monthsAhead, totalRanges } from '../../../shared/recurring.ts';
import { changePreferences } from '../../lib/preferences.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTransaction,
  heardDuring,
  requester,
  testApp,
} from '../../lib/testing.ts';
import { withoutTaken } from './generate.ts';
import { keepUp } from './series.ts';

const today = '2026-03-10';
let app: ReturnType<typeof testApp>['app'];
let db: Db;
let call: ReturnType<typeof requester>;
let accountId: string;
let payeeId: string;

const goTo = (date: string) => vi.setSystemTime(new Date(`${date}T12:00:00`));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  goTo(today);
  ({ app, db } = testApp());
  call = requester(app, '/api/recurring');
  accountId = addAccount(db).id;
  payeeId = addPayee(db, 'Brick Parsnip Rentals').id;
});
afterEach(() => {
  vi.useRealTimers();
});

const rent = (values: Partial<SeriesCreate> = {}): SeriesCreate => ({
  kind: 'bill',
  payeeName: 'Brick Parsnip Rentals',
  amount: -100_000,
  accountId,
  schedule: { every: 'month', interval: 1, days: [15] },
  startDate: '2026-03-15',
  ...values,
});
async function create(values: Partial<SeriesCreate> = {}): Promise<Series> {
  const { status, body } = await call('POST', '', rent(values));
  expect(status, JSON.stringify(body)).toBe(201);
  return body;
}
async function list(query: OccurrenceQuery = {}): Promise<Occurrence[]> {
  const { body } = await call('GET', `/occurrences?${new URLSearchParams(query)}`);
  return body.occurrences;
}
const dates = async (query: OccurrenceQuery = {}) =>
  (await list(query)).map((each) => each.dueDate);
const overview = async () => (await call('GET', '')).body as RecurringList;
const seriesNow = async (id: string) => (await call('GET', `/${id}`)).body as Series;
async function at(dueDate: string): Promise<Occurrence> {
  const found = (await list({ from: dueDate, to: dueDate }))[0];
  if (!found) throw new Error(`Nothing is due on ${dueDate}`);
  return found;
}
const pay = (date: string, amount = -100_000) =>
  addTransaction(db, { accountId, payeeId, date, amount }).id;
const linkOf = (id: string) =>
  db.select().from(transactions).where(eq(transactions.id, id)).get()?.recurringOccurrenceId;
/** Adds a transaction the way the register does. */
const enter = async (values: object) =>
  (await requester(app, '/api/transactions')('POST', '', { accountId, ...values })).body;
const register = (method: string, path: string, body?: object) =>
  requester(app, '/api/transactions')(method, path, body);

describe('series', () => {
  it('starts with 13 months of occurrences and shows the next one', async () => {
    const series = await create();
    expect(series).toMatchObject({
      name: 'Brick Parsnip Rentals',
      payeeId,
      currency: 'CAD',
      matchMode: 'auto',
      ended: false,
      problem: null,
      overdueCount: 0,
      next: { dueDate: '2026-03-15', amount: -100_000 },
    });
    const all = await dates();
    expect(all).toHaveLength(13);
    expect(all.at(-1)).toBe('2027-03-15');
  });

  it('refuses what cannot be a series', async () => {
    const income = addCategory(db, 'Pay', { kind: 'income' }).id;
    const usd = addAccount(db, { name: 'US', currency: 'USD' }).id;
    const missing = '019b0000-0000-7000-8000-000000000000';
    const code = async (values: Partial<SeriesCreate>) => {
      const { status, body } = await call('POST', '', rent(values));
      return [status, body.error?.code];
    };
    expect(await code({ amount: 100 })).toEqual([422, 'wrong_direction']);
    expect(await code({ kind: 'income' })).toEqual([422, 'wrong_direction']);
    expect(await code({ amount: 0 })).toEqual([400, 'validation']);
    expect(await code({ kind: 'transfer' })).toEqual([422, 'no_destination']);
    expect(await code({ kind: 'transfer', toAccountId: accountId })).toEqual([422, 'same_account']);
    expect((await code({ toAccountId: usd }))[0]).toBe(422);
    expect((await code({ accountId: missing }))[0]).toBe(422);
    expect((await code({ categoryId: missing }))[0]).toBe(422);
    const savings = addAccount(db, { name: 'Savings' }).id;
    expect(await code({ kind: 'transfer', toAccountId: savings, categoryId: income })).toEqual([
      422,
      'wrong_category',
    ]);
    expect(await code({ endDate: '2026-03-14' })).toEqual([422, 'ends_first']);
    expect(await dates()).toEqual([]);
  });

  it('gives a transfer the category for transfers, or for card payments', async () => {
    const transfer = addCategory(db, 'Moves', { kind: 'transfer', systemKey: 'transfer' }).id;
    const values = { kind: 'transfer' as const };
    const savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
    const card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
    expect((await create({ ...values, toAccountId: card })).categoryId).toBe(transfer);
    const payment = addCategory(db, 'Card', { kind: 'transfer', systemKey: 'card_payment' }).id;
    expect((await create({ ...values, toAccountId: card })).categoryId).toBe(payment);
    expect((await create({ ...values, toAccountId: savings })).categoryId).toBe(transfer);
  });

  it('finds what was paid in the year before, and leaves out what was not', async () => {
    const paid = ['2024-12-15', '2025-11-16', '2026-01-14', '2026-02-15'].map((date) => pay(date));
    await create({ startDate: '2010-01-15' });
    expect(await dates({ to: today })).toEqual(['2025-11-15', '2026-01-15', '2026-02-15']);
    expect(await list({ status: 'open', to: today })).toEqual([]);
    expect(linkOf(paid[0] ?? '')).toBeNull();
    expect((await at('2026-01-15')).transaction).toMatchObject({ id: paid[2], date: '2026-01-14' });
  });

  it('keeps a recent date that is not paid yet, and a single bill however old', async () => {
    await create({
      startDate: '2026-02-28',
      schedule: { every: 'month', interval: 1, days: [28] },
    });
    expect(await list({ status: 'open', to: today })).toMatchObject([
      { dueDate: '2026-02-28', overdue: true },
    ]);
    await create({ startDate: '2025-06-01', schedule: { every: 'once' } });
    expect(await dates({ to: '2025-12-31' })).toEqual(['2025-06-01']);
  });

  it('ends with its history, and can go on again', async () => {
    const { id } = await create({
      startDate: '2026-03-01',
      schedule: { every: 'week', interval: 1 },
    });
    const [first, second] = [await at('2026-03-01'), await at('2026-03-08')];
    pay('2026-03-01');
    await call('POST', `/occurrences/${first.id}/dismiss`);
    await call('PATCH', `/occurrences/${(await at('2026-03-22')).id}`, { amount: -5 });
    goTo('2026-03-15');
    const { body } = await call('POST', `/${id}/end`);
    // It is due today for the last time, so tomorrow it is over.
    expect(body).toMatchObject({ endDate: '2026-03-15', ended: false });
    expect(await dates()).toEqual(['2026-03-01', '2026-03-08', '2026-03-15']);
    expect((await call('POST', `/${id}/end`)).status).toBe(200);
    goTo('2026-04-20');
    keepUp(db, '2026-04-20');
    expect(await seriesNow(id)).toMatchObject({ ended: true, next: null, yearly: 0 });
    expect(await dates()).toHaveLength(3);
    expect((await at('2026-03-08')).id).toBe(second.id);

    await call('PATCH', `/${id}`, { endDate: null });
    expect((await dates({ from: '2026-03-16' })).slice(0, 2)).toEqual(['2026-04-26', '2026-05-03']);
  });

  it('is deleted with its occurrences, while the transactions stay', async () => {
    const { id } = await create();
    const transactionId = pay('2026-03-14');
    keepUp(db, today);
    expect(linkOf(transactionId)).toBeTruthy();
    const heard = await heardDuring(() => call('DELETE', `/${id}`));
    expect(heard).toEqual([[transactionId]]);
    expect(linkOf(transactionId)).toBeNull();
    expect(await dates()).toEqual([]);
    expect((await call('DELETE', `/${id}`)).status).toBe(404);
  });
});

describe('generation', () => {
  it('adds only the new days at the end, and nothing the second time', async () => {
    await create({ schedule: { every: 'week', interval: 1 }, startDate: '2026-03-12' });
    const before = await list();
    keepUp(db, today);
    expect(await list()).toEqual(before);
    keepUp(db, addDays(today, 21));
    const after = await list();
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.slice(before.length).map((each) => each.dueDate)).toEqual([
      '2027-04-15',
      '2027-04-22',
      '2027-04-29',
    ]);
  });

  it('leaves no gap when the app was not running for years', async () => {
    await create();
    goTo('2029-05-01');
    keepUp(db, '2029-05-01');
    expect(await dates()).toHaveLength(12 * 4 + 3);
  });

  it('regenerates only what is open and unchanged when the schedule changes', async () => {
    const { id } = await create({
      startDate: '2026-02-28',
      schedule: { every: 'week', interval: 1 },
    });
    const overdue = await at('2026-03-07');
    pay('2026-03-14');
    keepUp(db, today);
    const paid = await at('2026-03-14');
    const dismissed = await at('2026-03-28');
    await call('POST', `/occurrences/${dismissed.id}/dismiss`);
    const moved = await at('2026-04-04');
    await call('PATCH', `/occurrences/${moved.id}`, { dueDate: '2026-04-06', amount: -90_000 });
    const others = await list({ from: '2026-04-11' });

    await call('PATCH', `/${id}`, { schedule: { every: 'week', interval: 1, weekdays: [1] } });
    const after = await list();
    expect(after.slice(0, 8).map((each) => [each.dueDate, each.status, each.amount])).toEqual([
      ['2026-02-28', 'open', -100_000],
      ['2026-03-07', 'open', -100_000],
      ['2026-03-14', 'paid', -100_000],
      ['2026-03-23', 'open', -100_000],
      ['2026-03-28', 'dismissed', -100_000],
      ['2026-04-06', 'open', -90_000],
      ['2026-04-13', 'open', -100_000],
      ['2026-04-20', 'open', -100_000],
    ]);
    expect(after[1]?.id).toBe(overdue.id);
    expect(after[2]?.id).toBe(paid.id);
    expect(after[5]).toMatchObject({ id: moved.id, scheduledDate: '2026-04-04', edited: true });
    const gone = new Set(others.map((each) => each.id));
    expect(after.filter((each) => gone.has(each.id))).toEqual([]);

    // The same schedule again changes nothing, and the one before brings its dates back.
    await call('PATCH', `/${id}`, { schedule: { every: 'week', interval: 1, weekdays: [1] } });
    expect(await list()).toEqual(after);
  });

  it('keeps the record of a date that is in both schedules', async () => {
    const { id } = await create({ schedule: { every: 'month', interval: 1, days: [15, 28] } });
    const kept = await at('2026-04-15');
    await call('PATCH', `/${id}`, { schedule: { every: 'month', interval: 1, days: [15] } });
    expect(await at('2026-04-15')).toEqual(kept);
    expect((await dates()).filter((date) => date.endsWith('28'))).toEqual([]);
  });

  it('lets a kept occurrence stand for the nearest new date', () => {
    const months = ['2026-01-05', '2026-02-05', '2026-03-05'];
    expect(withoutTaken(months, ['2026-01-01'])).toEqual(['2026-02-05', '2026-03-05']);
    expect(withoutTaken(months, ['2026-01-16', '2026-02-15'])).toEqual([
      '2026-01-05',
      '2026-03-05',
    ]);
    // Two of them never stand for the same date.
    expect(withoutTaken(months, ['2026-01-04', '2026-01-05', '2026-01-06'])).toEqual(
      months.slice(1),
    );
    const weeks = ['2026-01-05', '2026-01-12', '2026-01-19'];
    expect(withoutTaken(weeks, ['2026-01-09'])).toEqual(['2026-01-05', '2026-01-19']);
    expect(withoutTaken(weeks, ['2026-01-01'])).toEqual(weeks);
    expect(withoutTaken([], ['2026-01-01'])).toEqual([]);
  });

  it('gives a new amount to what is still to come, and keeps it for what was due', async () => {
    const { id } = await create({
      startDate: '2026-03-01',
      schedule: { every: 'week', interval: 1 },
    });
    const own = await at('2026-03-29');
    await call('PATCH', `/occurrences/${own.id}`, { amount: -1 });
    await call('PATCH', `/${id}`, { amount: -110_000 });
    const amounts = (await list({ to: '2026-04-05' })).map((each) => each.amount);
    expect(amounts).toEqual([-100_000, -100_000, -110_000, -110_000, -1, -110_000]);
    // Null goes back to the series.
    const { body } = await call('PATCH', `/occurrences/${own.id}`, { amount: null });
    expect(body).toMatchObject({ amount: -110_000, edited: false });
  });

  it('is called after its payee until it gets a name', async () => {
    const { id } = await create();
    const nameAfter = async (changes: object) => (await call('PATCH', `/${id}`, changes)).body.name;
    expect(await nameAfter({ amount: -5 })).toBe('Brick Parsnip Rentals');
    expect(await nameAfter({ payeeName: 'Tin Parsnip' })).toBe('Tin Parsnip');
    expect(await nameAfter({ name: 'Rent' })).toBe('Rent');
    expect(await nameAfter({ payeeName: 'Brass Parsnip' })).toBe('Rent');
    expect(await nameAfter({ name: null })).toBe('Brass Parsnip');
  });

  it('refuses a change of direction or currency', async () => {
    const { id } = await create();
    const usd = addAccount(db, { name: 'US', currency: 'USD' }).id;
    const code = async (changes: object) =>
      (await call('PATCH', `/${id}`, changes)).body.error?.code;
    expect(await code({ kind: 'income', amount: 100 })).toBe('direction_changed');
    expect(await code({ accountId: usd })).toBe('currency_changed');
    expect(await code({ amount: 100 })).toBe('wrong_direction');
    expect(await code({ kind: 'subscription' })).toBeUndefined();
  });
});

describe('matching', () => {
  it('links a transaction that is entered, imported or corrected', async () => {
    await create();
    const entered = await enter({
      date: '2026-03-13',
      amount: -101_500,
      payeeName: 'brick parsnip rentals',
    });
    expect(await at('2026-03-15')).toMatchObject({
      status: 'paid',
      amount: -101_500,
      expected: -100_000,
      transaction: { id: entered.id, date: '2026-03-13', amount: -101_500 },
    });
    expect(entered.recurringOccurrenceId).toBe((await at('2026-03-15')).id);

    const unknown = await enter({ date: '2026-04-15', amount: -100_000 });
    expect(linkOf(unknown.id)).toBeNull();
    const heard = await heardDuring(() =>
      register('PATCH', `/${unknown.id}`, { payeeName: 'Brick Parsnip Rentals' }),
    );
    expect(heard).toEqual([[unknown.id]]);
    expect(linkOf(unknown.id)).toBe((await at('2026-04-15')).id);
  });

  it('matches by the amount of an occurrence that has its own', async () => {
    await create({ matchMode: 'exact' });
    await call('PATCH', `/occurrences/${(await at('2026-03-15')).id}`, { amount: -120_000 });
    const [usual, own] = [pay('2026-03-15'), pay('2026-03-16', -120_000)];
    keepUp(db, today);
    expect(linkOf(usual)).toBeNull();
    expect(linkOf(own)).toBe((await at('2026-03-15')).id);
  });

  it('uses the total of a split and never one of its parts', async () => {
    await create({ matchMode: 'exact' });
    const parts = [{ amount: -100_000 }, { amount: -5_000 }];
    const values = { accountId, payeeId, date: '2026-03-15' };
    addTransaction(db, { ...values, amount: -105_000, parts });
    keepUp(db, today);
    expect((await at('2026-03-15')).status).toBe('open');
    const halves = [{ amount: -40_000 }, { amount: -60_000 }];
    const { id } = addTransaction(db, { ...values, amount: -100_000, parts: halves });
    keepUp(db, today);
    expect((await at('2026-03-15')).transaction?.id).toBe(id);
  });

  it('matches transfers and what is left out of reports', async () => {
    const transfer = addCategory(db, 'Moves', { kind: 'transfer', systemKey: 'transfer' }).id;
    const savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
    await create({ kind: 'transfer', toAccountId: savings });
    const { id } = addTransaction(db, {
      ...{ accountId, payeeId, date: '2026-03-15', amount: -100_000, categoryId: transfer },
      excludeFromReports: true,
    });
    keepUp(db, today);
    expect((await at('2026-03-15')).transaction?.id).toBe(id);
  });

  it('opens an occurrence again when its transaction is deleted, and links it when restored', async () => {
    await create();
    const { id } = await enter({
      date: '2026-03-15',
      amount: -100_000,
      payeeName: 'Brick Parsnip Rentals',
    });
    const occurrence = await at('2026-03-15');
    await register('DELETE', `/${id}`);
    expect(await at('2026-03-15')).toMatchObject({ status: 'open', transaction: null });
    keepUp(db, today);
    expect((await at('2026-03-15')).status).toBe('open');
    await register('POST', `/${id}/restore`);
    expect(await at('2026-03-15')).toEqual(occurrence);
  });

  it('links a restored transaction only if it still matches and nothing else has paid', async () => {
    const series = await create();
    const values = { date: '2026-03-15', amount: -100_000, payeeName: 'Brick Parsnip Rentals' };
    const { id } = await enter(values);
    await register('DELETE', `/${id}`);
    await call('PATCH', `/${series.id}`, { payeeName: 'Someone else' });
    await register('POST', `/${id}/restore`);
    expect(linkOf(id)).toBeNull();

    await call('PATCH', `/${series.id}`, { payeeName: values.payeeName });
    expect(linkOf(id)).toBe((await at('2026-03-15')).id);
    await register('DELETE', `/${id}`);
    const other = await enter(values);
    await register('POST', `/${id}/restore`);
    expect((await at('2026-03-15')).transaction?.id).toBe(other.id);
    expect(linkOf(id)).toBeNull();
  });

  it('follows a merged payee, and says when the payee or the account is gone', async () => {
    const { id } = await create();
    const other = addPayee(db, 'Brick Parsnip Inc');
    const { id: transactionId } = addTransaction(db, {
      ...{ accountId, payeeId: other.id, date: '2026-03-15', amount: -100_000 },
    });
    const payees = requester(app, '/api/payees');
    await payees('POST', '/merge', { fromIds: [payeeId], toId: other.id });
    keepUp(db, today);
    expect(linkOf(transactionId)).toBe((await at('2026-03-15')).id);
    expect(await seriesNow(id)).toMatchObject({ payeeName: 'Brick Parsnip Inc', problem: null });

    await payees('DELETE', `/${other.id}`);
    expect(await seriesNow(id)).toMatchObject({ payeeId: null, problem: 'no_payee' });
    expect((await at('2026-03-15')).status).toBe('paid');
    db.update(accounts).set({ closedAt: today }).where(eq(accounts.id, accountId)).run();
    expect((await seriesNow(id)).problem).toBe('account_closed');
  });

  it('opens what was paid from an account that is deleted, and drops the series of one', async () => {
    const card = addAccount(db, { name: 'Card', type: 'credit_card' });
    await create();
    await create({ accountId: card.id, name: 'On the card' });
    const { id } = addTransaction(db, { accountId: card.id, date: '2026-01-01', amount: -7 });
    const [occurrence] = await list({ from: '2026-03-15', to: '2026-03-15' });
    await call('POST', `/occurrences/${occurrence?.id}/link`, { transactionId: id });
    const accountsApi = requester(app, '/api/accounts');
    expect((await accountsApi('DELETE', `/${card.id}`, { name: 'Card' })).status).toBe(204);
    const { series } = await overview();
    expect(series).toHaveLength(1);
    expect(await list({ from: '2026-03-15', to: '2026-03-15' })).toMatchObject([
      { status: 'open', transaction: null },
    ]);
  });
});

describe('undoing a change of payee in bulk', () => {
  const other = (date: string) =>
    addTransaction(db, { accountId, payeeId: addPayee(db, 'Tern Cafe').id, date, amount: -100_000 })
      .id;
  const rename = async (id: string, payeeName: string) =>
    (
      await register('POST', '/bulk', {
        target: { kind: 'rows', ids: [id] },
        changes: { payeeName },
      })
    ).body.undo;
  const undo = async (lines: object) => (await register('POST', '/bulk/undo', lines)).body;

  it('opens the bill again that the change made it pay', async () => {
    await create();
    const id = other('2026-03-14');
    const change = await rename(id, 'Brick Parsnip Rentals');
    expect(linkOf(id)).toBe((await at('2026-03-15')).id);
    expect(await undo(change)).toEqual({ changed: 1, stayed: 0 });
    expect(linkOf(id)).toBeNull();
    expect((await at('2026-03-15')).status).toBe('open');
    // It was not turned down, so the same change matches it again.
    await rename(id, 'Brick Parsnip Rentals');
    expect((await at('2026-03-15')).status).toBe('paid');
  });

  it('keeps a link from before the change, and one that the owner made since', async () => {
    await create();
    const [paid, byHand] = [pay('2026-03-14'), other('2026-04-20')];
    await register('PATCH', `/${paid}`, { notes: 'March' });
    const [march, april] = [await at('2026-03-15'), await at('2026-04-15')];
    expect(linkOf(paid)).toBe(march.id);
    const ofPaid = await rename(paid, 'Corner Shop');
    const ofOther = await rename(byHand, 'Corner Shop');
    await call('POST', `/occurrences/${april.id}/link`, { transactionId: byHand });
    expect(await undo(ofPaid)).toEqual({ changed: 1, stayed: 0 });
    expect(await undo(ofOther)).toEqual({ changed: 1, stayed: 0 });
    expect([linkOf(paid), linkOf(byHand)]).toEqual([march.id, april.id]);
    expect((await at('2026-04-15')).status).toBe('paid');
  });
});

describe('one occurrence', () => {
  it('is marked as paid with a transaction like one entered by hand', async () => {
    const rentCategory = addCategory(db, 'Rent').id;
    await create({ categoryId: rentCategory, excludeFromReports: true });
    const { id } = await at('2026-03-15');
    let paid: Occurrence | undefined;
    const heard = await heardDuring(async () => {
      const values = { date: '2026-03-09', amount: -99_000 };
      paid = (await call('POST', `/occurrences/${id}/pay`, values)).body;
    });
    expect(paid).toMatchObject({ status: 'paid', amount: -99_000, dueDate: '2026-03-15' });
    expect(heard).toEqual([[paid?.transaction?.id]]);
    const row = db.select().from(transactions).get();
    expect(row).toMatchObject({
      ...{ accountId, payeeId, categoryId: rentCategory, date: '2026-03-09', amount: -99_000 },
      ...{ recurringOccurrenceId: id, reviewed: true, status: 'cleared', categorySource: 'manual' },
      ...{ excludeFromPlan: false, excludeFromReports: true },
    });
    expect(row?.manualFields).toEqual(
      expect.arrayContaining(['payee', 'category', 'excludeFromReports']),
    );
    const again = await call('POST', `/occurrences/${id}/pay`, { date: today, amount: -1 });
    expect(again).toMatchObject({ status: 409, body: { error: { code: 'is_paid' } } });
  });

  it('is marked as paid for a transfer out of plan and reports, on both sides', async () => {
    addCategory(db, 'Moves', { kind: 'transfer', systemKey: 'transfer' });
    const savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
    const { categoryId } = await create({ kind: 'transfer', toAccountId: savings });
    const { id } = await at('2026-03-15');
    await call('POST', `/occurrences/${id}/pay`, { date: today, amount: -100_000 });
    const isOut = {
      ...{ categoryId, excludeFromPlan: true, excludeFromReports: true },
      derivedExclusions: ['excludeFromPlan', 'excludeFromReports'],
    };
    expect(db.select().from(transactions).all()).toMatchObject([
      { ...isOut, accountId, amount: -100_000 },
      { ...isOut, accountId: savings, amount: 100_000 },
    ]);
  });

  it('is listed while it is open, and once it is settled only from a given date', async () => {
    await create();
    const settledFrom = '2026-04-01';
    const early = ['2026-03-15', '2026-04-15'];
    expect(await dates({ settledFrom, to: '2026-04-30' })).toEqual(early);
    for (const date of early) await call('POST', `/occurrences/${(await at(date)).id}/dismiss`);
    expect(await dates({ settledFrom, to: '2026-05-31' })).toEqual(['2026-04-15', '2026-05-15']);
  });

  it('is listed by the day it was paid, however long before or after that it was due', async () => {
    goTo('2025-12-10');
    await create({ startDate: '2025-12-15' });
    goTo(today);
    const settledFrom = addDays(today, -30);
    const due = ['2025-12-15', '2026-01-15', '2026-05-15'];
    const paidOn = [today, addDays(today, -31), addDays(today, -30)];
    for (const [index, date] of due.entries()) {
      const values = { date: paidOn[index], amount: -100_000 };
      const { status } = await call('POST', `/occurrences/${(await at(date)).id}/pay`, values);
      expect(status).toBe(200);
    }
    const shown = await list({ settledFrom, to: '2026-04-30' });
    expect(shown.filter(({ status }) => status === 'paid').map(({ dueDate }) => dueDate)).toEqual([
      '2025-12-15',
      '2026-05-15',
    ]);
  });

  it('is unlinked from the transaction that was meant, or not at all', async () => {
    await create({ matchMode: 'exact' });
    const { id } = await at('2026-03-15');
    const [first, second] = [1, 2].map(
      (amount) => addTransaction(db, { accountId, date: today, amount: -amount }).id,
    );
    await call('POST', `/occurrences/${id}/link`, { transactionId: first });
    await call('POST', `/occurrences/${id}/unlink`);
    await call('POST', `/occurrences/${id}/link`, { transactionId: second });
    const late = await call('POST', `/occurrences/${id}/unlink?transactionId=${first}`);
    expect(late).toMatchObject({ status: 409, body: { error: { code: 'other_payment' } } });
    expect((await at('2026-03-15')).transaction?.id).toBe(second);
    const meant = await call('POST', `/occurrences/${id}/unlink?transactionId=${second}`);
    expect(meant.body.status).toBe('open');
  });

  it('is not found when its series is not', async () => {
    const { id } = await create();
    expect((await call('GET', `/occurrences?seriesId=${id}&to=2020-01-01`)).status).toBe(200);
    await call('DELETE', `/${id}`);
    expect((await call('GET', `/occurrences?seriesId=${id}`)).status).toBe(404);
  });

  it('is dismissed and restored, and is then matched again', async () => {
    await create();
    const { id } = await at('2026-03-15');
    expect((await call('POST', `/occurrences/${id}/dismiss`)).body.status).toBe('dismissed');
    const transactionId = pay('2026-03-15');
    keepUp(db, today);
    expect(linkOf(transactionId)).toBeNull();
    expect((await call('POST', `/occurrences/${id}/dismiss`)).status).toBe(409);
    expect((await call('POST', `/occurrences/${id}/restore`)).body).toMatchObject({
      status: 'paid',
      transaction: { id: transactionId },
    });
    expect((await call('POST', `/occurrences/${id}/restore`)).status).toBe(409);
  });

  it('is unlinked by hand for good, also when the series changes', async () => {
    const { id: seriesId } = await create({ schedule: { every: 'week', interval: 1 } });
    const transactionId = pay('2026-03-15');
    keepUp(db, today);
    const { id } = await at('2026-03-15');
    const heard = await heardDuring(() => call('POST', `/occurrences/${id}/unlink`));
    expect(heard).toEqual([[transactionId]]);
    // Not even to the week after, which it would fit as well.
    expect(await list({ status: 'paid' })).toEqual([]);
    for (const weekday of [1, 2]) {
      const schedule = { every: 'week', interval: 1, weekdays: [weekday] };
      await call('PATCH', `/${seriesId}`, { schedule });
      keepUp(db, today);
      expect(linkOf(transactionId)).toBeNull();
    }
    // Until the owner links it after all.
    const [first] = await list({ status: 'open' });
    const link = `/occurrences/${first?.id}/link`;
    expect((await call('POST', link, { transactionId })).body.status).toBe('paid');
    await register('DELETE', `/${transactionId}`);
    await register('POST', `/${transactionId}/restore`);
    expect(linkOf(transactionId)).toBe(first?.id);
  });

  it('keeps a link made by hand, also when the transaction is deleted and restored', async () => {
    await create({ matchMode: 'exact' });
    const { id } = await at('2026-03-15');
    const transactionId = addTransaction(db, { accountId, date: '2026-01-02', amount: -7 }).id;
    await call('POST', `/occurrences/${id}/link`, { transactionId });
    keepUp(db, today);
    await register('PATCH', `/${transactionId}`, { amount: -8 });
    expect(await at('2026-03-15')).toMatchObject({ status: 'paid', amount: -8 });

    await register('DELETE', `/${transactionId}`);
    expect((await at('2026-03-15')).status).toBe('open');
    await register('POST', `/${transactionId}/restore`);
    expect((await at('2026-03-15')).transaction?.id).toBe(transactionId);

    // Not when it was dismissed or paid in the meantime.
    await register('DELETE', `/${transactionId}`);
    await call('POST', `/occurrences/${id}/dismiss`);
    await register('POST', `/${transactionId}/restore`);
    expect(await at('2026-03-15')).toMatchObject({ status: 'dismissed', transaction: null });
    expect(linkOf(transactionId)).toBeNull();
  });

  it('is linked only to a whole transaction in the same currency and direction', async () => {
    await create();
    const { id } = await at('2026-03-15');
    const next = await at('2026-04-15');
    const usd = addAccount(db, { name: 'US', currency: 'USD' }).id;
    const link = async (transactionId: string, to = id) => {
      const { status, body } = await call('POST', `/occurrences/${to}/link`, { transactionId });
      return [status, body.error?.code];
    };
    const add = (values: object) =>
      addTransaction(db, { accountId, amount: -5, date: '2026-01-01', ...values }).id;
    expect(await link(add({ accountId: usd }))).toEqual([422, 'wrong_currency']);
    expect(await link(add({ amount: 5 }))).toEqual([422, 'wrong_direction']);
    expect((await link(add({ deletedAt: '2026-01-01T00:00:00Z' })))[0]).toBe(422);
    const split = add({ amount: -9, parts: [{ amount: -4 }, { amount: -5 }] });
    const part = db.select().from(transactions).where(eq(transactions.parentId, split)).get();
    expect((await link(part?.id ?? ''))[0]).toBe(422);
    expect((await link(split))[0]).toBe(200);
    expect(await link(split, next.id)).toEqual([409, 'already_linked']);
    expect(await link(add({}))).toEqual([409, 'is_paid']);
  });

  it('offers what can be linked to it, the nearest first, with a lead for its payee', async () => {
    await create({ matchMode: 'exact' });
    const { id } = await at('2026-03-15');
    const other = addPayee(db, 'Épicerie du Coin').id;
    const add = (name: string, values: object) =>
      [name, addTransaction(db, { accountId, amount: -5, ...values }).id] as const;
    const usd = addAccount(db, { name: 'US', currency: 'USD' }).id;
    const savings = addAccount(db, { name: 'Savings' }).id;
    const names = new Map(
      [
        add('far, same payee', { date: '2024-01-01', payeeId }),
        add('same payee', { date: '2026-04-04', payeeId }),
        add('nearest', { date: '2026-03-14', payeeId: other }),
        add('near, bank text', { date: '2026-03-18', originalDescription: 'PARSNIP 12' }),
        add('other account', { date: '2026-03-20', accountId: savings }),
        add('split', { date: '2026-02-01', parts: [{ amount: -2 }, { amount: -3 }] }),
        add('dollars', { accountId: usd }),
        add('money in', { amount: 5 }),
        add('deleted', { deletedAt: '2026-01-01T00:00:00Z' }),
      ].map(([name, transaction]) => [transaction, name]),
    );
    const offered = async (query = '') => {
      const { body } = await call('GET', `/occurrences/${id}/payments${query}`);
      return (body as PaymentCandidate[]).map((each) => names.get(each.id));
    };
    const everything = [
      ...['same payee', 'nearest', 'near, bank text', 'other account', 'split'],
      'far, same payee',
    ];
    expect(await offered()).toEqual(everything);
    expect(await offered('?text=EPICERIE')).toEqual(['nearest']);
    expect(await offered('?text=parsnip')).toEqual([
      'same payee',
      'near, bank text',
      'far, same payee',
    ]);
    const [first] = (await call('GET', `/occurrences/${id}/payments`)).body;
    expect(first).toMatchObject({ name: 'Brick Parsnip Rentals', amount: -5, accountId });

    await call('POST', `/occurrences/${id}/link`, { transactionId: first.id });
    expect(await offered()).toEqual(everything.slice(1));
  });

  it('offers a transaction the nearest open occurrence of each series', async () => {
    const rentId = (await create({ matchMode: 'exact' })).id;
    const other = { payeeName: 'Tin Walrus Internet', matchMode: 'exact' as const };
    const internetId = (
      await create({
        ...other,
        startDate: '2026-03-19',
        schedule: { every: 'month', interval: 1, days: [19] },
        amount: -500,
      })
    ).id;
    await create({ ...other, kind: 'income', amount: 500 });
    await create({ ...other, accountId: addAccount(db, { name: 'US', currency: 'USD' }).id });
    const id = pay('2026-05-20', -7);
    const links = async () => (await call('GET', `/transactions/${id}`)).body as TransactionLinks;
    const summary = ({ open }: TransactionLinks) =>
      open.map(({ seriesId, dueDate }) => [seriesId, dueDate]);
    // Rent is not nearer, but it is of the same payee.
    expect(summary(await links())).toEqual([
      [rentId, '2026-05-15'],
      [internetId, '2026-05-19'],
    ]);
    const [first] = (await links()).open;
    await call('POST', `/occurrences/${first?.id}/link`, { transactionId: id });
    expect(await links()).toMatchObject({ paid: { id: first?.id, amount: -7 }, open: [] });
    expect((await call('GET', `/transactions/${first?.id}`)).status).toBe(404);
  });

  it('offers a transaction no date of a closed account, but still what was due before', async () => {
    const card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
    const weekly = { every: 'week', interval: 1 } as const;
    await create({ accountId: card, startDate: '2026-03-04', schedule: weekly });
    const id = pay('2026-03-18', -7);
    const nearest = async () =>
      ((await call('GET', `/transactions/${id}`)).body as TransactionLinks).open[0]?.dueDate;
    expect(await nearest()).toBe('2026-03-18');
    await requester(app, '/api/accounts')('PATCH', `/${card}`, { closed: true });
    expect(await nearest()).toBe('2026-03-04');
  });
});

describe('totals', () => {
  it('count what falls due, per currency and kind, with what was really paid', async () => {
    const usd = addAccount(db, { name: 'US', currency: 'USD' }).id;
    await create({ startDate: '2026-03-02', schedule: { every: 'month', interval: 1, days: [2] } });
    pay('2026-02-28', -101_000);
    keepUp(db, today);
    await create({
      ...{ kind: 'subscription', payeeName: 'Lantern', amount: -1_000, accountId: usd },
      ...{ startDate: '2026-03-11', schedule: { every: 'week', interval: 1 } },
    });
    const pays = await create({
      ...{ kind: 'income', payeeName: 'Clinic', amount: 50_000, startDate: '2026-03-15' },
      schedule: { every: 'month', interval: 1, days: [15, 31] },
    });
    await call('POST', `/occurrences/${(await at('2026-03-31')).id}/dismiss`);
    const { totals, series } = await overview();
    const none = { income: 0, bill: 0, subscription: 0, transfer: 0 };
    expect(totals).toEqual([
      {
        currency: 'CAD',
        month: { ...none, bill: -101_000, income: 50_000 },
        year: { ...none, bill: -1_200_000, income: 24 * 50_000 },
      },
      {
        currency: 'USD',
        // 11, 18 and 25 March, and the 53 Wednesdays from April to March.
        month: { ...none, subscription: -3_000 },
        year: { ...none, subscription: -53_000 },
      },
    ]);
    expect(series.map((each) => [each.name, each.yearly])).toEqual([
      ['Clinic', 24 * 50_000],
      ['Brick Parsnip Rentals', -1_200_000],
      ['Lantern', -53_000],
    ]);
    expect(pays.currency).toBe('CAD');
    changePreferences(db, { currency: 'USD' });
    expect((await overview()).totals.map(({ currency }) => currency)).toEqual(['USD', 'CAD']);
  });

  it.each(['2026-03-01', '2026-01-31', '2028-02-29', '2026-12-31'])(
    'have every monthly bill 12 times in a year, also on %s',
    async (day) => {
      goTo(day);
      for (const each of [1, 28, 29, 30, 31]) {
        const schedule: Schedule = { every: 'month', interval: 1, days: [each] };
        await create({ name: `On the ${each}`, schedule, startDate: addMonths(day, -1) });
      }
      const { series } = await overview();
      expect(series.map((each) => each.yearly)).toEqual(Array(5).fill(-1_200_000));
      // What is generated reaches to the end of that year.
      expect(addMonths(day, monthsAhead) >= totalRanges(day).year.to).toBe(true);
    },
  );
});

it('answers 404 for what does not exist and 400 for what makes no sense', async () => {
  const id = '019b0000-0000-7000-8000-000000000000';
  for (const [method, path] of [
    ['GET', `/${id}`],
    ['POST', `/${id}/end`],
    ['GET', `/occurrences/${id}`],
    ['POST', `/occurrences/${id}/dismiss`],
  ] as const) {
    expect((await call(method, path)).status, path).toBe(404);
  }
  expect((await call('PATCH', `/${id}`, { payee: 'x' })).status).toBe(400);
  expect((await call('GET', '/occurrences?from=yesterday')).status).toBe(400);
  expect(db.select().from(recurringSeries).all()).toEqual([]);
});
