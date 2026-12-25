import { beforeAll, describe, expect, it } from 'vitest';
import { seedBase } from '../../../db/seed/base.ts';
import { randomFor } from '../../../db/seed/index.ts';
import { comparePeriod, comparisons } from '../../../shared/comparison.ts';
import { addPeriods, type DateRange, periodOf, today } from '../../../shared/dates.ts';
import type { Report } from '../../../shared/reports.ts';
import { type Spending, type SpendingGroup, spendingGroupings } from '../../../shared/spending.ts';
import { recordsBegin } from '../../lib/ledger.ts';
import {
  addAccount,
  addCategory,
  addTransaction,
  createTestDb,
  queryCounted,
  testApp,
} from '../../lib/testing.ts';

const db = createTestDb();
const { app } = testApp({ db });

async function get<T>(path: string, on = app): Promise<T> {
  const response = await on.request(`/api/${path}`);
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
}
const spending = (query: string) => get<Spending>(`spending?${query}`);

beforeAll(() => seedBase({ db, today: today(), random: randomFor('base') }));

const units = ['month', 'quarter', 'year'] as const;
/** The one in progress and the last finished one of each length. */
const periods = units.flatMap((unit) => {
  const now = periodOf(today(), unit);
  return [now, addPeriods(now, -1)];
});
const totalsOf = ({ currencies }: Pick<Report, 'currencies'>) =>
  Object.fromEntries(currencies.map(({ currency, total }) => [currency, total.amount]));
/** What separate SQL says was spent or came in between two days, in each currency with lines then. */
const sumBetween = (side: 'expense' | 'income', from: string, to: string, where = 'true') =>
  Object.fromEntries(
    queryCounted(
      db,
      `select currency, sum(size) as total from line where side = '${side}' and ${where}
        and date between '${from}' and '${to}' group by 1`,
    ).map(({ currency, total }) => [currency, total]),
  );
const spentBetween = (from: string, to: string, where?: string) =>
  sumBetween('expense', from, to, where);

it('is about the current period without one, or in place of one to come', async () => {
  for (const unit of units) {
    const now = periodOf(today(), unit);
    for (const query of [`per=${unit}`, `period=${addPeriods(now, 2)}`]) {
      expect(await spending(query), query).toEqual(await spending(`period=${now}`));
    }
    expect(await spending(`per=${unit}`)).toMatchObject({ period: now, today: today() });
  }
  expect((await spending('')).period).toBe(periodOf(today(), 'month'));
});

describe.each(periods)('the total of %s', (period) => {
  it.each([
    ['', 'true'],
    ['amount=2000..', 'abs(amount) >= 2000'],
    ['category=none', 'category_id is null'],
  ])(
    'is that of the spending report and of separate SQL, filtered by "%s"',
    async (filter, sql) => {
      for (const by of spendingGroupings) {
        const { range, current, history, income } = await spending(
          `period=${period}&by=${by}&${filter}`,
        );
        expect(range.to <= today()).toBe(true);
        const report = await get<Report>(
          `reports?by=${by}&date=${range.from}..${range.to}&${filter}`,
        );
        const expected = spentBetween(range.from, range.to, sql);
        expect(totalsOf(report)).toEqual(expected);
        expect(totalsOf(current)).toMatchObject(expected);
        expect(totalsOf(income)).toEqual(sumBetween('income', range.from, range.to, sql));
        for (const { currency, total } of current.currencies) {
          expect(total.amount).toBe(expected[currency] ?? 0);
          // The last bar of the twelve is the same figure.
          const past = history.currencies.find((section) => section.currency === currency);
          expect(past?.periods.at(-1)?.amount ?? 0).toBe(total.amount);
        }
      }
    },
  );

  it.each(comparisons)('is compared with what separate SQL gives for "%s"', async (compare) => {
    const { comparison, current } = await spending(`period=${period}&compare=${compare}`);
    expect(comparison).toEqual(comparePeriod(period, compare, today(), recordsBegin(db)));
    const { spans } = comparison;
    for (const { currency, compared, groups } of current.currencies) {
      const sums = spans.map(({ from, to }) => Number(spentBetween(from, to)[currency] ?? 0));
      const average = sums.reduce((sum, amount) => sum + amount, 0) / sums.length;
      expect(compared).toBe(spans.length > 0 ? Math.round(average) : null);
      if (compared === null) continue;
      // The groups are rounded one by one.
      const parts = groups.reduce((sum, group) => sum + (group.compared ?? 0), 0);
      expect(Math.abs(parts - compared)).toBeLessThanOrEqual(groups.length);
    }
  });
});

