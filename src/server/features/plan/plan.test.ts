import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { accounts, plannedItems, transactions } from '../../../db/schema/index.ts';
import type { Projection } from '../../../shared/calendar.ts';
import { today } from '../../../shared/dates.ts';
import { type Filter, toLedgerFilter } from '../../../shared/filters.ts';
import type { GoalCreate } from '../../../shared/goals.ts';
import { newId } from '../../../shared/ids.ts';
import type {
  ItemCreate,
  MonthPlan,
  PlanAnswer,
  PlanLinesPage,
  SettingsUpdate,
} from '../../../shared/plan-api.ts';
import type { OccurrenceList, SeriesCreate } from '../../../shared/recurring.ts';
import { setOpeningBalance } from '../../lib/anchors.ts';
import { ledgerLines } from '../../lib/ledger.ts';
import { addAccount, addCategory, addTransaction, requester, testApp } from '../../lib/testing.ts';

// A day in the middle of a month, whenever this runs.
const goTo = (day: string) => vi.setSystemTime(new Date(`${day}T12:00:00`));
beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'] }));
afterAll(() => void vi.useRealTimers());

let db: Db;
let call: ReturnType<typeof requester>;
let chequing = '';
let dollars = '';
const ids = { food: '', dining: '', cafes: '', fun: '', home: '', pay: '', moved: '' };
beforeEach(() => {
  goTo('2026-05-17');
  expect(today()).toBe('2026-05-17');
  const made = testApp();
  db = made.db;
  call = requester(made.app, '/api');
  chequing = addAccount(db).id;
  dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
  ids.food = addCategory(db, 'Food').id;
  ids.dining = addCategory(db, 'Dining', { parentId: ids.food }).id;
  ids.cafes = addCategory(db, 'Cafes', { parentId: ids.dining }).id;
  ids.fun = addCategory(db, 'Fun').id;
  ids.home = addCategory(db, 'Home').id;
  ids.pay = addCategory(db, 'Pay', { kind: 'income' }).id;
  ids.moved = addCategory(db, 'Moved', { kind: 'transfer', systemKey: 'transfer' }).id;
});

const refusal = ({ status, body }: Awaited<ReturnType<typeof call>>) => [status, body?.error?.code];
async function ok(method: string, path: string, json?: object) {
  const { status, body } = await call(method, path, json);
  expect([200, 201, 204], JSON.stringify(body)).toContain(status);
  return body;
}
const read = async (month = '2026-05'): Promise<PlanAnswer> => ok('GET', `/plan?month=${month}`);
/** The plan that the server puts first. */
const plan = async (month?: string) => (await read(month)).currencies[0] as MonthPlan;
const row = async (id: string, month?: string) => {
  const { planned } = await plan(month);
  const found = [...planned.rows, ...planned.skipped].find((each) => each.id === id);
  return found as (typeof planned.rows)[number];
};
const versionOf = async (id: string, month?: string) => (await row(id, month)).version;
const figures = ({ income, bills, goals, planned, other, available }: MonthPlan) => [
  ...[income.total, bills.total, goals.total, planned.total, other.total, available],
];

const spend = (date: string, amount: number, categoryId: string | null = null, more: object = {}) =>
  addTransaction(db, { accountId: chequing, date, amount, categoryId, ...more }).id;
const addItem = async (values: Partial<ItemCreate> = {}): Promise<string> =>
  (
    await ok('POST', '/plan/items', {
      ...{ categoryId: ids.dining, target: 20_000, currency: 'CAD', startMonth: '2026-05' },
      ...values,
    })
  ).id;
const change = async (id: string, month: string, changes: object) =>
  (
    await ok('PATCH', `/plan/items/${id}`, {
      month,
      version: await versionOf(id, month),
      ...changes,
    })
  ).id as string;
const changeMonth = async (id: string, month: string, changes: object) =>
  call('PATCH', `/plan/items/${id}/months/${month}`, {
    ...{ version: await versionOf(id, month), ...changes },
  });
async function addSeries(values: Partial<SeriesCreate> & { startDate: string }): Promise<string> {
  const body = await ok('POST', '/recurring', {
    ...{ kind: 'bill', payeeName: 'Gentle Turnip Hydro', amount: -5_000, accountId: chequing },
    ...{ schedule: { every: 'once' }, ...values },
  });
  return body.id;
}
const dueOf = async (seriesId: string) => {
  const query = new URLSearchParams({ seriesId });
  const { occurrences }: OccurrenceList = await ok('GET', `/recurring/occurrences?${query}`);
  return occurrences.map(({ id }) => id);
};
const linesOf = (query: Record<string, string>): Promise<PlanLinesPage> =>
  ok('GET', `/plan/lines?${new URLSearchParams({ month: '2026-05', currency: 'CAD', ...query })}`);

/** What the register shows for a link of the plan. */
const registerIds = (filter: Filter) =>
  ledgerLines(db, toLedgerFilter(filter, 'all', today()))
    .map(({ id }) => id)
    .sort();

