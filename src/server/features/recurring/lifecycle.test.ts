import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { accounts, recurringSeries, settings, transactions } from '../../../db/schema/index.ts';
import { addDays, daysInRange } from '../../../shared/dates.ts';
import type {
  OccurrenceList,
  OccurrenceQuery,
  RecurringList,
  Series,
  SeriesCreate,
} from '../../../shared/recurring.ts';
import { startDailyTimer } from '../../lib/hooks.ts';
import {
  addAccount,
  addPayee,
  addTransaction,
  heardDuring,
  requester,
  testApp,
} from '../../lib/testing.ts';
import { keepUp } from './series.ts';

/* What becomes of a series and its dates as it is ended, moved, damaged or left alone for years. */

const today = '2026-03-10';
const once = { every: 'once' } as const;
const weekly = { every: 'week', interval: 1 } as const;
const on = (...days: number[]) => ({ every: 'month' as const, interval: 1, days });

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

async function create(values: Partial<SeriesCreate> = {}): Promise<Series> {
  const { status, body } = await call('POST', '', {
    ...{ kind: 'bill', payeeName: 'Brick Parsnip Rentals', amount: -100_000, accountId },
    ...{ schedule: on(15), startDate: '2026-03-15' },
    ...values,
  });
  expect(status, JSON.stringify(body)).toBe(201);
  return body;
}
const answer = async (query: OccurrenceQuery = {}): Promise<OccurrenceList> =>
  (await call('GET', `/occurrences?${new URLSearchParams(query)}`)).body;
const list = async (query?: OccurrenceQuery) => (await answer(query)).occurrences;
const dates = async (query?: OccurrenceQuery) => (await list(query)).map((each) => each.dueDate);
const states = async (query?: OccurrenceQuery) =>
  (await list(query)).map((each) => `${each.dueDate} ${each.status}`);
async function at(scheduledDate: string) {
  const found = (await list()).find((each) => each.scheduledDate === scheduledDate);
  if (!found) throw new Error(`Nothing was scheduled on ${scheduledDate}`);
  return found;
}
const act = async (scheduledDate: string, action: string, body?: object) =>
  call('POST', `/occurrences/${(await at(scheduledDate)).id}/${action}`, body);
const change = async (scheduledDate: string, changes: object) =>
  call('PATCH', `/occurrences/${(await at(scheduledDate)).id}`, changes);
const overview = async () => (await call('GET', '')).body as RecurringList;
const seriesNow = async (id: string) => (await call('GET', `/${id}`)).body as Series;
const pay = (date: string, more: object = {}) =>
  addTransaction(db, { accountId, payeeId, date, amount: -100_000, ...more }).id;
const linkOf = (id: string) =>
  db.select().from(transactions).where(eq(transactions.id, id)).get()?.recurringOccurrenceId;
const register = (method: string, path: string, body?: object) =>
  requester(app, '/api/transactions')(method, path, body);
const nextDay = () => keepUp(db, addDays(today, 1));