/** Whatever is in a category or, for `own_<id>`, directly in it. */
const inGroup = (key: string) =>
  key.startsWith('own_')
    ? `category_id = '${key.slice(4)}'`
    : `category_id in (
        with recursive under(id) as (
          select '${key}'
          union all
          select c.id from categories c join under on c.parent_id = under.id
        )
        select id from under)`;

it('gives the parts of a category as separate SQL does, now and before', async () => {
  let [direct, onlyBefore] = [0, 0];
  for (const period of periods) {
    for (const compare of ['prior', 'last-year', 'average-3'] as const) {
      const { range, comparison, current } = await spending(`period=${period}&compare=${compare}`);
      const { spans } = comparison;
      for (const { currency, groups } of current.currencies) {
        const check = (group: SpendingGroup) => {
          const about = `${period}, ${compare}, ${currency}: ${group.name}`;
          const between = ({ from, to }: DateRange) =>
            Number(spentBetween(from, to, inGroup(group.key))[currency] ?? 0);
          expect(group.amount, about).toBe(between(range));
          const sum = spans.map(between).reduce((sum, amount) => sum + amount, 0);
          expect(group.compared, about).toBe(
            spans.length > 0 ? Math.round(sum / spans.length) || 0 : null,
          );
          if (group.key.startsWith('own_')) direct += 1;
          if (group.count === 0) onlyBefore += 1;
          if (group.children.length === 0) return;
          const parts = group.children.reduce((sum, part) => sum + part.amount, 0);
          expect(parts, about).toBe(group.amount);
          group.children.forEach(check);
        };
        groups.filter(({ key }) => key !== 'none').forEach(check);
      }
    }
  }
  expect(Math.min(direct, onlyBefore)).toBeGreaterThan(5);
}, 180_000);

it('leaves out dates in the filter, and answers for the period', async () => {
  const period = addPeriods(periodOf(today(), 'month'), -2);
  const plain = await spending(`period=${period}`);
  expect(await spending(`period=${period}&date=2001-01-01..2001-01-02`)).toEqual(plain);
});

it('leaves out what is excluded from reports, and what is dated after today', async () => {
  const { app, db } = testApp();
  const everyday = addAccount(db).id;
  const hidden = addAccount(db, { name: 'Shared', excludeFromReports: true }).id;
  const move = addCategory(db, 'Moves', { kind: 'transfer' }).id;
  const food = addCategory(db, 'Food').id;
  const month = periodOf(today(), 'month');
  const add = (amount: number, rest: object = {}) =>
    addTransaction(db, {
      accountId: everyday,
      categoryId: food,
      date: `${month}-01`,
      amount,
      ...rest,
    });
  add(-1000);
  add(300);
  add(-5, { excludeFromReports: true });
  add(-5, { accountId: hidden });
  add(-5, { categoryId: move });
  add(-5, { date: `${addPeriods(month, 1)}-01` });
  const { current } = await get<Spending>(`spending?period=${month}`, app);
  expect(current.currencies).toHaveLength(1);
  expect(current.currencies[0]?.total).toMatchObject({ amount: 700, refunds: 300, count: 2 });
  expect(current.currencies[0]?.compared).toBeNull();
});

it('answers without any records', async () => {
  const { current, history, comparison, since } = await get<Spending>(
    'spending?period=2026-05',
    testApp().app,
  );
  expect([current.currencies, history.currencies, comparison.missing, since]).toEqual([
    [],
    [],
    'no-records',
    null,
  ]);
});

it.each([
  'period=',
  'per=week',
  'period=2026-13',
  'period=0001',
  'period=2026-05&by=account',
  'period=2026-05&compare=best',
  'period=2026-05&category=food',
])('refuses "%s"', async (query) => {
  expect((await app.request(`/api/spending?${query}`)).status).toBe(400);
});
