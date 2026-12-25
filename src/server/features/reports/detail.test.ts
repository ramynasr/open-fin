import { beforeAll, describe, expect, it } from 'vitest';
import { seedBase } from '../../../db/seed/base.ts';
import { randomFor } from '../../../db/seed/index.ts';
import {
  addPeriods,
  type DateRange,
  periodOf,
  periodRange,
  resolveRange,
  today,
} from '../../../shared/dates.ts';
import type { Detail, DetailGrouping } from '../../../shared/detail.ts';
import { filterFromParams } from '../../../shared/filters.ts';
import type { ReportGroup, ReportLinesPage } from '../../../shared/reports.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTransaction,
  createTestDb,
  queryCounted,
  testApp,
} from '../../lib/testing.ts';

const db = createTestDb();
const { app } = testApp({ db });

async function get<T>(path: string, on = app): Promise<T> {
  const response = await on.request(`/api/reports/${path}`);
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
}
const query = (sql: string) => queryCounted(db, sql);

beforeAll(() => seedBase({ db, today: today(), random: randomFor('base') }));

const thisMonth = periodOf(today(), 'month');
const usual = 'recent-13-month';

/** Which of the lines of the separate SQL are in a category, payee or tag. */
function inGroup(by: DetailGrouping, key: string): string {
  if (by === 'payee') return key === 'none' ? 'payee_id is null' : `payee_id = '${key}'`;
  if (by === 'tag') {
    const tagged = (where: string) =>
      `exists (select 1 from transaction_tags own
        where own.transaction_id in (line.id, line.parent_id) and ${where})`;
    return key === 'none' ? `not ${tagged('true')}` : tagged(`own.tag_id = '${key}'`);
  }
  if (key === 'none') return 'category_id is null';
  if (key.startsWith('own_')) return `category_id = '${key.slice(4)}'`;
  return `category_id in (
    with recursive under(id) as (
      select '${key}' union all
      select c.id from categories c join under on c.parent_id = under.id
    ) select id from under)`;
}
const within = ({ from, to }: DateRange) => `date between '${from}' and '${to}'`;