describe('the daily work', () => {
  it('does not bring back what a series that ended has dropped', async () => {
    pay('2025-08-15');
    const { id } = await create({ startDate: '2025-04-15' });
    await call('POST', `/${id}/end`);
    expect(await states()).toEqual(['2025-08-15 paid']);
    nextDay();
    keepUp(db, addDays(today, 60));
    expect(await states()).toEqual(['2025-08-15 paid']);
  });

  it('adds nothing to a series that was over when it was entered', async () => {
    pay('2025-08-15');
    await create({ startDate: '2025-04-15', endDate: '2025-12-31' });
    nextDay();
    expect(await states()).toEqual(['2025-08-15 paid']);
  });

  it('does not ask again for a paid bill whose date is moved', async () => {
    const { id } = await create({ schedule: once, startDate: '2026-03-12' });
    pay('2026-03-12');
    keepUp(db, today);
    await call('PATCH', `/${id}`, { startDate: '2026-03-14' });
    nextDay();
    expect(await states()).toEqual(['2026-03-12 paid']);
  });

  it('does not bring back what was dismissed or moved', async () => {
    await create({ startDate: '2026-03-12', schedule: weekly });
    const last = (await list()).at(-1)?.scheduledDate ?? '';
    await act(last, 'dismiss');
    await change(addDays(last, -7), { dueDate: addDays(last, -9) });
    const before = await states();
    nextDay();
    expect((await states()).slice(0, before.length)).toEqual(before);
    expect(new Set(await dates()).size).toBe((await dates()).length);
  });

  it('leaves no gap after years, whatever is done first when the app is back', async () => {
    const { id } = await create();
    const other = await create({ name: 'Parking', schedule: on(20), startDate: '2026-03-20' });
    goTo('2029-05-01');
    await create({ name: 'New', startDate: '2029-05-15' });
    expect(await dates({ seriesId: id })).toHaveLength(12 * 4 + 3);
    expect(await dates({ seriesId: other.id })).toHaveLength(12 * 4 + 3);

    goTo('2032-05-01');
    await call('PATCH', `/${id}`, { schedule: on(16) });
    await call('POST', `/${other.id}/end`);
    expect(await dates({ seriesId: id, to: '2032-05-01' })).toHaveLength(12 * 6 + 2);
    expect(await dates({ seriesId: other.id })).toHaveLength(12 * 6 + 2);
    const before = await states();
    keepUp(db, '2032-05-01');
    expect(await states()).toEqual(before);
  });

  it('adds more dates at once than one statement can take', async () => {
    await create({ startDate: today, schedule: { every: 'day', interval: 1 } });
    keepUp(db, '2038-03-10');
    const all = await dates();
    expect([all[0], all.at(-1)]).toEqual([today, '2039-04-10']);
    expect(all).toHaveLength(daysInRange({ from: today, to: '2039-04-10' }));
    expect((await answer()).horizon).toBe('2039-04-10');
  });

  it('leaves no gap when the clock was wrong for a day', async () => {
    const { id } = await create({ startDate: '2026-03-11', schedule: on(11) });
    // A day back, which is before the dates of every series end.
    goTo('2026-03-09');
    const other = await create({ name: 'Parking', startDate: '2026-03-10', schedule: on(10) });
    await call('PATCH', `/${id}`, { schedule: on(10) });
    goTo(today);
    nextDay();
    for (const seriesId of [id, other.id]) {
      expect(await dates({ seriesId, from: '2027-01-01' })).toEqual([
        ...['2027-01-10', '2027-02-10', '2027-03-10', '2027-04-10'],
      ]);
    }

    goTo('2036-03-10');
    keepUp(db, '2036-03-10');
    goTo(today);
    const late = await create({ name: 'Water' });
    await call('PATCH', `/${id}`, { schedule: on(12) });
    goTo('2028-06-01');
    keepUp(db, '2028-06-01');
    expect((await seriesNow(late.id)).next?.dueDate).toBe('2028-06-15');
    expect((await seriesNow(id)).next?.dueDate).toBe('2028-06-12');
  });

  it('does not add a second date for one that stands for it', async () => {
    const yearly = { every: 'year', interval: 1 } as const;
    goTo('2025-12-15');
    const { id } = await create({ schedule: yearly, startDate: '2027-01-10' });
    await change('2027-01-10', { amount: -90_000 });
    // The new date is a few days after the last one that is made.
    await call('PATCH', `/${id}`, { startDate: '2027-01-18' });
    keepUp(db, '2026-02-01');
    expect(await dates({ to: '2027-12-31' })).toEqual(['2027-01-10']);
    keepUp(db, today);
    keepUp(db, '2027-02-01');
    expect(await dates()).toEqual(['2027-01-10', '2028-01-18']);
  });

  it('fills the years before a date that is far ahead', async () => {
    const { id } = await create({ schedule: once, startDate: '2029-03-10' });
    await change('2029-03-10', { notes: 'By post' });
    await call('PATCH', `/${id}`, { schedule: on(10), startDate: '2026-03-10' });
    goTo('2028-06-10');
    keepUp(db, '2028-06-10');
    // Every month up to 13 months ahead, and the one far ahead was there already.
    expect(await dates({ from: '2026-03-10' })).toHaveLength(12 * 3 + 5);
    expect(await dates({ from: '2027-04-01', to: '2027-06-30' })).toEqual([
      ...['2027-04-10', '2027-05-10', '2027-06-10'],
    ]);
  });

  it.each(['dismiss', 'change'])('adds the next date beside one kept after a %s', async (how) => {
    const { id } = await create({ schedule: on(5), startDate: '2026-04-05' });
    if (how === 'dismiss') await act('2027-04-05', 'dismiss');
    else await change('2027-04-05', { amount: -90_000 });
    await call('PATCH', `/${id}`, { schedule: on(1, 15) });
    for (let day = 1; day <= 40; day++) keepUp(db, addDays(today, day));
    // The one of the 5th stands for the 1st, so it cannot stand for the 15th as well.
    expect(await dates({ from: '2027-03-10', to: '2027-05-10' })).toEqual([
      ...['2027-03-15', '2027-04-05', '2027-04-15', '2027-05-01'],
    ]);
  });

  it('goes on when the day it had got to cannot be read', async () => {
    await create();
    db.run(sql`update settings set value = '{not json' where key = 'recurring.horizon'`);
    expect((await answer()).horizon).toBe('2027-04-10');
    await create({ name: 'Parking' });
    nextDay();
    const saved = db.select().from(settings).where(eq(settings.key, 'recurring.horizon')).get();
    expect(saved?.value).toBe('2027-04-11');
    expect(new Set(await dates()).size).toBe(13);
  });

  it('runs for this feature when the server starts its day', async () => {
    await create({ startDate: '2026-03-12', schedule: weekly });
    const count = (await dates()).length;
    const paid = pay('2026-03-19');
    goTo('2026-04-10');
    const stop = startDailyTimer((work) => work(db));
    await vi.waitFor(async () => expect((await dates()).length).toBeGreaterThan(count));
    stop();
    expect(linkOf(paid)).toBe((await at('2026-03-19')).id);
  });
});

