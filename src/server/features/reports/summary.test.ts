import { beforeAll, describe, expect, it } from 'vitest';
import { seedBase } from '../../../db/seed/base.ts';
import { randomFor } from '../../../db/seed/index.ts';
import { comparePeriod, currentSpan } from '../../../shared/comparison.ts';
import { addPeriods, type DateRange, periodOf, periodRange, today } from '../../../shared/dates.ts';
import type { Report } from '../../../shared/reports.ts';
import type { Spending } from '../../../shared/spending.ts';
import type { ChangedGroup, Summary } from '../../../shared/summary.ts';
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
const summaryOf = (period: string) => get<Summary>(`reports/summary?period=${period}`);

beforeAll(() => seedBase({ db, today: today(), random: randomFor('base') }));

const thisMonth = periodOf(today(), 'month');
const thisYear = periodOf(today(), 'year');
/** The one in progress and finished ones, the last of them near the first day of the records. */
const months = [0, -1, -2, -9].map((step) => addPeriods(thisMonth, step));
const years = [thisYear, addPeriods(thisYear, -1)];

/** What separate SQL says about the lines between two days. */
const sql = ({ from, to }: DateRange, currency: string, where: string) =>
  Number(
    queryCounted(
      db,
      `select coalesce(sum(size), 0) as sum from line where currency = '${currency}'
        and date between '${from}' and '${to}' and ${where}`,
    )[0]?.sum,
  );
const income = "side = 'income'";
const expense = "side = 'expense'";
const under = (key: string) =>
  key === 'none'
    ? 'category_id is null'
    : `category_id in (
        with recursive under(id) as (
          select '${key}' union all
          select c.id from categories c join under on c.parent_id = under.id
        ) select id from under)`;

describe.each([...months, ...years])('the summary of %s', (period) => {
  it('has the income, spending and net of separate SQL, now and before', async () => {
    const { net, currencies } = await summaryOf(period);
    const range = currentSpan(period, today());
    expect(net.range).toEqual(range);
    expect(currencies.length).toBeGreaterThan(0);
    for (const { currency, net: section } of currencies) {
      const expected = (dates: DateRange) => {
        const [came, went] = [sql(dates, currency, income), sql(dates, currency, expense)];
        return { income: came, spending: went, amount: came - went };
      };
      expect(section.total, currency).toMatchObject(expected(range));
      const { other } = net.comparison ?? {};
      if (other) expect(section.other, currency).toMatchObject(expected(other));
      net.periods.forEach((month, index) => {
        const { from, to } = currentSpan(month, today());
        expect(section.periods[index], month).toMatchObject(expected({ from, to }));
      });
    }
  });

  it('has the categories of the spending page', async () => {
    const summary = await summaryOf(period);
    const page = await get<Spending>(`spending?period=${period}`);
    for (const { currency, spending, income } of summary.currencies) {
      const figures = (groups: { key: string; amount: number; share: number | null }[] = []) =>
        groups.map(({ key, amount, share }) => ({ key, amount, share }));
      const section = page.current.currencies.find((other) => other.currency === currency);
      expect(figures(spending.groups)).toEqual(figures(section?.groups));
      const sources = page.income.currencies.find((other) => other.currency === currency);
      expect(figures(income.groups)).toEqual(figures(sources?.groups));
    }
  });
});

describe.each(months)('the biggest changes of %s', (month) => {
  it('are those of separate SQL, against the month before and the average', async () => {
    const { currencies, average } = await summaryOf(month);
    const on = today();
    const since = recordsBegin(db);
    const names = queryCounted(db, 'select id from categories where parent_id is null');
    const keys = [...names.map(({ id }) => String(id)), 'none'];
    const range = currentSpan(month, on);
    const against = {
      prior: comparePeriod(month, 'prior', on, since).spans,
      average: comparePeriod(month, 'average-12', on, since).spans,
    };
    expect(average?.spans).toEqual(against.average);
    for (const { currency, changes } of currencies) {
      for (const [name, spans] of Object.entries(against)) {
        const found = changes[name as keyof typeof changes];
        if (spans.length === 0) {
          expect(found).toBeNull();
          continue;
        }
        const all = keys.map((key) => {
          const spent = (dates: DateRange) => sql(dates, currency, `${expense} and ${under(key)}`);
          const sum = spans.map(spent).reduce((total, amount) => total + amount, 0);
          return { key, amount: spent(range), compared: Math.round(sum / spans.length) || 0 };
        });
        const sizes = all.map(({ amount, compared }) => amount - compared).sort((a, b) => b - a);
        const sizeOf = ({ amount, compared }: ChangedGroup) => amount - compared;
        expect(found?.more.map(sizeOf)).toEqual(sizes.slice(0, 3).filter((size) => size > 0));
        expect(found?.less.map(sizeOf)).toEqual(
          sizes
            .toReversed()
            .slice(0, 3)
            .filter((size) => size < 0),
        );
        for (const { key, amount, compared } of [...(found?.more ?? []), ...(found?.less ?? [])]) {
          expect({ key, amount, compared }).toEqual(all.find((other) => other.key === key));
        }
      }
    }
  });
});