describe('the plan of a month', () => {
  it('has all five sections, which add up, and opens the lines of each', async () => {
    await addSeries({
      ...{ kind: 'income', payeeName: 'Quiet Trombone', amount: 300_000 },
      startDate: '2026-05-28',
    });
    const [hydro = ''] = await dueOf(await addSeries({ startDate: '2026-05-12' }));
    await ok('POST', `/recurring/occurrences/${hydro}/pay`, { date: '2026-05-13', amount: -5_250 });
    const goal: GoalCreate = {
      ...{ name: 'Bike', targetAmount: 60_000, startDate: '2026-05-01', targetDate: null },
      ...{ accountId: chequing, contributionMode: 'manual', monthlyAmount: 10_000 },
      ...{ includeInPlan: true, notes: null, opening: [] },
    };
    setOpeningBalance(db, chequing, '2026-01-01', 100_000);
    await ok('POST', '/goals', goal);
    const itemId = await addItem();
    spend('2026-05-02', -3_000, ids.cafes);
    spend('2026-05-03', -1_000, ids.food);
    spend('2026-05-04', -500);
    spend('2026-05-05', 100, ids.food);

    const answer = await read();
    expect(answer).toMatchObject({
      ...{ month: '2026-05', today: '2026-05-17', state: 'current' },
      ...{ first: '2025-05', last: '2027-05', missingAfter: null },
      records: { since: '2026-05-02', covers: 'partly' },
    });
    const may = answer.currencies[0] as MonthPlan;
    expect(figures(may)).toEqual([300_000, 5_250, 10_000, 20_000, 1_400, 263_350]);
    // 17 to 31 May.
    expect([may.days, may.perDay]).toEqual([15, 17_557]);
    expect(may.planned.rows).toMatchObject([{ id: itemId, spent: 3_000, left: 17_000 }]);
    expect(may.other.groups.map(({ key, amount }) => [key, amount])).toEqual([
      [ids.food, 900],
      ['none', 500],
    ]);
    const totals: [Record<string, string>, number, number][] = [
      [{ section: 'income' }, 0, 0],
      [{ section: 'bills', key: hydro }, 5_250, 1],
      [{ section: 'planned', key: itemId }, 3_000, 1],
      [{ section: 'other', key: ids.food }, 900, 2],
      [{ section: 'other' }, 1_400, 3],
    ];
    for (const [query, amount, count] of totals) {
      expect((await linesOf(query)).total).toEqual({ currency: 'CAD', amount, count });
    }
    // A page at a time, latest first.
    const first = await linesOf({ section: 'other', limit: '2' });
    const second = await linesOf({ section: 'other', cursor: first.nextCursor ?? '' });
    const dates = [...first.items, ...second.items].map(({ date }) => date);
    expect(dates).toEqual(['2026-05-05', '2026-05-04', '2026-05-03']);
    expect(second.nextCursor).toBeNull();
  });

  it('is this month without another, and none beyond a year from it', async () => {
    expect((await ok('GET', '/plan')).month).toBe('2026-05');
    for (const month of ['2025-05', '2027-05']) expect((await read(month)).month).toBe(month);
    for (const month of ['2025-04', '2027-06']) {
      const answer = await call('GET', `/plan?month=${month}`);
      expect(refusal(answer)).toEqual([422, 'out_of_reach']);
      expect(answer.body.error.message).toBe('The plan goes from May 2025 to May 2027');
    }
    expect((await call('GET', '/plan?month=nonsense')).status).toBe(400);
  });

  it('leads with a currency that has something to show, or else that of the first account', async () => {
    const leading = async () => (await read()).currencies.map(({ currency }) => currency);
    expect(await leading()).toEqual(['CAD']);
    spend('2026-05-02', -100, null, { accountId: dollars });
    expect(await leading()).toEqual(['USD']);
    spend('2026-05-02', -100);
    expect(await leading()).toEqual(['CAD', 'USD']);
    await ok('PATCH', '/data/preferences', { currency: 'USD' });
    expect(await leading()).toEqual(['USD', 'CAD']);
    const empty = requester(testAppWithDollars(), '/api');
    expect((await empty('GET', '/plan')).body.currencies).toMatchObject([
      { currency: 'USD', isEmpty: true },
    ]);
  });
  function testAppWithDollars() {
    const made = testApp();
    addAccount(made.db, { name: 'Dollars', currency: 'USD' });
    return made.app;
  }

  it('says from when there are records, and until when repeating items are known', async () => {
    expect((await read()).records).toEqual({ since: null, covers: 'none' });
    // An account that is out of the plan has no records for it.
    const hidden = addAccount(db, { name: 'Shared', excludeFromPlan: true }).id;
    spend('2025-05-01', -1, null, { accountId: hidden });
    spend('2026-03-05', -1);
    const covers = async (month: string) => (await read(month)).records.covers;
    expect([await covers('2026-02'), await covers('2026-03'), await covers('2026-04')]).toEqual([
      ...['none', 'partly', 'all'],
    ]);
  });

  it('has links that show exactly the lines behind a figure, or says that they do not', async () => {
    const itemId = await addItem();
    spend('2026-05-02', -3_000, ids.cafes);
    spend('2026-05-03', -1_000, ids.food);
    spend('2026-05-04', -500);
    spend('2026-05-05', 900);
    spend('2026-05-06', -900, null, {
      parts: [{ amount: -400, categoryId: ids.food }, { amount: -500 }],
    });
    const abroad = { accountId: dollars };
    spend('2026-05-07', -900, ids.food, abroad);
    const check = async () => {
      const { planned, other } = await plan();
      const linked = [
        ...planned.rows.map(({ id, register }) => ({ section: 'planned', key: id, register })),
        ...other.groups.map(({ key, register }) => ({ section: 'other', key, register })),
      ];
      const answers = [];
      for (const { section, key, register } of linked) {
        const { items } = await linesOf({ section, key });
        const isSame =
          JSON.stringify(registerIds(register?.filter ?? {})) ===
          JSON.stringify(items.map(({ id }) => id).sort());
        expect(register?.isExact, `${section} ${key}`).toBe(isSame);
        answers.push([key, isSame]);
      }
      return Object.fromEntries(answers);
    };
    expect(await check()).toEqual({ [itemId]: true, [ids.food]: true, none: true });
    spend('2026-05-08', -10, ids.cafes, { excludeFromPlan: true });
    expect(await check()).toEqual({ [itemId]: false, [ids.food]: true, none: true });
  });
});

