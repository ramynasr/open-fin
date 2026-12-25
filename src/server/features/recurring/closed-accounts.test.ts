import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../../db/client.ts';
import type {
  Occurrence,
  OccurrenceQuery,
  RecurringList,
  Series,
  SeriesCreate,
} from '../../../shared/recurring.ts';
import { addAccount, addCategory, requester, testApp } from '../../lib/testing.ts';
import { keepUp } from './series.ts';

let app: ReturnType<typeof testApp>['app'];
let db: Db;
let call: ReturnType<typeof requester>;
let everyday: string;
let savings: string;

const goTo = (date: string) => vi.setSystemTime(new Date(`${date}T23:30:00`));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  goTo('2026-03-10');
  ({ app, db } = testApp());
  call = requester(app, '/api/recurring');
  everyday = addAccount(db).id;
  savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
  addCategory(db, 'Moves', { kind: 'transfer', systemKey: 'transfer' });
});
afterEach(() => {
  vi.useRealTimers();
});

/** Due on Sundays from the 1st of March. */
async function create(values: Partial<SeriesCreate> = {}): Promise<Series> {
  const { status, body } = await call('POST', '', {
    ...{ kind: 'bill', payeeName: 'Brick Parsnip Rentals', amount: -1000, accountId: everyday },
    ...{ schedule: { every: 'week', interval: 1 }, startDate: '2026-03-01' },
    ...values,
  });
  expect(status, JSON.stringify(body)).toBe(201);
  return body;
}
const setClosed = async (id: string, closed: boolean) =>
  expect((await requester(app, '/api/accounts')('PATCH', `/${id}`, { closed })).status).toBe(200);
const list = async (query: OccurrenceQuery = {}): Promise<Occurrence[]> =>
  (await call('GET', `/occurrences?${new URLSearchParams(query)}`)).body.occurrences;
const until = async (to: string) =>
  (await list({ to })).map(({ dueDate, status }) => `${dueDate} ${status}`);
const at = async (date: string) => (await list({ from: date, to: date }))[0]?.id;
const overview = async () => (await call('GET', '')).body as RecurringList;

describe.each([
  ['the account of a bill', () => ({}), () => everyday],
  [
    'the account a transfer leaves',
    () => ({ kind: 'transfer', toAccountId: savings }),
    () => everyday,
  ],
  [
    'the account a transfer goes to',
    () => ({ kind: 'transfer', toAccountId: savings }),
    () => savings,
  ],
] as [string, () => Partial<SeriesCreate>, () => string][])(
  '%s is closed',
  (_, values, closing) => {
    it('is due no more from that day, and what was before stays', async () => {
      const { id } = await create(values());
      await call('POST', `/occurrences/${await at('2026-03-29')}/pay`, {
        ...{ date: '2026-03-10', amount: -1000 },
      });
      await call('POST', `/occurrences/${await at('2026-04-05')}/dismiss`);
      goTo('2026-03-15');
      await setClosed(closing(), true);

      const left = [
        '2026-03-01 open',
        '2026-03-08 open',
        '2026-03-29 paid',
        '2026-04-05 dismissed',
      ];
      expect(await until('9999-12-31')).toEqual(left);
      expect(await list({ status: 'open', from: '2026-03-15' })).toEqual([]);
      const { series, totals } = await overview();
      expect(series).toMatchObject([
        { id, problem: 'account_closed', next: null, overdueCount: 2, yearly: 0, ended: false },
      ]);
      const kind = values().kind ?? 'bill';
      // Two that are overdue, and one that is paid.
      expect(totals[0]?.month[kind]).toBe(-3000);
      expect(totals[0]?.year[kind]).toBe(0);
      // Another day changes nothing.
      goTo('2026-05-01');
      keepUp(db, '2026-05-01');
      expect(await until('9999-12-31')).toEqual(left);
    });

    it('is due again once it is open, but not on the days that passed', async () => {
      const { id } = await create(values());
      await call('PATCH', `/occurrences/${await at('2026-04-19')}`, { amount: -1500 });
      await call('POST', `/occurrences/${await at('2026-04-26')}/dismiss`);
      goTo('2026-03-15');
      await setClosed(closing(), true);
      goTo('2026-04-12');
      keepUp(db, '2026-04-12');
      await setClosed(closing(), false);

      const back = [
        ...['2026-03-01 open', '2026-03-08 open', '2026-04-12 open', '2026-04-19 open'],
        ...['2026-04-26 dismissed', '2026-05-03 open'],
      ];
      expect(await until('2026-05-09')).toEqual(back);
      expect((await list({ from: '2026-04-19' }))[0]?.amount).toBe(-1500);
      expect((await list()).at(-1)?.dueDate).toBe('2027-05-09');
      expect((await overview()).series).toMatchObject([
        { id, problem: null, next: { dueDate: '2026-04-12' }, overdueCount: 2 },
      ]);
      goTo('2026-04-13');
      keepUp(db, '2026-04-13');
      expect(await until('2026-05-09')).toEqual(back);
    });
  },
);

it('loses nothing when an account is closed by mistake', async () => {
  await create();
  await call('PATCH', `/occurrences/${await at('2026-03-15')}`, { notes: 'By post' });
  const before = await list();
  await setClosed(everyday, true);
  await setClosed(everyday, false);
  expect(await list()).toEqual(before);
});

it('is due only when both accounts are open', async () => {
  await create({ kind: 'transfer', toAccountId: savings, startDate: '2026-03-15' });
  goTo('2026-03-16');
  await setClosed(savings, true);
  goTo('2026-03-23');
  await setClosed(everyday, true);
  goTo('2026-03-30');
  await setClosed(savings, false);
  expect(await until('2026-04-12')).toEqual(['2026-03-15 open']);
  await setClosed(everyday, false);
  expect(await until('2026-04-12')).toEqual([
    ...['2026-03-15 open', '2026-04-05 open', '2026-04-12 open'],
  ]);
});

it('is due again on another account, but not on the days that passed', async () => {
  const { id } = await create({ startDate: '2026-03-15' });
  await setClosed(everyday, true);
  goTo('2026-04-01');
  expect((await call('PATCH', `/${id}`, { accountId: savings })).body.problem).toBeNull();
  expect(await until('2026-04-12')).toEqual(['2026-04-05 open', '2026-04-12 open']);
});

it('leaves a bill that was due once meanwhile dismissed, for the owner to restore', async () => {
  await create({ schedule: { every: 'once' }, startDate: '2026-03-20' });
  await setClosed(everyday, true);
  expect(await list()).toEqual([]);
  goTo('2026-04-01');
  await setClosed(everyday, false);
  expect(await until('9999-12-31')).toEqual(['2026-03-20 dismissed']);
  const { status, body } = await call('POST', `/occurrences/${await at('2026-03-20')}/restore`);
  expect([status, body.overdue]).toEqual([200, true]);
});