describe('a stored schedule that cannot be read', () => {
  const damage = (id: string, value: string) =>
    db.run(sql`update recurring_series set schedule = ${value} where id = ${id}`);

  it.each([
    ['of an unknown kind', '{"every":"moon"}'],
    ['that is no JSON', '{"every":'],
    ['that never moves on', '{"every":"day","interval":-1}'],
    ['that is null', 'null'],
  ])('%s stops nothing else, and can be repaired, ended or deleted', async (_, value) => {
    const { id } = await create();
    const well = await create({ name: 'Parking', schedule: on(20), startDate: '2026-03-20' });
    const count = (await dates({ seriesId: well.id })).length;
    damage(id, value);
    keepUp(db, '2026-04-25');
    expect(await dates({ seriesId: well.id })).toHaveLength(count + 2);
    expect(await seriesNow(id)).toMatchObject({ schedule: null, problem: 'schedule_unreadable' });
    await create({ name: 'Another' });
    expect((await overview()).series).toHaveLength(3);

    expect((await call('PATCH', `/${id}`, { name: 'Rent' })).body.name).toBe('Rent');
    expect((await seriesNow(id)).schedule).toBeNull();
    const repaired = await call('PATCH', `/${id}`, { schedule: on(16) });
    expect(repaired.body).toMatchObject({ problem: null, next: { dueDate: '2026-03-16' } });

    damage(id, value);
    const ended = await call('POST', `/${id}/end`);
    expect(ended).toMatchObject({ status: 200, body: { endDate: today, ended: true } });
    expect((await call('DELETE', `/${id}`)).status).toBe(204);
  });

  it('says so without any open date, and also when its start is damaged', async () => {
    const { id } = await create();
    db.run(sql`delete from recurring_occurrences`);
    damage(id, '{"every":"moon"}');
    expect(await seriesNow(id)).toMatchObject({ ended: false, next: null });
    damage(id, JSON.stringify(on(15)));
    db.update(recurringSeries).set({ startDate: 'soon' }).run();
    keepUp(db, '2026-04-25');
    expect((await seriesNow(id)).problem).toBe('schedule_unreadable');
  });
});