describe('bills and income', () => {
  it('count once paid with the payment, in its month', async () => {
    const [bill = ''] = await dueOf(await addSeries({ startDate: '2026-06-02' }));
    expect((await plan('2026-06')).bills).toMatchObject({ total: 5_000, expected: 5_000 });
    await ok('POST', `/recurring/occurrences/${bill}/pay`, { date: '2026-05-16', amount: -5_100 });
    expect((await plan('2026-06')).bills.total).toBe(0);
    const may = await plan();
    expect(may.bills).toMatchObject({ total: 5_100, rows: [{ state: 'done', key: bill }] });
    expect(may.other.total).toBe(0);
  });

  it('agree with the projection about what is to come, but for what is overdue from before', async () => {
    await addSeries({ startDate: '2026-04-20', amount: -700 });
    await addSeries({ startDate: '2026-05-10', amount: -40 });
    await addSeries({ startDate: '2026-05-25', amount: -3_000 });
    await addSeries({ startDate: '2026-05-26', kind: 'income', amount: 9_000 });
    const [dismissed = ''] = await dueOf(await addSeries({ startDate: '2026-05-27' }));
    await ok('POST', `/recurring/occurrences/${dismissed}/dismiss`);
    const { income, bills, earlier } = await plan();
    expect([income.expected, bills.expected, bills.overdue]).toEqual([9_000, 3_040, 40]);
    expect(earlier?.bills).toEqual({ count: 1, amount: 700 });
    expect((await plan('2026-04')).bills).toMatchObject({ total: 700, overdue: 700 });

    const projection: Projection = await ok('GET', '/calendar/projection?span=2w');
    const [{ events } = { events: [] }] = projection.currencies;
    const coming = events.reduce((sum, { amount }) => sum + amount, 0);
    expect(coming).toBe(income.expected - bills.expected - (earlier?.bills.amount ?? 0));
  });

  it('keep what was overdue before an account was closed, and nothing from that day on', async () => {
    const schedule = { every: 'month' as const, interval: 1, days: [10] };
    await addSeries({ startDate: '2026-05-10', schedule });
    expect((await plan('2026-06')).bills.total).toBe(5_000);
    const closedAt = new Date().toISOString();
    db.update(accounts).set({ closedAt }).where(eq(accounts.id, chequing)).run();
    expect((await plan()).bills).toMatchObject({ total: 5_000, overdue: 5_000 });
    expect((await plan('2026-06')).bills.total).toBe(0);
  });

  it('leave out what the owner excluded, and transfers', async () => {
    const savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
    const startDate = '2026-05-20';
    await addSeries({ startDate, excludeFromPlan: true });
    await addSeries({ startDate, kind: 'transfer', toAccountId: savings, amount: -900 });
    const hidden = addAccount(db, { name: 'Shared', excludeFromPlan: true }).id;
    await addSeries({ startDate, accountId: hidden, amount: -30 });
    const side = spend('2026-05-03', -800, ids.moved);
    const before = await plan();
    expect(before.available).toBe(0);
    expect(before.bills.leftOut.map(({ leftOut, amount }) => [leftOut, amount]).sort()).toEqual([
      ...[
        ['excluded', 30],
        ['excluded', 5_000],
        ['transfer', 900],
      ],
    ]);
    await ok('PATCH', `/transactions/${side}`, { excludeFromPlan: false });
    expect((await plan()).bills).toMatchObject({ total: 800, rows: [{ kind: 'transfer' }] });
  });

  it('take a transaction that the owner counts in, and give it back', async () => {
    const gift = spend('2026-05-03', 5_000, ids.pay);
    const roof = spend('2026-05-04', -8_000, ids.fun);
    const mark = (id: string, section: string | null, before: string | null = null) =>
      call('PUT', `/plan/transactions/${id}`, { section, before });
    expect(figures(await plan())).toEqual([0, 0, 0, 0, 8_000, -8_000]);
    expect((await plan()).income.leftOut).toMatchObject([{ key: gift, leftOut: 'one-off' }]);
    expect((await mark(gift, 'income')).status).toBe(204);
    expect((await mark(roof, 'bill')).status).toBe(204);
    expect(figures(await plan())).toEqual([5_000, 8_000, 0, 0, 0, -3_000]);

    expect(refusal(await mark(gift, null))).toEqual([409, 'plan_changed']);
    expect(refusal(await mark(newId(), 'bill'))).toEqual([404, 'not_found']);
    expect((await mark(gift, null, 'income')).status).toBe(204);
    expect(refusal(await mark(gift, 'bill'))).toEqual([422, 'wrong_direction']);
    await ok('PATCH', `/transactions/${gift}`, { excludeFromPlan: true });
    expect(refusal(await mark(gift, 'income'))).toEqual([422, 'left_out']);
    const [bill = ''] = await dueOf(await addSeries({ startDate: '2026-05-12' }));
    const paid = await ok('POST', `/recurring/occurrences/${bill}/pay`, {
      ...{ date: '2026-05-12', amount: -5_000 },
    });
    expect(paid).toBeDefined();
    const link = eq(transactions.recurringOccurrenceId, bill);
    const payment = db.select().from(transactions).where(link).get()?.id ?? '';
    expect(refusal(await mark(payment, 'bill'))).toEqual([422, 'in_series']);
  });

  it('offers a mark only where the whole of a split allows it', async () => {
    const shop = [
      { amount: -5_000, categoryId: ids.food },
      { amount: 2_000, categoryId: ids.pay },
    ];
    const shopping = spend('2026-05-06', -3_000, null, { parts: shop });
    const cheque = [
      { amount: 9_000, categoryId: ids.pay },
      { amount: -400, categoryId: ids.fun },
    ];
    const paid = spend('2026-05-07', 8_600, null, { parts: cheque });
    const { income } = await plan();
    expect(income.leftOut.map(({ key, amount, canCount }) => [key, amount, canCount])).toEqual([
      [shopping, 2_000, false],
      [paid, 9_000, true],
    ]);
    const { items } = await linesOf({ section: 'other' });
    expect(items.map(({ transactionId, canBeBill }) => [transactionId, canBeBill])).toEqual([
      [paid, false],
      [shopping, true],
    ]);
    // Which is what the server then says as well.
    const mark = (id: string, section: string) =>
      call('PUT', `/plan/transactions/${id}`, { section, before: null });
    expect(refusal(await mark(shopping, 'income'))).toEqual([422, 'wrong_direction']);
    expect(refusal(await mark(paid, 'bill'))).toEqual([422, 'wrong_direction']);
    expect((await mark(paid, 'income')).status).toBe(204);
    expect((await mark(shopping, 'bill')).status).toBe(204);
  });

  it('marks a split as a whole', async () => {
    const parts = [
      { amount: -400, categoryId: ids.food },
      { amount: -500, categoryId: ids.fun },
    ];
    const id = spend('2026-05-06', -900, null, { parts });
    await ok('PUT', `/plan/transactions/${id}`, { section: 'bill', before: null });
    expect(figures(await plan())).toEqual([0, 900, 0, 0, 0, -900]);
    await ok('PUT', `/plan/transactions/${id}`, { section: null, before: 'bill' });
    expect(figures(await plan())).toEqual([0, 0, 0, 0, 900, -900]);
  });

  it('take an amount for income in one month, and work it out again', async () => {
    await addSeries({ startDate: '2026-05-28', kind: 'income', amount: 9_000 });
    const save = (customIncome: number | null, version: string) =>
      call('PATCH', '/plan/months/2026-05', { currency: 'CAD', customIncome, version });
    const { version } = await plan();
    expect((await save(7_000, version)).status).toBe(204);
    const changed = await plan();
    expect(changed.income).toMatchObject({ total: 7_000, custom: 7_000, calculated: 9_000 });
    expect((await plan('2026-06')).income.custom).toBeNull();
    expect(refusal(await save(1, version))).toEqual([409, 'plan_changed']);
    expect((await save(null, changed.version)).status).toBe(204);
    expect((await plan()).income).toMatchObject({ total: 9_000, custom: null });
  });
});

