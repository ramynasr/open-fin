import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { accounts, recurringOccurrences, transactions } from '../../../db/schema/index.ts';
import { randomFor } from '../../../db/seed/index.ts';
import { type CalendarMonth, inAndOut } from '../../../shared/calendar.ts';
import { addDays, addPeriods, periodOf, periodRange, today } from '../../../shared/dates.ts';
import type { SeriesCreate } from '../../../shared/recurring.ts';
import type { TransactionTotals } from '../../../shared/transactions.ts';
import { changePreferences } from '../../lib/preferences.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTransaction,
  requester,
  testApp,
} from '../../lib/testing.ts';
import { setParts } from '../../lib/transactions.ts';
import { linkLines } from '../transfers/link.ts';

const on = today();
const thisMonth = periodOf(on, 'month');
const first = periodRange(thisMonth).from;
/** A month that is all to come, and one that is over. */
const next = addPeriods(thisMonth, 1);
const last = addPeriods(thisMonth, -1);

let db: Db;
let call: ReturnType<typeof requester>;
let everyday: string;
beforeEach(() => {
  const made = testApp();
  db = made.db;
  call = requester(made.app, '/api');
  everyday = addAccount(db, { name: 'Everyday' }).id;
  addCategory(db, 'Transfers', { kind: 'transfer', systemKey: 'transfer' });
});

async function read(query: Record<string, string> = {}): Promise<CalendarMonth> {
  const { status, body } = await call('GET', `/calendar/month?${new URLSearchParams(query)}`);
  expect(status).toBe(200);
  return body;
}
const on15 = (month: string) => `${month}-15`;
const dayOf = ({ days }: CalendarMonth, date: string) => {
  const day = days.find((each) => each.date === date);
  if (!day) throw new Error(`${date} is not in the grid`);
  return day;
};
async function addSeries(values: Partial<SeriesCreate> & { startDate: string }) {
  const { status, body } = await call('POST', '/recurring', {
    ...{ kind: 'bill', payeeName: 'Gentle Turnip Hydro', amount: -5000, accountId: everyday },
    ...{ schedule: { every: 'once' }, ...values },
  });
  expect(status).toBe(201);
  const [due] = db
    .select()
    .from(recurringOccurrences)
    .where(eq(recurringOccurrences.seriesId, body.id))
    .all();
  return due?.id ?? '';
}
const close = (id: string, day = on) =>
  db
    .update(accounts)
    .set({ closedAt: `${day}T12:00:00.000Z` })
    .where(eq(accounts.id, id))
    .run();

it('shows this month in full weeks from Sunday, unless told otherwise', async () => {
  for (const [query, month] of [
    [{}, thisMonth],
    [{ month: next }, next],
    [{ month: '2026-02' }, '2026-02'],
    [{ month: '2026-08' }, '2026-08'],
  ] as const) {
    const { days, ...answer } = await read(query);
    expect(answer).toMatchObject({ today: on, month });
    expect(days.length % 7).toBe(0);
    expect(new Date(days[0]?.date ?? '').getUTCDay()).toBe(0);
    const inside = days.filter(({ isOutside }) => !isOutside).map(({ date }) => date);
    expect([inside[0], inside.at(-1)]).toEqual(Object.values(periodRange(month)));
    const outside = days.filter(({ isOutside }) => isOutside);
    expect(outside.some(({ date }) => date.startsWith(month))).toBe(false);
  }
  // February 2026 begins on a Sunday and has four full weeks. August 2026 touches six.
  expect((await read({ month: '2026-02' })).days).toHaveLength(28);
  expect((await read({ month: '2026-08' })).days).toHaveLength(42);
});

it('begins its weeks on the day that the preferences say', async () => {
  for (const [weekStart, weekday, from, to] of [
    ['monday', 1, '2026-01-26', '2026-03-01'],
    ['saturday', 6, '2026-01-31', '2026-03-06'],
  ] as const) {
    changePreferences(db, { weekStart });
    const { days } = await read({ month: '2026-02' });
    expect(new Date(days[0]?.date ?? '').getUTCDay()).toBe(weekday);
    expect([days[0]?.date, days.at(-1)?.date]).toEqual([from, to]);
    expect(days.length % 7).toBe(0);
  }
});