describe('a series that has ended', () => {
  /** Paid early, for a date after the last day. */
  async function paidPastTheEnd() {
    const { id } = await create();
    const transactionId = pay('2026-03-10');
    keepUp(db, today);
    await call('POST', `/${id}/end`);
    expect(await states()).toEqual(['2026-03-15 paid']);
    return transactionId;
  }

  it('asks for nothing when a payment after its end is unlinked, which can be undone', async () => {
    const transactionId = await paidPastTheEnd();
    await act('2026-03-15', 'unlink');
    keepUp(db, '2026-03-20');
    expect(await states()).toEqual(['2026-03-15 dismissed']);
    expect((await act('2026-03-15', 'restore')).body.error.code).toBe('after_end');
    expect((await act('2026-03-15', 'link', { transactionId })).body.status).toBe('paid');
  });

  it('asks for nothing when that payment is deleted, which can be undone', async () => {
    const transactionId = await paidPastTheEnd();
    await register('DELETE', `/${transactionId}`);
    expect(await states()).toEqual(['2026-03-15 dismissed']);
    await register('POST', `/${transactionId}/restore`);
    expect(await at('2026-03-15')).toMatchObject({
      status: 'paid',
      transaction: { id: transactionId },
    });
  });

  it('goes by the day something is due, not by the day it was scheduled', async () => {
    const { id } = await create({ startDate: '2026-03-08', schedule: weekly });
    // An overdue one that was moved earlier, and one that was moved past the end.
    await change('2026-03-15', { dueDate: '2026-03-09' });
    await change('2026-03-08', { dueDate: '2026-04-21' });
    await call('POST', `/${id}/end`);
    expect(await states()).toEqual(['2026-03-09 open']);
    await act('2026-03-15', 'dismiss');
    expect((await act('2026-03-15', 'restore')).body.status).toBe('open');
  });

  it('drops what was moved past its end when it is ended again', async () => {
    const { id } = await create({ startDate: '2026-03-08', schedule: weekly });
    await call('POST', `/${id}/end`);
    await change('2026-03-08', { dueDate: '2026-03-20' });
    expect(await states()).toEqual(['2026-03-20 open']);
    const before = await seriesNow(id);
    await call('POST', `/${id}/end`);
    expect(await states()).toEqual([]);
    expect((await seriesNow(id)).endDate).toBe(before.endDate);
  });

  it('can restore a date that was moved past its end, and says which it cannot', async () => {
    await create({ endDate: '2026-04-15' });
    await change('2026-04-15', { dueDate: '2026-04-20' });
    await act('2026-04-15', 'dismiss');
    expect((await at('2026-04-15')).afterEnd).toBe(false);
    expect((await act('2026-04-15', 'restore')).body.status).toBe('open');

    const { id } = await create({ name: 'Parking' });
    const transactionId = pay('2026-05-14');
    await act('2026-05-15', 'link', { transactionId });
    await call('POST', `/${id}/end`);
    await act('2026-05-15', 'unlink');
    expect(await at('2026-05-15')).toMatchObject({ status: 'dismissed', afterEnd: true });
    expect((await act('2026-05-15', 'restore')).body.error.code).toBe('after_end');
  });

  it('keeps what was moved past its end when something else about it changes', async () => {
    const { id } = await create({ endDate: '2026-04-15' });
    await change('2026-04-15', { dueDate: '2026-04-20' });
    await call('PATCH', `/${id}`, { name: 'Rent' });
    expect(await dates()).toEqual(['2026-03-15', '2026-04-20']);
  });

  it('remembers an unlinked payment, also when it goes on again', async () => {
    const { id } = await create();
    const transactionId = pay('2026-03-14');
    keepUp(db, today);
    await act('2026-03-15', 'unlink');
    await call('POST', `/${id}/end`);
    expect(await states()).toEqual(['2026-03-15 dismissed']);
    await call('PATCH', `/${id}`, { endDate: null });
    keepUp(db, today);
    expect(linkOf(transactionId)).toBeNull();
    expect((await dates()).length).toBe(13);
  });

  it('accepts its own dates when it ended before it began', async () => {
    const { id } = await create();
    const { startDate, endDate } = (await call('POST', `/${id}/end`)).body;
    expect(endDate < startDate).toBe(true);
    expect((await call('PATCH', `/${id}`, { startDate, endDate, name: 'Rent' })).status).toBe(200);
    const later = await call('PATCH', `/${id}`, { endDate: '2026-03-11' });
    expect(later.body.error.code).toBe('ends_first');
  });
});