describe('planned items', () => {
  it('take the spending on a category and what is under it', async () => {
    spend('2026-05-02', -3_000, ids.cafes);
    expect(figures(await plan())).toEqual([0, 0, 0, 0, 3_000, -3_000]);
    const id = await addItem({ name: '  Eating out ' });
    expect(await row(id)).toMatchObject({ name: 'Eating out', spent: 3_000, left: 17_000 });
    expect(figures(await plan())).toEqual([0, 0, 0, 20_000, 0, -20_000]);
    expect((await plan('2026-04')).planned.rows).toEqual([]);
    expect((await plan('2027-05')).planned.total).toBe(20_000);
  });

  it('roll over to the next month once that is turned on', async () => {
    goTo('2026-04-20');
    const id = await addItem({ startMonth: '2026-04' });
    spend('2026-04-21', -26_000, ids.dining);
    goTo('2026-05-17');
    expect(await row(id)).toMatchObject({ rollover: false, rolloverIn: 0 });
    // From April on, so that April has something to bring along.
    expect(await change(id, '2026-04', { rollover: true })).toBe(id);
    expect(await row(id)).toMatchObject({ rolloverIn: -6_000, left: 14_000, counted: 20_000 });
    expect(await row(id, '2026-06')).toMatchObject({ rolloverIn: 14_000 });
    expect((await changeMonth(id, '2026-05', { rolloverIn: 0 })).status).toBe(204);
    expect(await row(id)).toMatchObject({ rolloverIn: 0, hasOwnRollover: true });
  });

  it('keep the months before when they change from a month on', async () => {
    goTo('2026-04-20');
    const id = await addItem({ startMonth: '2026-04', rollover: true });
    spend('2026-04-21', -5_000, ids.dining);
    goTo('2026-05-17');
    const april = await plan('2026-04');
    const later = await change(id, '2026-05', { target: 30_000 });
    expect(later).not.toBe(id);
    expect(await plan('2026-04')).toMatchObject({
      ...{ available: april.available, income: april.income, other: april.other },
      planned: { total: 20_000, rows: [{ id, target: 20_000, endMonth: '2026-04' }] },
    });
    expect(await row(later)).toMatchObject({ target: 30_000, rolloverIn: 15_000 });
    // In its first month it changes in place, and so does a name.
    expect(await change(later, '2026-05', { target: 25_000 })).toBe(later);
    expect(await change(later, '2026-06', { name: 'Eating out' })).toBe(later);
    expect(await row(later)).toMatchObject({ target: 25_000, name: 'Eating out' });
  });

  it('refuse a change that was made from something outdated, and what does not exist first', async () => {
    const id = await addItem();
    const version = await versionOf(id);
    await change(id, '2026-05', { target: 1 });
    const month = '2026-05';
    const outdated = [409, 'plan_changed'];
    expect(refusal(await call('PATCH', `/plan/items/${id}`, { month, version }))).toEqual(outdated);
    expect(refusal(await call('DELETE', `/plan/items/${id}`, { month, version }))).toEqual(
      outdated,
    );
    const own = { released: true, version };
    const path = `/plan/items/${id}/months/${month}`;
    expect(refusal(await call('PATCH', path, own))).toEqual(outdated);
    const gone = `/plan/items/${newId()}`;
    expect((await call('PATCH', gone, { month, version })).status).toBe(404);
    expect((await call('DELETE', gone, { month, version })).status).toBe(404);
    expect(await row(id)).toMatchObject({ target: 1, released: false });
    // One month does not make the form of another outdated.
    const june = await versionOf(id, '2026-06');
    expect((await changeMonth(id, month, { target: 5 })).status).toBe(204);
    expect(await versionOf(id, '2026-06')).toBe(june);
  });

  it('give what is left back, only for a month that has begun and without rollover', async () => {
    spend('2026-05-02', -3_000, ids.dining);
    const id = await addItem();
    expect((await changeMonth(id, '2026-05', { released: true })).status).toBe(204);
    expect((await plan()).planned).toMatchObject({ total: 3_000, givenBack: 17_000 });
    expect(refusal(await changeMonth(id, '2026-06', { released: true }))).toEqual([
      422,
      'not_begun',
    ]);
    expect(refusal(await changeMonth(id, '2026-05', { rolloverIn: 5 }))).toEqual([
      ...[422, 'no_rollover'],
    ]);
    const other = await addItem({ categoryId: ids.fun, rollover: true });
    expect(refusal(await changeMonth(other, '2026-05', { released: true }))).toEqual([
      ...[422, 'rolls_over'],
    ]);
  });

  it('can be left out of a month, or have a target of their own there until a new one', async () => {
    const id = await addItem();
    await changeMonth(id, '2026-06', { skipped: true });
    await changeMonth(id, '2026-05', { target: 7 });
    expect((await plan('2026-06')).planned).toMatchObject({ total: 0, skipped: [{ id }] });
    expect(await row(id)).toMatchObject({ target: 7, usualTarget: 20_000 });
    await changeMonth(id, '2026-06', { skipped: false });
    expect((await plan('2026-06')).planned.total).toBe(20_000);
    await change(id, '2026-05', { target: 9 });
    expect(await row(id)).toMatchObject({ target: 9, usualTarget: null });
  });

  it('end from a month on, with what a later change made of them', async () => {
    goTo('2026-04-20');
    const id = await addItem({ startMonth: '2026-04' });
    const later = await change(id, '2026-06', { target: 30_000 });
    const version = await versionOf(id, '2026-05');
    await ok('DELETE', `/plan/items/${id}`, { month: '2026-05', version });
    const totals = ['2026-04', '2026-05', '2026-06'].map(
      async (m) => (await plan(m)).planned.total,
    );
    expect(await Promise.all(totals)).toEqual([20_000, 0, 0]);
    const rows = db.select().from(plannedItems).all();
    expect(rows.map((each) => each.id)).toEqual([id]);
    expect(rows.map((each) => each.id)).not.toContain(later);
    await ok('DELETE', `/plan/items/${id}`, {
      ...{ month: '2026-04', version: await versionOf(id, '2026-04') },
    });
    expect(db.select().from(plannedItems).all()).toEqual([]);
  });

  it('end with all that several changes made of them, in months that follow each other as well', async () => {
    const id = await addItem();
    const june = await change(id, '2026-06', { target: 30_000 });
    const july = await change(june, '2026-07', { target: 40_000 });
    await change(july, '2026-08', { categoryId: ids.fun });
    const once = await addItem({ categoryId: ids.home, once: true, startMonth: '2026-06' });
    await ok('DELETE', `/plan/items/${id}`, { month: '2026-05', version: await versionOf(id) });
    expect(
      db
        .select()
        .from(plannedItems)
        .all()
        .map((each) => each.id),
    ).toEqual([once]);
  });

  it('go on with what each had left after their categories are merged', async () => {
    goTo('2026-04-20');
    const dining = await addItem({ startMonth: '2026-04', rollover: true });
    const fun = await addItem({ startMonth: '2026-04', rollover: true, categoryId: ids.fun });
    spend('2026-04-21', -5_000, ids.dining);
    spend('2026-04-21', -4_000, ids.fun);
    goTo('2026-05-17');
    const ownIds = [
      await change(dining, '2026-05', { target: 21_000 }),
      await change(fun, '2026-05', { target: 11_000 }),
    ];
    await ok('POST', `/categories/${ids.fun}/merge`, { toId: ids.dining });
    const { planned } = await plan();
    // The first of the two has all the spending of April now. Together they had 310.00 left before.
    expect(planned.rows.map(({ id, rolloverIn }) => [id, rolloverIn])).toEqual([
      [ownIds[0], 11_000],
      [ownIds[1], 20_000],
    ]);
  });

  it('are named after a merge when they go on from one that had ended', async () => {
    goTo('2026-04-20');
    const ended = await addItem({ startMonth: '2026-04', rollover: true });
    spend('2026-04-21', -5_000, ids.dining);
    const fun = { categoryId: ids.fun, rollover: true, openingRollover: -700 };
    goTo('2026-05-17');
    const id = await addItem({ ...fun, name: 'Days out' });
    const version = await versionOf(ended);
    await ok('DELETE', `/plan/items/${ended}`, { month: '2026-05', version });
    expect((await row(id)).rolloverIn).toBe(-700);
    // The two never share a month, so nothing overlaps.
    expect(await ok('POST', `/categories/${ids.fun}/merge`, { toId: ids.dining })).toEqual({
      planned: [
        // In April, which was its last month, it covers more as well.
        { name: 'Dining', overlaps: false, carriesOn: false },
        { name: 'Days out', overlaps: false, carriesOn: true },
      ],
    });
    expect((await row(id)).rolloverIn).toBe(15_000);
  });

  it('say of a month between two changes that it is one of several', async () => {
    const id = await addItem({ startMonth: '2026-04' });
    const may = await change(id, '2026-05', { target: 30_000 });
    const june = await change(may, '2026-06', { target: 40_000 });
    expect([(await row(may)).once, (await row(june, '2026-06')).once]).toEqual([false, false]);
    const rollover = { month: '2026-05', version: await versionOf(may), rollover: true };
    expect(refusal(await call('PATCH', `/plan/items/${may}`, rollover))).toEqual([
      ...[422, 'changes_next'],
    ]);
    const once = await addItem({ categoryId: ids.fun, once: true });
    expect((await row(once)).once).toBe(true);
  });

  it('can be for one month only', async () => {
    const id = await addItem({ once: true });
    expect((await plan('2026-06')).planned.rows).toEqual([]);
    const next = await addItem({ once: true, startMonth: '2026-06' });
    const version = await versionOf(id);
    const rollover = { month: '2026-05', version, rollover: true };
    expect(refusal(await call('PATCH', `/plan/items/${id}`, rollover))).toEqual([422, 'once_only']);
    expect(
      (await call('POST', '/plan/items', { ...item(), once: true, rollover: true })).status,
    ).toBe(400);
    // One for the next month is another one, and stays.
    await ok('DELETE', `/plan/items/${id}`, { month: '2026-05', version });
    expect((await plan('2026-06')).planned.rows).toMatchObject([{ id: next }]);
  });
  const item = () => ({
    ...{ categoryId: ids.fun, target: 1, currency: 'CAD', startMonth: '2026-05' },
  });

  it('never cover the same spending twice, nor a category that is no spending', async () => {
    const id = await addItem();
    const create = (values: object) => call('POST', '/plan/items', { ...item(), ...values });
    for (const categoryId of [ids.food, ids.dining, ids.cafes]) {
      const refused = await create({ categoryId });
      expect(refusal(refused)).toEqual([409, 'category_planned']);
      expect(refused.body.error.details).toMatchObject({ id });
    }
    expect((await create({ categoryId: ids.food, currency: 'USD' })).status).toBe(201);
    for (const categoryId of [ids.pay, ids.moved]) {
      expect(refusal(await create({ categoryId }))).toEqual([422, 'not_spending']);
    }
    expect(refusal(await create({ categoryId: newId() }))).toEqual([422, 'unknown_category']);
    const fun = await addItem({ categoryId: ids.fun });
    const moved = { month: '2026-05', version: await versionOf(fun), categoryId: ids.cafes };
    expect(refusal(await call('PATCH', `/plan/items/${fun}`, moved))).toEqual([
      ...[409, 'category_planned'],
    ]);
  });

  it('keep to a category that is there: none can be deleted under them, and a merge moves them', async () => {
    spend('2026-05-02', -3_000, ids.cafes);
    spend('2026-05-03', -500, ids.fun);
    spend('2026-05-04', -70, ids.food);
    const id = await addItem({ categoryId: ids.cafes });
    // The owner hears of it before, and nothing becomes an item for everything.
    expect(await ok('GET', `/categories/${ids.cafes}/usage`)).toMatchObject({ planned: 1 });
    const gone = await call('DELETE', `/categories/${ids.cafes}`, { replacementId: null });
    expect(refusal(gone)).toEqual([409, 'category_in_plan']);
    expect(await row(id)).toMatchObject({ categoryId: ids.cafes, spent: 3_000 });

    const other = await addItem({ categoryId: ids.fun });
    const merge = { toId: ids.fun };
    // And afterwards, by the names that both have now.
    expect(await ok('POST', `/categories/${ids.cafes}/merge`, merge)).toEqual({
      planned: [{ name: 'Fun', overlaps: true, carriesOn: false }],
    });
    const { planned, ...rest } = await plan();
    // Both are for one category now. Nothing counts twice, and each says which other one there is.
    expect(planned.rows.map((each) => [each.id, each.spent, each.overlaps])).toEqual([
      [id, 3_500, other],
      [other, 0, id],
    ]);
    expect(rest.other.total).toBe(70);
  });

  it('are named after a merge when they cover more, and only then', async () => {
    await addItem({ name: 'Eating out' });
    await addItem({ categoryId: ids.fun, name: 'Days out' });
    const bakeries = addCategory(db, 'Bakeries', { parentId: ids.food }).id;
    const bars = addCategory(db, 'Bars', { parentId: ids.dining }).id;
    const merge = (id: string, toId: string) => ok('POST', `/categories/${id}/merge`, { toId });
    // Both were covered already.
    expect(await merge(bars, ids.cafes)).toBeNull();
    // This one comes under the category of an item.
    expect(await merge(bakeries, ids.cafes)).toEqual({
      planned: [{ name: 'Eating out', overlaps: false, carriesOn: false }],
    });
    const replacement = { replacementId: ids.dining };
    expect(await ok('DELETE', `/categories/${ids.fun}`, replacement)).toEqual({
      planned: [
        { name: 'Eating out', overlaps: true, carriesOn: false },
        { name: 'Days out', overlaps: true, carriesOn: false },
      ],
    });
  });

  it('stay two after a merge of what both are for, until the owner takes one out', async () => {
    spend('2026-05-02', -3_000, ids.cafes);
    const id = await addItem({ categoryId: ids.cafes, target: 5_000 });
    const other = await addItem({ categoryId: ids.fun, target: 7_000 });
    await ok('POST', `/categories/${ids.cafes}/merge`, { toId: ids.fun });
    expect((await plan()).planned.rows).toMatchObject([
      { id, target: 5_000, spent: 3_000, overlaps: other },
      { id: other, target: 7_000, spent: 0, overlaps: id },
    ]);
    await ok('DELETE', `/plan/items/${id}`, { month: '2026-05', version: await versionOf(id) });
    expect((await plan()).planned.rows).toMatchObject([
      { id: other, spent: 3_000, overlaps: null },
    ]);
  });
});