/** Every figure of a detail, from its answer and from separate SQL. */
async function expectAsInSql(by: DetailGrouping, key: string, type: string, date: string) {
  const detail = await get<Detail>(`detail?by=${by}&key=${key}&type=${type}&date=${date}`);
  const about = `${type} of ${by} ${key}, ${date}`;
  const { dates = { kind: 'all' } } = filterFromParams({ date });
  const range = resolveRange(dates, today());
  expect(detail.range, about).toEqual(range);
  const span = { from: range.from ?? '0000-01-01', to: range.to };
  const side = `side = '${type === 'income' ? 'income' : 'expense'}'`;
  const own = `${side} and ${inGroup(by, key)}`;
  const sum = (where: string, currency: string) =>
    query(`select coalesce(sum(size), 0) as amount, count(*) as count from line
      where ${where} and currency = '${currency}'`)[0] as { amount: number; count: number };

  // Every month from the first to the last, and at least twelve that are over.
  expect(detail.months.at(-1)).toBe(periodOf(range.to, 'month'));
  expect(detail.months.filter((month) => month < thisMonth).length).toBeGreaterThanOrEqual(12);
  expect(detail.months).toEqual(
    detail.months.map((_, index) => addPeriods(detail.months[0] as string, index)),
  );

  const [{ since }] = query(`select min(t.date) as since from transactions t
    join accounts a on a.id = t.account_id
    where a.exclude_from_reports = 0 and t.deleted_at is null`) as [{ since: string }];
  const full = detail.months.filter((month) => {
    const { from, to } = periodRange(month);
    return from >= since && to < today() && month < thisMonth;
  });
  expect(detail.span?.count ?? 0, about).toBe(full.length);

  for (const section of detail.currencies) {
    const { currency, total } = section;
    const here = `${about}, ${currency}`;
    const expected = sum(`${own} and ${within(span)}`, currency);
    expect({ amount: total.amount, count: total.count }, here).toEqual(expected);
    const whole = sum(`${side} and ${within(span)}`, currency).amount;
    expect(section.share, here).toBe(
      total.count === 0 || whole <= 0 ? null : Math.round((expected.amount * 10_000) / whole),
    );

    const byMonth = detail.months.map((month) =>
      sum(
        `${own} and ${within({ ...periodRange(month), to: monthEnd(month, range.to) })}`,
        currency,
      ),
    );
    expect(
      section.months.map((figure) => ({ amount: figure?.amount ?? 0, count: figure?.count ?? 0 })),
      here,
    ).toEqual(byMonth);
    if (full.length > 0) {
      const inFull = full.reduce(
        (all, month) => all + sum(`${own} and date like '${month}-%'`, currency).amount,
        0,
      );
      expect(section.average?.amount, here).toBe(
        Math.sign(inFull) * Math.round(Math.abs(inFull) / full.length) || 0,
      );
    }

    const name =
      detail.insideBy === 'payee'
        ? "coalesce((select name from payees where id = payee_id), 'No payee')"
        : "coalesce((select name from categories where id = top), 'Uncategorised')";
    const rows = query(`select ${name} as name, sum(size) as amount, count(*) as count from line
      where ${own} and ${within(span)} and currency = '${currency}' group by 1`);
    const figures = (groups: ReportGroup[]) =>
      groups.map(({ name, amount, count }) => ({ name, amount, count }));
    const byName = (a: { name?: unknown }, b: { name?: unknown }) =>
      String(a.name) < String(b.name) ? -1 : 1;
    expect(figures(section.inside).sort(byName), here).toEqual(rows.sort(byName));
    expect(section.inside.map(({ amount }) => amount)).toEqual(
      section.inside.map(({ amount }) => amount).sort((a, b) => b - a),
    );

    for (const part of section.parts) {
      const { amount, count } = sum(
        `${side} and ${inGroup('category', part.key)} and ${within(span)}`,
        currency,
      );
      expect({ amount: part.amount, count: part.count }, `${here}: ${part.name}`).toEqual({
        amount,
        count,
      });
    }
    if (section.parts.length > 0) {
      expect(section.parts.reduce((all, { amount }) => all + amount, 0)).toBe(total.amount);
    }

    const largest = query(`select size from line where ${own} and ${within(span)}
      and currency = '${currency}' and size > 0 order by size desc limit 5`);
    expect(
      section.largest.map(({ amount }) => Math.abs(amount)),
      here,
    ).toEqual(largest.map(({ size }) => size));

    const lines = await get<ReportLinesPage>(
      `lines?by=${by}&type=${type}&date=${date}&currency=${currency}&group=${detail.key}`,
    );
    expect(lines.total, here).toEqual(expected);
  }
  return detail;
}
/** The last month stops today, unless the dates go on. */
const monthEnd = (month: string, to: string) => {
  const end = periodRange(month).to;
  return end < today() ? end : to > today() ? to : today();
};

describe('the seeded records, against separate SQL', () => {
  const lastMonth = addPeriods(thisMonth, -1);
  const twoAgo = addPeriods(thisMonth, -2);
  const dates = [
    usual,
    'last-1-month',
    'recent-1-month',
    'last-1-year',
    'all',
    `${twoAgo}-10..${lastMonth}-20`,
  ];
  const keysOf = (sql: string) => query(sql).map(({ key }) => String(key ?? 'none'));

  it('has the figures of every top category, and those of its sub-categories', async () => {
    const tops = keysOf('select distinct top as key from line');
    expect(tops.length).toBeGreaterThan(5);
    let parts = 0;
    for (const key of tops) {
      const [{ kind } = { kind: null }] = query(`select kind from categories where id = '${key}'`);
      const type = kind === 'income' ? 'income' : 'spending';
      const detail = await expectAsInSql('category', key, type, usual);
      expect(detail.isTypeFixed).toBe(kind === 'income' || kind === 'expense');
      for (const part of detail.currencies[0]?.parts ?? []) {
        await expectAsInSql('category', part.key, type, 'last-1-year');
        parts += 1;
      }
    }
    expect(parts).toBeGreaterThan(5);
  });

  it.each(dates)('has the figures for the dates %s', async (date) => {
    const [food] = keysOf(`select top as key from line where side = 'expense' and top is not null
      group by 1 order by count(*) desc limit 1`);
    const [shop] = keysOf(`select payee_id as key from line where side = 'expense'
      and payee_id is not null group by 1 order by count(*) desc limit 1`);
    await expectAsInSql('category', food as string, 'spending', date);
    await expectAsInSql('payee', shop as string, 'spending', date);
  });

  it('has the figures of payees and tags, and of the lines without one', async () => {
    const payees = keysOf(`select payee_id as key from line where payee_id is not null
      group by 1 order by count(*) desc limit 4`);
    const [employer] = keysOf(`select payee_id as key from line where side = 'income'
      and payee_id is not null group by 1 order by count(*) desc limit 1`);
    const tags = keysOf('select id as key from tags');
    expect(tags.length).toBeGreaterThan(1);
    for (const key of [...payees, 'none']) await expectAsInSql('payee', key, 'spending', usual);
    for (const key of [...tags, 'none']) await expectAsInSql('tag', key, 'spending', usual);
    const income = await expectAsInSql('payee', employer as string, 'income', usual);
    expect(income.currencies[0]?.total.amount).toBeGreaterThan(0);
    await expectAsInSql('category', 'none', 'income', usual);
  });
});