it('has what is due on its day, and adds it up with the transactions', async () => {
  await addSeries({ startDate: on15(next) });
  await addSeries({ startDate: on15(next), kind: 'income', amount: 9000, payeeName: 'Tin Mitten' });
  addTransaction(db, { accountId: everyday, amount: -250, date: on15(next) });
  addTransaction(db, { accountId: everyday, amount: -1, date: `${next}-16` });
  const month = await read({ month: next });
  const day = dayOf(month, on15(next));
  expect(day.entries.map(({ source, amount }) => [source, amount])).toEqual([
    ['occurrence', -5000],
    ['occurrence', 9000],
    ['transaction', -250],
  ]);
  expect(day.entries[0]).toMatchObject({ status: 'upcoming', name: 'Gentle Turnip Hydro' });
  expect(day.totals).toEqual([{ currency: 'CAD', in: 9000, out: -5250 }]);
  expect(month.totals).toEqual([{ currency: 'CAD', in: 9000, out: -5251 }]);
});

it('keeps what is overdue on the day it was due', async () => {
  const late = addDays(on, -1);
  await addSeries({ startDate: late });
  await addSeries({ startDate: on, payeeName: 'Tin Mitten' });
  const month = await read({ month: periodOf(late, 'month') });
  expect(dayOf(month, late).entries).toMatchObject([
    { status: 'overdue', counted: { in: 0, out: -5000 } },
  ]);
  const now = await read();
  expect(dayOf(now, on).entries).toMatchObject([{ status: 'upcoming' }]);
});

it('shows a paid one once, on the day it was paid and with that amount', async () => {
  const id = await addSeries({ startDate: on15(next) });
  // Older than the payment, and yet after it.
  addTransaction(db, { accountId: everyday, amount: -1, date: `${next}-12` });
  await call('POST', `/recurring/occurrences/${id}/pay`, { date: `${next}-12`, amount: -5100 });
  const month = await read({ month: next });
  expect(dayOf(month, on15(next)).entries).toEqual([]);
  expect(dayOf(month, `${next}-12`).entries).toMatchObject([
    {
      ...{ source: 'transaction', amount: -5100, counted: { in: 0, out: -5100 } },
      paid: { name: 'Gentle Turnip Hydro', dueDate: on15(next) },
    },
    { amount: -1, paid: null },
  ]);
  expect(month.totals).toEqual([{ currency: 'CAD', in: 0, out: -5101 }]);
});

it('shows a dismissed one without counting it', async () => {
  const id = await addSeries({ startDate: on15(next) });
  await call('POST', `/recurring/occurrences/${id}/dismiss`);
  const month = await read({ month: next });
  expect(dayOf(month, on15(next)).entries).toMatchObject([
    { status: 'dismissed', counted: { in: 0, out: 0 } },
  ]);
  expect([dayOf(month, on15(next)).totals, month.totals]).toEqual([[], []]);
});

it('leaves the days around the month out of its totals', async () => {
  // August 2026 is the middle of six weeks: the grid has days of July and of September.
  for (const date of ['2026-07-31', '2026-08-01', '2026-08-31', '2026-09-01']) {
    addTransaction(db, { accountId: everyday, amount: -100, date });
  }
  const month = await read({ month: '2026-08' });
  expect(dayOf(month, '2026-07-31')).toMatchObject({ isOutside: true, totals: [{ out: -100 }] });
  expect(dayOf(month, '2026-09-01')).toMatchObject({ isOutside: true, totals: [{ out: -100 }] });
  expect(dayOf(month, '2026-08-01').isOutside).toBe(false);
  expect(month.totals).toEqual([{ currency: 'CAD', in: 0, out: -200 }]);
});