it('tells of what is overdue in a currency that has nothing else this month', async () => {
  await addSeries({ startDate: '2026-04-02', accountId: dollars });
  spend('2026-05-02', -3_000, ids.food);
  const { currencies } = await read();
  expect(currencies.map(({ currency, earlier }) => [currency, earlier?.bills])).toEqual([
    ['CAD', { count: 0, amount: 0 }],
    ['USD', { count: 1, amount: 5_000 }],
  ]);
});

describe('what a goal paid', () => {
  const withdraw = async (transactionId: string, amount: number) => {
    setOpeningBalance(db, chequing, '2026-01-01', 500_000);
    const goal: GoalCreate = {
      ...{ name: 'Bike', targetAmount: 60_000, startDate: '2026-04-01', targetDate: null },
      ...{ accountId: chequing, contributionMode: 'manual', monthlyAmount: 10_000 },
      ...{ includeInPlan: true, notes: null, opening: [{ accountId: chequing, amount: 50_000 }] },
    };
    const { id } = await ok('POST', '/goals', goal);
    await ok('POST', `/goals/${id}/entries`, {
      ...{ kind: 'withdraw_spent', accountId: chequing, date: '2026-05-10', amount, transactionId },
    });
    return id as string;
  };

  it('is no spending again, planned or not', async () => {
    const id = await addItem();
    await withdraw(spend('2026-05-10', -9_000, ids.dining), 5_000);
    const may = await plan();
    expect(await row(id)).toMatchObject({
      spent: 4_000,
      fromGoals: 5_000,
      register: { isExact: false },
    });
    expect(may.other.total).toBe(0);
    const { items } = await linesOf({ section: 'planned', key: id });
    expect(items).toMatchObject([{ amount: -9_000, counted: 4_000, fromGoals: 5_000 }]);
  });

  it('comes off the part of a split that was spent, and not off the income in it', async () => {
    const parts = [
      { amount: -5_000, categoryId: ids.food },
      { amount: 2_000, categoryId: ids.pay },
    ];
    await withdraw(spend('2026-05-10', -3_000, null, { parts }), 5_000);
    const may = await plan();
    expect(may.other).toMatchObject({ total: 0, groups: [{ key: ids.food, fromGoals: 5_000 }] });
    expect(may.income).toMatchObject({ total: 0, leftOut: [{ amount: 2_000 }] });
  });
});