describe('a few records', () => {
  const { app, db } = testApp();
  const month = (back: number) => addPeriods(thisMonth, -back);
  let food = '';
  let snacks = '';
  let shop = '';
  beforeAll(() => {
    const everyday = addAccount(db).id;
    const hidden = addAccount(db, { name: 'Shared', excludeFromReports: true }).id;
    food = addCategory(db, 'Food').id;
    snacks = addCategory(db, 'Snacks', { parentId: food }).id;
    shop = addPayee(db, 'Shop').id;
    const add = (date: string, amount: number, rest: object = {}) =>
      addTransaction(db, { accountId: everyday, categoryId: food, date, amount, ...rest });
    // Records begin inside a month, which no average takes.
    add(`${month(3)}-02`, -90_000);
    add(`${month(2)}-01`, -1000, { payeeId: shop });
    add(`${month(2)}-28`, -500, { categoryId: snacks });
    add(`${month(2)}-28`, 300, { categoryId: snacks, payeeId: shop });
    add(`${month(1)}-05`, -4000, { accountId: hidden });
    add(`${month(1)}-05`, -70, { excludeFromReports: true });
  });
  const detail = (rest: string) => get<Detail>(`detail?by=category&key=${food}&${rest}`, app);

  it('averages only the months that the records cover from their first day', async () => {
    const { span, since, currencies } = await detail(`date=${usual}`);
    expect(since).toBe(`${month(3)}-02`);
    expect(span).toEqual({ key: `${month(2)}..${month(1)}`, count: 2 });
    // 1200 in one month and nothing in the other.
    expect(currencies[0]?.average).toEqual({ amount: 600, count: 3 });
    expect(currencies[0]?.total).toMatchObject({ amount: 91_200, refunds: 300, count: 4 });
  });

  it('keeps the filter, for its own figures and for the whole', async () => {
    const only = await detail(`date=${usual}&payee=${shop}`);
    expect(only.currencies[0]).toMatchObject({ total: { amount: 700, count: 2 }, share: 10_000 });
    expect(only.currencies[0]?.parts.map(({ name, amount }) => [name, amount])).toEqual([
      ['Food, no sub-category', 1000],
      ['Snacks', -300],
    ]);
  });

  it('counts what is left out only when asked, and says how much', async () => {
    const { currencies } = await detail(`date=last-1-month&excluded=show`);
    expect(currencies[0]?.total).toMatchObject({ amount: 4070, count: 2, leftOut: 2 });
    expect((await detail('date=last-1-month')).currencies[0]?.total.count).toBe(0);
  });

  it('answers without records, and for a category that is gone', async () => {
    const empty = await get<Detail>('detail?by=payee&key=none', testApp().app);
    expect([empty.currencies, empty.span, empty.since]).toEqual([[], null, null]);
    const gone = `detail?by=category&key=01890000-0000-7000-8000-000000000001&date=${usual}`;
    expect((await get<Detail>(gone, app)).currencies).toEqual([]);
  });

  it.each([
    '',
    'by=category',
    'by=account&key=none',
    'by=tag&key=food',
    'by=tag&key=none&date=soon',
  ])('refuses "%s"', async (text) => {
    expect((await app.request(`/api/reports/detail?${text}`)).status).toBe(400);
  });
});