it('lists a split once, and nothing that is deleted, like the register', async () => {
  const date = on15(last);
  const split = addTransaction(db, { accountId: everyday, amount: -900, date });
  setParts(db, split.id, [{ amount: -400 }, { amount: -500 }], 'manual');
  const payeeId = addPayee(db, 'Harbour Bakery').id;
  addTransaction(db, { accountId: everyday, amount: -10, date, payeeId });
  const deletedAt = `${on}T12:00:00.000Z`;
  addTransaction(db, { accountId: everyday, amount: -7, date, deletedAt });
  const month = await read({ month: last });
  const { entries } = dayOf(month, date);
  expect(entries.map(({ name, amount }) => [name, amount])).toEqual([
    [null, -900],
    ['Harbour Bakery', -10],
  ]);
  expect(month.totals).toEqual([{ currency: 'CAD', in: 0, out: -910 }]);

  const register = await call('GET', `/transactions?date=${date}..${date}`);
  const ids = (items: { id: string }[]) => items.map(({ id }) => id).toSorted();
  expect(ids(entries)).toEqual(ids(register.body.items));
});

it('counts a transfer only when it leaves the chosen accounts', async () => {
  const savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
  const date = on15(last);
  const out = addTransaction(db, { accountId: everyday, amount: -300, date });
  const into = addTransaction(db, { accountId: savings, amount: 300, date });
  linkLines(db, [out.id, into.id], 'manual');
  const startDate = on15(next);
  await addSeries({ kind: 'transfer', toAccountId: savings, amount: -80, startDate });

  const both = await read({ month: last });
  expect(dayOf(both, date).entries).toHaveLength(2);
  expect(both.totals).toEqual([]);
  expect(dayOf(await read({ month: next }), startDate)).toMatchObject({
    entries: [
      { accountId: everyday, otherAccountId: savings, amount: -80, counted: { in: 0, out: 0 } },
    ],
    totals: [],
  });

  const one = { account: savings };
  expect((await read({ month: last, ...one })).totals).toMatchObject([{ in: 300, out: 0 }]);
  expect(dayOf(await read({ month: next, ...one }), startDate)).toMatchObject({
    entries: [
      { accountId: savings, otherAccountId: everyday, amount: 80, counted: { in: 80, out: 0 } },
    ],
  });

  // Once the other side is deleted, it is money out like any other.
  const deletedAt = `${on}T12:00:00.000Z`;
  db.update(transactions).set({ deletedAt }).where(eq(transactions.id, into.id)).run();
  expect((await read({ month: last })).totals).toMatchObject([{ in: 0, out: -300 }]);
});

it('counts a transfer on the side of its amount only, once the currencies differ', async () => {
  const savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
  await addSeries({ kind: 'transfer', toAccountId: savings, amount: -80, startDate: on15(next) });
  expect((await read({ month: next })).totals).toEqual([]);
  await call('PATCH', `/accounts/${savings}`, { currency: 'USD' });
  const month = await read({ month: next });
  expect(dayOf(month, on15(next)).entries).toMatchObject([
    { accountId: everyday, counted: { in: 0, out: -80 } },
  ]);
  expect(month.totals).toEqual([{ currency: 'CAD', in: 0, out: -80 }]);
  expect(dayOf(await read({ month: next, account: savings }), on15(next)).entries).toEqual([]);
});

it('counts both sides of a transfer between currencies, once each is known', async () => {
  const dollars = addAccount(db, { name: 'Dollars', type: 'savings' }).id;
  const date = on15(next);
  const id = await addSeries({
    kind: 'transfer',
    toAccountId: dollars,
    amount: -80,
    startDate: date,
  });
  await call('PATCH', `/accounts/${dollars}`, { currency: 'USD' });
  const out = { currency: 'CAD', in: 0, out: -80 };
  expect((await read({ month: next })).totals, 'due').toEqual([out]);
  await call('POST', `/recurring/occurrences/${id}/pay`, { date, amount: -80 });
  expect((await read({ month: next })).totals, 'paid').toEqual([out]);

  const [paid] = db.select().from(transactions).all();
  const into = addTransaction(db, { accountId: dollars, amount: 60, date });
  linkLines(db, [paid?.id ?? '', into.id], 'manual');
  const both = [out, { currency: 'USD', in: 60, out: 0 }];
  const month = await read({ month: next });
  expect(month.totals, 'linked').toEqual(both);
  expect(dayOf(month, date).totals).toEqual(both);
});

