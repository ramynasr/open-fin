import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../../db/client.ts';
import type { Projection } from '../../../shared/calendar.ts';
import type {
  Occurrence,
  OccurrenceQuery,
  RecurringList,
  Series,
  SeriesCreate,
} from '../../../shared/recurring.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTransaction,
  requester,
  testApp,
} from '../../lib/testing.ts';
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

describe('a bill that falls due once, on a closed account', () => {
  const once = { schedule: { every: 'once' }, startDate: '2026-03-20' } as const;
  let id: string;
  const edit = async (changes: object) => {
    const { status, body } = await call('PATCH', `/${id}`, changes);
    expect(status, JSON.stringify(body)).toBe(200);
  };
  beforeEach(async () => {
    ({ id } = await create(once));
    await setClosed(everyday, true);
    goTo('2026-04-01');
  });

  it('is due on the new day when it gets an open account and that day in one save', async () => {
    await edit({ accountId: savings, startDate: '2026-04-10' });
    expect(await until('9999-12-31')).toEqual(['2026-04-10 open']);
    expect((await overview()).series[0]?.next?.dueDate).toBe('2026-04-10');
  });

  it.each([
    ['the day first', '2026-04-10', ['startDate', 'accountId']],
    ['a day that has passed', '2026-03-25', ['startDate accountId']],
  ])('is due with %s', async (_, dueDate, steps) => {
    const all: Record<string, string> = { startDate: dueDate, accountId: savings };
    for (const step of steps) {
      await edit(Object.fromEntries(step.split(' ').map((name) => [name, all[name]])));
    }
    expect(await until('9999-12-31')).toEqual([`${dueDate} open`]);
  });

  it('keeps the first new date when it repeats from now on', async () => {
    const monthly = { every: 'month', interval: 1, days: [2] };
    await edit({ accountId: savings, startDate: '2026-04-02', schedule: monthly });
    expect(await until('2026-05-31')).toEqual(['2026-04-02 open', '2026-05-02 open']);
  });

  it('is dismissed when it only gets an open account', async () => {
    await edit({ accountId: savings });
    expect(await until('9999-12-31')).toEqual(['2026-03-20 dismissed']);
  });
});

it('loses no date when its days change while the account is closed', async () => {
  const monthly = (day: number) => ({ every: 'month' as const, interval: 1, days: [day] });
  goTo('2026-02-20');
  const { id } = await create({ schedule: monthly(1) });
  await setClosed(everyday, true);
  goTo('2026-03-02');
  await call('PATCH', `/${id}`, { schedule: monthly(5) });
  await setClosed(everyday, false);
  expect(await until('2026-04-30')).toEqual(['2026-03-05 open', '2026-04-05 open']);
});

it('leaves nothing of the days that passed when it falls due only once from now on', async () => {
  const { id } = await create({ startDate: '2026-03-15' });
  await setClosed(everyday, true);
  goTo('2026-04-01');
  await call('PATCH', `/${id}`, { schedule: { every: 'once' }, startDate: '2026-04-20' });
  await setClosed(everyday, false);
  expect(await until('9999-12-31')).toEqual(['2026-04-20 open']);
});

it('gives a late payment to a date that was due, and else to one that is left out', async () => {
  const payeeId = addPayee(db, 'Brick Parsnip Rentals').id;
  await create();
  await call('POST', `/occurrences/${await at('2026-03-01')}/dismiss`);
  goTo('2026-03-13');
  await setClosed(everyday, true);
  const pay = async (date: string) => {
    const { id } = addTransaction(db, { accountId: everyday, payeeId, date, amount: -1000 });
    await requester(app, '/api/transactions')('PATCH', `/${id}`, { notes: 'Seen' });
    return id;
  };
  const first = await pay('2026-03-12');
  const before = ['2026-03-01 dismissed', '2026-03-08 paid'];
  expect(await until('2026-03-31')).toEqual(before);
  await pay('2026-03-14');
  expect(await until('2026-03-31')).toEqual([...before, '2026-03-15 paid']);
  // It comes back to its own date when it is deleted and restored.
  const register = requester(app, '/api/transactions');
  await register('DELETE', `/${first}`);
  await register('POST', `/${first}/restore`);
  expect(await until('2026-03-31')).toEqual([...before, '2026-03-15 paid']);
});