describe('a bill that falls due once', () => {
  it('can be moved to a day that has passed', async () => {
    const { id } = await create({ schedule: once, startDate: '2026-03-20' });
    await call('PATCH', `/${id}`, { startDate: '2026-03-01' });
    expect(await list()).toMatchObject([{ dueDate: '2026-03-01', status: 'open', overdue: true }]);
    await call('PATCH', `/${id}`, { startDate: '2024-01-05' });
    expect(await states()).toEqual(['2024-01-05 open']);
    await call('PATCH', `/${id}`, { startDate: '2026-04-01' });
    expect(await states()).toEqual(['2026-04-01 open']);
  });

  it.each(['2023-06-01', '2029-06-01'])('is there on %s, however far off', async (startDate) => {
    await create({ schedule: once, startDate });
    expect(await states()).toEqual([`${startDate} open`]);
    nextDay();
    keepUp(db, '2029-06-02');
    expect(await states()).toEqual([`${startDate} open`]);
  });

  const only = async () => {
    const [first, ...others] = await list();
    expect(others).toEqual([]);
    return first;
  };

  it.each([
    ['2026-03-01', { amount: -120_000, startDate: '2026-04-05' }],
    ['2026-03-05', { amount: -120_000, startDate: '2026-03-12' }],
    ['2026-03-01', { amount: -120_000 }],
    ['2026-03-20', { amount: -120_000, startDate: '2026-03-01' }],
    ['2026-03-20', { excludeFromPlan: true, startDate: '2026-06-01' }],
  ])('is changed in one go when it is due on %s, with %o', async (startDate, changes) => {
    const { id } = await create({ schedule: once, startDate });
    await call('PATCH', `/${id}`, changes);
    nextDay();
    const next = { startDate, amount: -100_000, excludeFromPlan: false, ...changes };
    expect(await only()).toMatchObject({
      ...{ status: 'open', scheduledDate: next.startDate, dueDate: next.startDate },
      ...{ amount: next.amount, excludeFromPlan: next.excludeFromPlan, edited: false },
    });
  });

  it.each([{ notes: 'By post' }, { amount: -90_000 }, { dueDate: '2026-03-22' }])(
    'moves with its own %o',
    async (own) => {
      const { id } = await create({ schedule: once, startDate: '2026-03-20' });
      await change('2026-03-20', own);
      const { id: occurrenceId } = await at('2026-03-20');
      for (const startDate of ['2026-04-20', '2026-03-24', '2026-03-01']) {
        await call('PATCH', `/${id}`, { startDate });
        const kept = { ...own, dueDate: startDate };
        expect(await only()).toMatchObject({ ...kept, id: occurrenceId, status: 'open' });
      }
      // A new amount of the bill is that of its only date.
      await call('PATCH', `/${id}`, { amount: -80_000 });
      expect((await only())?.amount).toBe(-80_000);
    },
  );

  it('stays paid as it was, whatever is changed', async () => {
    const { id } = await create({ schedule: once, startDate: '2026-03-12' });
    const transactionId = pay('2026-03-12');
    keepUp(db, today);
    await call('PATCH', `/${id}`, { startDate: '2026-06-01', amount: -70_000 });
    await call('PATCH', `/${id}`, { startDate: '2026-07-01' });
    nextDay();
    expect(await only()).toMatchObject({
      ...{ status: 'paid', dueDate: '2026-03-12', amount: -100_000 },
      transaction: { id: transactionId },
    });
  });

  it('stays dismissed when it is moved, and is restored on its new day', async () => {
    const { id } = await create({ schedule: once, startDate: '2026-03-12' });
    await act('2026-03-12', 'dismiss');
    await call('PATCH', `/${id}`, { startDate: '2026-03-30' });
    expect((await only())?.status).toBe('dismissed');
    await act('2026-03-30', 'restore');
    expect(await states()).toEqual(['2026-03-30 open']);
  });

  it('is dismissed by ending it, and open again without the end', async () => {
    const { id } = await create({ schedule: once, startDate: '2026-04-12' });
    await call('POST', `/${id}/end`);
    expect(await only()).toMatchObject({ status: 'dismissed', afterEnd: true });
    await call('PATCH', `/${id}`, { endDate: null });
    expect(await states()).toEqual(['2026-04-12 open']);
  });

  it('has one date after it used to repeat, besides what is overdue and paid', async () => {
    const { id } = await create({ startDate: '2026-03-08', schedule: weekly });
    pay('2026-03-15');
    keepUp(db, today);
    await change('2026-05-10', { notes: 'By post' });
    await call('PATCH', `/${id}`, { schedule: once, startDate: '2026-04-20' });
    const history = ['2026-03-08 open', '2026-03-15 paid'];
    expect(await states()).toEqual([...history, '2026-04-20 open']);
    await call('PATCH', `/${id}`, { startDate: '2026-05-02', amount: -5 });
    expect(await states()).toEqual([...history, '2026-05-02 open']);
    expect((await at('2026-03-08')).amount).toBe(-100_000);
    // One of the history can be on the new day already.
    await call('PATCH', `/${id}`, { startDate: '2026-03-15' });
    expect(await states()).toEqual(history);
  });

  it('leaves what is overdue alone when it used to repeat', async () => {
    const { id } = await create({ startDate: '2026-03-08', schedule: weekly });
    await call('PATCH', `/${id}`, { schedule: once, startDate: '2026-04-01' });
    expect(await states()).toEqual(['2026-03-08 open', '2026-04-01 open']);
  });
});