it('counts a split line by line, as the register does', async () => {
  const date = on15(last);
  const split = addTransaction(db, { accountId: everyday, amount: 4700, date });
  setParts(db, split.id, [{ amount: 5000 }, { amount: -300 }], 'manual');
  const month = await read({ month: last });
  expect(dayOf(month, date)).toMatchObject({
    entries: [{ amount: 4700, counted: { in: 5000, out: -300 } }],
    totals: [{ currency: 'CAD', in: 5000, out: -300 }],
  });
  expect(month.totals).toEqual([{ currency: 'CAD', in: 5000, out: -300 }]);
});

it('has the totals of the register for each day, but for what moves between the accounts', async () => {
  const random = randomFor('calendar against register');
  const pick = (max: number) => Math.floor(random() * max);
  const others = [
    addAccount(db, { name: 'Savings', type: 'savings' }).id,
    addAccount(db, { name: 'Dollars', currency: 'USD' }).id,
  ];
  const all = [everyday, ...others];
  const day = () => `${last}-${String(1 + pick(6)).padStart(2, '0')}`;
  /** What the register counts on both sides, by the day and accounts it is on. */
  const inside: { date: string; accountId: string; otherId: string; amount: number }[] = [];
  for (let made = 0; made < 120; made += 1) {
    const [accountId, date] = [all[pick(3)] ?? '', day()];
    const amounts = [pick(9000) - 4500, pick(9000) - 4500].map((amount) => amount || 1);
    const kind = pick(3);
    const whole = kind === 0 ? (amounts[0] ?? 0) : amounts.reduce((sum, amount) => sum + amount, 0);
    const row = addTransaction(db, { accountId, amount: whole, date });
    if (kind === 0) continue;
    setParts(
      db,
      row.id,
      amounts.map((amount) => ({ amount })),
      'manual',
    );
    if (kind === 1) continue;
    const [part] = db.select().from(transactions).where(eq(transactions.parentId, row.id)).all();
    const otherId = all.filter((id) => id !== accountId)[pick(2)] ?? '';
    const isMirror = accountId !== others[1] && otherId !== others[1];
    const amount = part?.amount ?? 0;
    const back = isMirror ? -amount : -Math.sign(amount) * (1 + pick(900));
    const otherDate = day();
    const into = addTransaction(db, { accountId: otherId, amount: back, date: otherDate });
    linkLines(db, [part?.id ?? '', into.id], 'manual');
    if (!isMirror) continue;
    inside.push({ date, accountId, otherId, amount });
    inside.push({ date: otherDate, accountId: otherId, otherId: accountId, amount: back });
  }
  expect(inside.length).toBeGreaterThan(10);

  for (const chosen of [all, [everyday], [everyday, others[0] ?? ''], others]) {
    const month = await read({ month: last, account: chosen.join('.') });
    for (const { date, totals } of month.days) {
      const query = new URLSearchParams({ date: `${date}..${date}`, account: chosen.join('.') });
      const { status, body } = await call('GET', `/transactions/totals?${query}`);
      expect(status).toBe(200);
      const moved = inside.filter(
        (side) =>
          side.date === date && chosen.includes(side.accountId) && chosen.includes(side.otherId),
      );
      const expected = (body as TransactionTotals).currencies.map(({ currency, ...register }) => {
        const own = currency === 'CAD' ? moved : [];
        const { in: into, out } = inAndOut(own.map(({ amount }) => amount));
        return { currency, in: register.in - into, out: register.out - out };
      });
      expect(totals).toEqual(expected.filter((each) => each.in !== 0 || each.out !== 0));
    }
  }
});

it('counts the rest of a split of which one part is a transfer', async () => {
  const savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
  const date = on15(last);
  const split = addTransaction(db, { accountId: everyday, amount: -500, date });
  setParts(db, split.id, [{ amount: -300 }, { amount: -200 }], 'manual');
  const part = db
    .select()
    .from(transactions)
    .where(eq(transactions.parentId, split.id))
    .all()
    .find(({ amount }) => amount === -300);
  const into = addTransaction(db, { accountId: savings, amount: 300, date });
  linkLines(db, [part?.id ?? '', into.id], 'manual');
  expect((await read({ month: last })).totals).toEqual([{ currency: 'CAD', in: 0, out: -200 }]);
});