describe('a transfer that went into a goal', () => {
  /** Moves 500.00 to savings, which the owner counts in, and links a contribution to one side. */
  const move = async (amount: number, linkTo: 'out' | 'in' | null, goal: object = {}) => {
    const savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
    const out = spend('2026-05-10', -50_000, ids.moved);
    const into = spend('2026-05-11', 50_000, ids.moved, { accountId: savings });
    await ok('POST', '/transfers', { lineIds: [out, into] });
    await ok('PATCH', `/transactions/${out}`, { excludeFromPlan: false });
    const { id } = await ok('POST', '/goals', {
      ...{ name: 'Bike', targetAmount: 90_000, startDate: '2026-05-01', targetDate: null },
      ...{ accountId: savings, contributionMode: 'manual', monthlyAmount: 10_000 },
      ...{ includeInPlan: true, notes: null, opening: [], ...goal },
    });
    const transactionId = linkTo && { out, in: into }[linkTo];
    const entry = { accountId: savings, date: '2026-05-12', amount, transactionId };
    await ok('POST', `/goals/${id}/entries`, { ...entry, kind: 'contribute' });
    const release = () =>
      ok('POST', `/goals/${id}/entries`, { ...entry, kind: 'withdraw_released' });
    return { into, release };
  };

  it.each([
    ['all of it, by the side that left', 50_000, 'out', 0],
    ['a part, by the side that arrived', 20_000, 'in', 30_000],
  ] as const)('counts once: %s', async (_, amount, side, rest) => {
    await move(amount, side);
    expect(figures(await plan())).toEqual([0, rest, amount, 0, 0, -50_000]);
    const { items, total } = await linesOf({ section: 'bills' });
    expect(items).toMatchObject([{ amount: -50_000, counted: rest, toGoals: amount }]);
    expect(total.amount).toBe(rest);
  });

  it('counts in full without a link, for a goal outside the plan and for what it released', async () => {
    await move(20_000, null);
    await move(20_000, 'out', { includeInPlan: false });
    await (await move(20_000, 'out')).release();
    expect((await plan()).bills.total).toBe(150_000);
  });

  it('stays as it is when both sides are in the plan, which cancel', async () => {
    const { into } = await move(50_000, 'out');
    await ok('PATCH', `/transactions/${into}`, { excludeFromPlan: false });
    expect(figures(await plan())).toEqual([50_000, 50_000, 50_000, 0, 0, -50_000]);
  });
});