it('has the largest payees and lines of the month', async () => {
  const month = addPeriods(thisMonth, -1);
  const { from, to } = periodRange(month);
  const payees = await get<Report>(`reports?by=payee&date=${from}..${to}`);
  for (const { currency, payees: top, largest } of (await summaryOf(month)).currencies) {
    const all = payees.currencies.find((section) => section.currency === currency);
    const figures = (groups: Report['currencies'][number]['groups'] = []) =>
      groups.slice(0, 5).map(({ key, name, amount, share }) => ({ key, name, amount, share }));
    expect(figures(top)).toEqual(figures(all?.groups));
    const sizes = queryCounted(
      db,
      `select size from line where currency = '${currency}' and ${expense}
        and date between '${from}' and '${to}' and size > 0 order by size desc limit 5`,
    );
    expect(largest.map(({ amount }) => -amount)).toEqual(sizes.map(({ size }) => size));
  }
});

it('leaves out what is excluded from reports, and what is dated after today', async () => {
  const { app, db } = testApp();
  const everyday = addAccount(db).id;
  const hidden = addAccount(db, { name: 'Shared', excludeFromReports: true }).id;
  const move = addCategory(db, 'Moves', { kind: 'transfer' }).id;
  const add = (amount: number, rest: object = {}) =>
    addTransaction(db, { accountId: everyday, date: `${thisMonth}-01`, amount, ...rest });
  add(-1000);
  add(-5, { excludeFromReports: true });
  add(-5, { accountId: hidden });
  add(-5, { categoryId: move });
  add(-5, { date: `${addPeriods(thisMonth, 1)}-01` });
  const { currencies } = await get<Summary>(`reports/summary?period=${thisMonth}`, app);
  expect(currencies).toHaveLength(1);
  expect(currencies[0]?.net.total).toMatchObject({ income: 0, spending: 1000, count: 1 });
  expect(currencies[0]?.largest).toHaveLength(1);
});

it('answers without any records', async () => {
  const summary = await get<Summary>('reports/summary?period=2026-05', testApp().app);
  expect(summary).toMatchObject({ since: null, currencies: [] });
  expect(summary.net.comparison).toMatchObject({ other: null, missing: 'no-records' });
});

it.each(['period=', 'period=2026-13', 'period=0001', 'period=2026-Q2', 'period=best'])(
  'refuses "%s"',
  async (query) => {
    expect((await app.request(`/api/reports/summary?${query}`)).status).toBe(400);
  },
);

describe('without a period', () => {
  const periodOfAnswer = async (search: string) => {
    const { period, today: day } = await get<Summary>(`reports/summary${search}`);
    expect(day).toBe(today());
    return period;
  };

  it('is about the last month that is over, or this year so far', async () => {
    expect(await periodOfAnswer('')).toBe(addPeriods(thisMonth, -1));
    expect(await periodOfAnswer('?per=month')).toBe(addPeriods(thisMonth, -1));
    expect(await periodOfAnswer('?per=year')).toBe(thisYear);
    expect((await app.request('/api/reports/summary?per=week')).status).toBe(400);
  });

  it('is about the current one instead of one to come', async () => {
    expect(await periodOfAnswer(`?period=${addPeriods(thisMonth, 3)}`)).toBe(thisMonth);
    expect(await periodOfAnswer(`?period=${addPeriods(thisYear, 1)}`)).toBe(thisYear);
  });
});