it('has what was dismissed after everything else on its day', async () => {
  const date = on15(next);
  const id = await addSeries({ startDate: date, payeeName: 'Dismissed' });
  await call('POST', `/recurring/occurrences/${id}/dismiss`);
  const paid = await addSeries({ startDate: date, payeeName: 'Paid' });
  await call('POST', `/recurring/occurrences/${paid}/pay`, { date, amount: -5000 });
  addTransaction(db, { accountId: everyday, amount: -1, date });
  await addSeries({ startDate: date, payeeName: 'Upcoming' });
  const { entries } = dayOf(await read({ month: next }), date);
  expect(
    entries.map((entry) =>
      entry.source === 'transaction' ? (entry.paid?.name ?? 'entered') : entry.name,
    ),
  ).toEqual(['Upcoming', 'Paid', 'entered', 'Dismissed']);
});

it('has the months of 1900 to 2199, and says so for another one', async () => {
  expect((await read({ month: '1900-01' })).days).toHaveLength(35);
  expect((await read({ month: '2199-12' })).days).toHaveLength(35);
  for (const month of ['0050-01', '1899-12', '2200-01', '9999-12']) {
    const { status, body } = await call('GET', `/calendar/month?month=${month}`);
    expect([month, status, body.error.code]).toEqual([month, 422, 'unusual_year']);
  }
});

it('keeps currencies apart, and to the accounts asked for', async () => {
  const dollars = addAccount(db, { name: 'Dollars', currency: 'USD', hidden: true }).id;
  addTransaction(db, { accountId: everyday, amount: -5, date: first });
  addTransaction(db, { accountId: dollars, amount: 70, date: first });
  expect((await read()).totals).toEqual([
    { currency: 'CAD', in: 0, out: -5 },
    { currency: 'USD', in: 70, out: 0 },
  ]);
  expect((await read({ account: dollars })).totals).toEqual([{ currency: 'USD', in: 70, out: 0 }]);
});

it('has nothing due in a closed account from the day it was closed', async () => {
  const savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
  addTransaction(db, { accountId: savings, amount: -5, date: on15(next) });
  await addSeries({ accountId: savings, startDate: on15(next) });
  await addSeries({ kind: 'transfer', toAccountId: savings, startDate: on15(next) });
  close(savings);
  const { entries } = dayOf(await read({ month: next }), on15(next));
  expect(entries.map(({ source }) => source)).toEqual(['transaction']);
});

it('keeps what fell due before an account was closed, until somebody settles it', async () => {
  const savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
  const [before, last] = [addDays(on, -2), addDays(on, -1)];
  const bill = await addSeries({ accountId: savings, startDate: before });
  await addSeries({ kind: 'transfer', toAccountId: savings, startDate: before });
  await addSeries({ accountId: savings, startDate: last });
  const dismissed = await addSeries({ accountId: savings, startDate: last });
  await call('POST', `/recurring/occurrences/${dismissed}/dismiss`);
  close(savings, last);
  const dayOn = async (date: string) => dayOf(await read({ month: periodOf(date, 'month') }), date);
  expect((await dayOn(before)).entries).toMatchObject([
    { status: 'overdue', counted: { in: 0, out: -5000 } },
    { status: 'overdue', counted: { in: 0, out: 0 } },
  ]);
  expect((await dayOn(last)).entries, 'from that day on').toEqual([]);
  await call('POST', `/recurring/occurrences/${bill}/dismiss`);
  expect((await dayOn(before)).totals).toEqual([]);
});

it('refuses an account that does not exist and what is not a month', async () => {
  const gone = addAccount(db).id;
  db.delete(accounts).where(eq(accounts.id, gone)).run();
  const statusOf = async (query: string) => (await call('GET', `/calendar/month?${query}`)).status;
  expect(await statusOf(`account=${everyday}.${gone}`)).toBe(404);
  expect(await statusOf('month=2026-13')).toBe(400);
  expect(await statusOf('account=nonsense')).toBe(400);
  expect(await statusOf('span=1m')).toBe(400);
});