describe('other spending of the months to come', () => {
  const save = async (changes: Partial<SettingsUpdate>) => {
    const { version, ...settings } = (await plan('2026-06')).settings;
    return call('PUT', '/plan/settings', { ...settings, version, ...changes });
  };

  it('is the average of the months the owner asks for, as far as the records go', async () => {
    spend('2026-02-20', -99_000, ids.fun);
    spend('2026-03-02', -1_000, ids.fun);
    spend('2026-04-02', -2_001, ids.fun);
    const other = async (month = '2026-06') => (await plan(month)).other;
    expect(await other()).toMatchObject({ total: 0, estimate: { mode: 'none' } });
    expect((await save({ otherSpendingMode: 'average', bufferPercent: 10 })).status).toBe(204);
    const june = await other();
    // 30.01 over two months is 15.01, and 16.51 with a tenth more.
    expect(june).toMatchObject({
      total: 1_651,
      estimate: { average: { asked: 12, amount: 1_501, buffer: 150 } },
    });
    const months = june.estimate?.average?.months ?? [];
    expect(months.map(({ month }) => month)).toEqual(['2026-03', '2026-04']);
    const behind = await linesOf({ month: '2026-06', section: 'average', key: '2026-04' });
    expect(behind.total.amount).toBe(2_001);
    // This month and the ones before are what they are.
    expect((await other('2026-05')).estimate).toBeNull();
    expect((await other('2026-04')).total).toBe(2_001);
  });

  it('is an amount of the owner, and refuses one that was made from something outdated', async () => {
    const { version } = (await plan('2026-06')).settings;
    expect((await save({ otherSpendingMode: 'custom' })).status).toBe(400);
    const custom = { otherSpendingMode: 'custom', otherSpendingAmount: 4_000 } as const;
    expect((await save(custom)).status).toBe(204);
    expect((await plan('2026-06')).other.total).toBe(4_000);
    expect(refusal(await save({ ...custom, version }))).toEqual([409, 'plan_changed']);
  });
});