describe('a date from the closing day on', () => {
  let paid: string;
  let dismissed: string;
  beforeEach(async () => {
    await create();
    paid = (await at('2026-03-15')) as string;
    dismissed = (await at('2026-03-22')) as string;
    await call('POST', `/occurrences/${paid}/pay`, { date: '2026-03-10', amount: -1000 });
    await call('POST', `/occurrences/${dismissed}/dismiss`);
    await setClosed(everyday, true);
  });
  const left = ['2026-03-01 open', '2026-03-08 open'];

  it('is not restored until the account is open again', async () => {
    expect((await list({ from: '2026-03-22' }))[0]).toMatchObject({ accountClosed: true });
    const refused = await call('POST', `/occurrences/${dismissed}/restore`);
    expect([refused.status, refused.body.error.code]).toEqual([409, 'account_closed']);
    await setClosed(everyday, false);
    expect((await call('POST', `/occurrences/${dismissed}/restore`)).body).toMatchObject({
      ...{ status: 'open', accountClosed: false },
    });
  });

  it('is dismissed when its payment is taken away, and gets it back', async () => {
    const transactionId = (await list({ status: 'paid' }))[0]?.transaction?.id;
    expect((await call('POST', `/occurrences/${paid}/unlink`)).body.status).toBe('dismissed');
    expect(await until('2026-03-15')).toEqual([...left, '2026-03-15 dismissed']);
    const { status } = await call('POST', `/occurrences/${paid}/link`, { transactionId });
    expect(status).toBe(200);
    expect(await until('2026-03-15')).toEqual([...left, '2026-03-15 paid']);
  });
});

it('takes no closed account that it did not have', async () => {
  await setClosed(savings, true);
  const { id } = await create();
  const refusal = async (method: string, path: string, body: object) => {
    const answer = await call(method, path, body);
    return [answer.status, answer.body.error?.code];
  };
  const values = { kind: 'bill', payeeName: 'Tin Radish Water', amount: -10, accountId: savings };
  const when = { schedule: { every: 'week', interval: 1 }, startDate: '2026-03-01' };
  const refused = [422, 'account_closed'];
  expect(await refusal('POST', '', { ...values, ...when })).toEqual(refused);
  expect(await refusal('PATCH', `/${id}`, { accountId: savings })).toEqual(refused);
  // What it has already is no reason to refuse another change.
  await setClosed(everyday, true);
  expect((await call('PATCH', `/${id}`, { notes: 'Ask about it' })).status).toBe(200);
});

it.each([
  ['leaves', () => everyday],
  ['goes to', () => savings],
])('is no money to come while the account it %s is closed', async (_, closing) => {
  await create({ kind: 'transfer', toAccountId: savings });
  /** The days that the projected balances count something of it, on both accounts. */
  const projected = async () => {
    const query = `span=2w&account=${everyday}.${savings}`;
    const { body } = await requester(app, '/api/calendar')('GET', `/projection?${query}`);
    const { currencies, overdue } = body as Projection;
    const dates = currencies.flatMap(({ events }) => events.map(({ date }) => date));
    return { overdue, dates: [...new Set(dates)] };
  };
  goTo('2026-03-15');
  await setClosed(closing(), true);
  // It is still in the lists that the 8th is overdue.
  expect(await until('2026-12-31')).toEqual(['2026-03-01 open', '2026-03-08 open']);
  expect(await projected()).toEqual({ overdue: 0, dates: [] });
  goTo('2026-04-10');
  keepUp(db, '2026-04-10');
  expect(await projected()).toEqual({ overdue: 0, dates: [] });
  await setClosed(closing(), false);
  expect(await projected()).toEqual({
    overdue: 2,
    dates: ['2026-03-01', '2026-03-08', '2026-04-12', '2026-04-19'],
  });
});