describe('what an answer says', () => {
  it('drops a payment that moves to an account in another currency', async () => {
    const usd = addAccount(db, { name: 'US', currency: 'USD' }).id;
    await create();
    const transactionId = pay('2026-03-15', { amount: -110_000 });
    keepUp(db, today);
    const month = async () => (await overview()).totals[0]?.month.bill;
    expect(await month()).toBe(-110_000);
    await register('PATCH', `/${transactionId}`, { accountId: usd });
    expect(linkOf(transactionId)).toBeNull();
    expect((await at('2026-03-15')).status).toBe('open');
    expect(await month()).toBe(-100_000);
    await register('PATCH', `/${transactionId}`, { accountId });
    expect((await at('2026-03-15')).transaction?.id).toBe(transactionId);
  });

  describe('once an account has another currency', () => {
    /** A bill paid by hand from another account. */
    async function paidFromJoint() {
      const joint = addAccount(db, { name: 'Joint' }).id;
      const { id } = await create({ amount: -7000 });
      const transactionId = pay('2026-03-09', { accountId: joint, payeeId: null, amount: -5000 });
      expect((await act('2026-03-15', 'link', { transactionId })).status).toBe(200);
      return { id, transactionId, joint };
    }
    const toDollars = async (account: string) => {
      const json = { currency: 'USD', currencyConfirmed: true };
      const { status } = await requester(app, '/api/accounts')('PATCH', `/${account}`, json);
      expect(status).toBe(200);
    };
    const unpaid = { currency: 'USD', amount: -7000, transaction: null };

    it('does not give a payment back that is restored', async () => {
      const { transactionId } = await paidFromJoint();
      await register('DELETE', `/${transactionId}`);
      await toDollars(accountId);
      await register('POST', `/${transactionId}/restore`);
      expect(await at('2026-03-15')).toMatchObject({ ...unpaid, status: 'open' });
      expect(linkOf(transactionId)).toBeNull();
    });

    it('does not give it back to a date after the end either', async () => {
      const { id, transactionId } = await paidFromJoint();
      await call('POST', `/${id}/end`);
      await register('DELETE', `/${transactionId}`);
      await toDollars(accountId);
      await register('POST', `/${transactionId}/restore`);
      expect(await at('2026-03-15')).toMatchObject({ ...unpaid, status: 'dismissed' });
      expect(linkOf(transactionId)).toBeNull();
    });

    it.each(['the series', 'the payment'])('opens the bill at once: that of %s', async (whose) => {
      const { transactionId, joint } = await paidFromJoint();
      const isPayment = whose === 'the payment';
      const heard = await heardDuring(() => toDollars(isPayment ? joint : accountId));
      expect(heard).toEqual([[transactionId]]);
      expect(await at('2026-03-15')).toMatchObject({
        ...unpaid,
        ...{ status: 'open', currency: isPayment ? 'CAD' : 'USD' },
      });
      expect(linkOf(transactionId)).toBeNull();
    });
  });

  it('follows the series when an occurrence is saved as it was shown', async () => {
    const { id } = await create({ excludeFromPlan: true });
    const shown = await at('2026-04-15');
    const { dueDate, amount, excludeFromPlan, notes } = shown;
    await change('2026-04-15', { dueDate, amount, excludeFromPlan, notes });
    expect(await at('2026-04-15')).toEqual(shown);
    await call('PATCH', `/${id}`, { excludeFromPlan: false });
    expect((await at('2026-04-15')).excludeFromPlan).toBe(false);
    await change('2026-04-15', { excludeFromPlan: true });
    expect(await at('2026-04-15')).toMatchObject({ excludeFromPlan: true, edited: true });
  });

  it('has the next date up to the last one that is made', async () => {
    const year = { every: 'year', interval: 1 } as const;
    const { next } = await create({ startDate: '2027-04-05', schedule: year });
    expect(next).toMatchObject({ dueDate: '2027-04-05' });
  });

  it('gives a name that can be sent back, whatever the payee is called', async () => {
    const payeeName = `${'Long '.repeat(15)}and🙂longer still`;
    const { id, name } = await create({ payeeName });
    expect(name.length).toBeLessThanOrEqual(80);
    expect(payeeName.startsWith(name)).toBe(true);
    expect((await call('PATCH', `/${id}`, { name })).status).toBe(200);
    // It still counts as the name of the payee, and goes with it.
    expect((await call('PATCH', `/${id}`, { payeeName: 'Short' })).body.name).toBe('Short');
    // Never half of a character that takes two places.
    const half = await create({ payeeName: `${'x'.repeat(79)}🙂` });
    expect(half.name).toBe('x'.repeat(79));
  });

  it('says that a transfer goes to a closed account', async () => {
    const savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
    const { id } = await create({ kind: 'transfer', toAccountId: savings });
    db.update(accounts).set({ closedAt: today }).where(eq(accounts.id, savings)).run();
    expect((await seriesNow(id)).problem).toBe('account_closed');
  });

  it('does not call what was due before a new amount changed by hand', async () => {
    const { id } = await create({ startDate: '2026-03-08', schedule: weekly });
    await call('PATCH', `/${id}`, { amount: -120_000 });
    expect(await at('2026-03-08')).toMatchObject({ expected: -100_000, edited: false });
    expect(await at('2026-03-15')).toMatchObject({ expected: -120_000, edited: false });
  });

  it('never changes an amount set by hand, before or after its date', async () => {
    const { id } = await create({ startDate: '2026-03-08', schedule: weekly });
    await change('2026-03-08', { amount: -90_000 });
    await change('2026-03-15', { amount: -80_000 });
    await call('PATCH', `/${id}`, { amount: -120_000 });
    expect(await at('2026-03-15')).toMatchObject({ expected: -80_000, edited: true });
    goTo('2026-03-16');
    await call('PATCH', `/${id}`, { amount: -130_000 });
    // Once its date has passed only the flag is gone, as every amount of then is kept that way.
    expect(await at('2026-03-08')).toMatchObject({ expected: -90_000, edited: false });
    expect(await at('2026-03-15')).toMatchObject({ expected: -80_000, edited: false });
    expect(await at('2026-03-22')).toMatchObject({ expected: -130_000, edited: false });
  });

  it('reads kind and exclusions from the series, also for what is paid', async () => {
    const { id } = await create();
    pay('2026-03-15');
    keepUp(db, today);
    await change('2026-04-15', { notes: 'By post' });
    const changes = { kind: 'subscription', excludeFromPlan: true, amount: -120_000 };
    await call('PATCH', `/${id}`, changes);
    const { kind, excludeFromPlan } = await at('2026-03-15');
    expect({ kind, excludeFromPlan }).toEqual({ kind: 'subscription', excludeFromPlan: true });
    // With only a note it keeps its date, and follows the amount.
    expect(await at('2026-04-15')).toMatchObject({ edited: true, amount: -120_000 });
  });

  it('needs the date as well to repair a damaged start', async () => {
    const { id } = await create();
    db.run(sql`update recurring_series set start_date = '2026-02-31' where id = ${id}`);
    await call('PATCH', `/${id}`, { schedule: on(16) });
    expect((await seriesNow(id)).problem).toBe('schedule_unreadable');
    await call('PATCH', `/${id}`, { startDate: '2026-03-16' });
    expect(await seriesNow(id)).toMatchObject({ problem: null, next: { dueDate: '2026-03-16' } });
  });

  it('has the exclusions, and the last day for which dates are made', async () => {
    await create({ excludeFromReports: true });
    expect(await answer({ from: '2030-01-01', to: '2030-12-31' })).toEqual({
      horizon: '2027-04-10',
      occurrences: [],
    });
    expect(await at('2026-03-15')).toMatchObject({
      excludeFromPlan: false,
      excludeFromReports: true,
    });
  });
});

it.each([{ amount: -5 }, { dueDate: '2026-04-06' }, { excludeFromPlan: true }, { notes: 'x' }])(
  'keeps an occurrence with only %o when the schedule changes',
  async (changes) => {
    const { id } = await create({ startDate: '2026-04-04', schedule: weekly });
    await change('2026-04-04', changes);
    const own = await at('2026-04-04');
    await call('PATCH', `/${id}`, { schedule: { ...weekly, weekdays: [1] } });
    expect(await at('2026-04-04')).toEqual(own);
  },
);

it('refuses a transfer between two currencies, but not a change of one there is', async () => {
  const usd = addAccount(db, { name: 'US', currency: 'USD' }).id;
  const savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
  const code = ({ body }: { body: { error?: { code: string } } }) => body.error?.code;
  const values = { kind: 'transfer', payeeName: 'Savings', amount: -5, accountId } as const;
  const timing = { schedule: on(15), startDate: today };
  const post = (toAccountId: string) => call('POST', '', { ...values, ...timing, toAccountId });
  expect(code(await post(usd))).toBe('other_currency');
  const { body: series } = await post(savings);
  expect(code(await call('PATCH', `/${series.id}`, { toAccountId: usd }))).toBe('other_currency');
  db.update(accounts).set({ currency: 'USD' }).where(eq(accounts.id, savings)).run();
  expect((await call('PATCH', `/${series.id}`, { name: 'Saving' })).status).toBe(200);
});

it('matches at once when a payee without transactions is merged into another', async () => {
  await create();
  const other = addPayee(db, 'Brick Parsnip Inc').id;
  const transactionId = pay('2026-03-14', { payeeId: other });
  await requester(app, '/api/payees')('POST', '/merge', { fromIds: [payeeId], toId: other });
  expect(linkOf(transactionId)).toBe((await at('2026-03-15')).id);
});

it('leaves a series as it was when its account is closed and opened again', async () => {
  const { id } = await create();
  await act('2026-04-15', 'dismiss');
  const before = [await seriesNow(id), await list()];
  const account = (closed: boolean) =>
    requester(app, '/api/accounts')('PATCH', `/${accountId}`, { closed });
  await account(true);
  expect((await seriesNow(id)).problem).toBe('account_closed');
  keepUp(db, today);
  await account(false);
  expect([await seriesNow(id), await list()]).toEqual(before);
});
