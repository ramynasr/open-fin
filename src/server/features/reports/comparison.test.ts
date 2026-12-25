import Papa from 'papaparse';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { seedBase } from '../../../db/seed/base.ts';
import { randomFor } from '../../../db/seed/index.ts';
import { addDays, type DateRange, periodRange, today } from '../../../shared/dates.ts';
import type { Report, ReportGroup, ReportLinesPage } from '../../../shared/reports.ts';
import type { Spending } from '../../../shared/spending.ts';
import { changePreferences } from '../../lib/preferences.ts';
import {
  addAccount,
  addCategory,
  addTag,
  addTransaction,
  createTestDb,
  queryCounted,
  testApp,
} from '../../lib/testing.ts';

type App = ReturnType<typeof testApp>['app'];
async function get<T>(app: App, path: string): Promise<T> {
  const response = await app.request(`/api/reports${path}`);
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
}
const params = (range: { from: string | null; to: string | null }) => `${range.from}..${range.to}`;

// A day in the middle of a month, whenever this runs.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-05-17T12:00:00') });
  expect(today()).toBe('2026-05-17');
});
afterAll(() => void vi.useRealTimers());

it('starts with the default currency of the owner, compared or not', async () => {
  const db = createTestDb();
  const { app } = testApp({ db });
  for (const currency of ['CAD', 'USD'] as const) {
    const { id: accountId } = addAccount(db, { name: currency, currency });
    for (const days of [0, -30, -400]) {
      addTransaction(db, { accountId, amount: -500, date: addDays(today(), days) });
    }
  }
  changePreferences(db, { currency: 'USD' });
  for (const compare of ['', '&compare=prior']) {
    const { currencies } = await get<Report>(app, `?date=recent-1-month${compare}`);
    expect(currencies.map(({ currency }) => currency)).toEqual(['USD', 'CAD']);
  }
});

describe('the seeded records, against separate SQL', () => {
  const db = createTestDb();
  const { app } = testApp({ db });
  beforeAll(() => seedBase({ db, today: today(), random: randomFor('base') }));

  type Kind = 'spending' | 'income';
  const sums = (kind: Kind, group: string, { from, to }: DateRange, where = 'true') =>
    new Map(
      queryCounted(
        db,
        `select currency || ' ' || ${group} as key, sum(size) as total, count(*) as count
         from line where side = '${kind === 'income' ? 'income' : 'expense'}' and ${where}
           and date between '${from}' and '${to}' group by 1`,
      ).map(({ key, total, count }) => [String(key), [Number(total), Number(count)]]),
    );

  const cases: [dates: string, compare: string, now: string, other: string][] = [
    ['recent-1-month', 'prior', '2026-05-01..2026-05-17', '2026-04-01..2026-04-17'],
    ['recent-1-month', 'last-year', '2026-05-01..2026-05-17', '2025-05-01..2025-05-17'],
    ['last-1-month', 'prior', '2026-04-01..2026-04-30', '2026-03-01..2026-03-31'],
    ['last-1-month', 'last-year', '2026-04-01..2026-04-30', '2025-04-01..2025-04-30'],
    ['recent-1-quarter', 'prior', '2026-04-01..2026-05-17', '2026-01-01..2026-02-16'],
    ['recent-1-year', 'prior', '2026-01-01..2026-05-17', '2025-01-01..2025-05-17'],
    ['recent-3-month', 'prior', '2026-03-01..2026-05-17', '2025-12-01..2026-02-17'],
    ['2026-05-01..2026-05-31', 'prior', '2026-05-01..2026-05-17', '2026-04-01..2026-04-17'],
    ['2026-03-10..2026-03-20', 'prior', '2026-03-10..2026-03-20', '2026-02-27..2026-03-09'],
    ['2026-03-10..2026-03-20', 'last-year', '2026-03-10..2026-03-20', '2025-03-10..2025-03-20'],
    [
      'recent-1-month',
      '2025-08-03..2025-10-04',
      '2026-05-01..2026-05-17',
      '2025-08-03..2025-10-04',
    ],
  ];
  const split = (text: string): DateRange => {
    const [from = '', to = ''] = text.split('..');
    return { from, to };
  };

  it.each(cases)('%s with %s', async (dates, compare, now, other) => {
    for (const [query, kind, group, where] of [
      ['by=category', 'spending', "coalesce(top, 'none')", 'true'],
      ['by=payee', 'spending', "coalesce(payee_id, 'none')", 'true'],
      ['by=account&type=income', 'income', 'account_id', 'true'],
      ['by=category&refunds=separate', 'spending', "coalesce(top, 'none')", 'not is_refund'],
      ['by=category&amount=2000..', 'spending', "coalesce(top, 'none')", 'abs(amount) >= 2000'],
    ] as const) {
      const report = await get<Report>(app, `?date=${dates}&compare=${compare}&${query}`);
      expect(params(report.range), query).toBe(now);
      expect(report.comparison, query).toEqual({
        ...{ compare, other: split(other), missing: null, partlySince: null },
        cutFrom: dates === '2026-05-01..2026-05-31' ? '2026-05-31' : null,
      });
      const [before, after] = [split(other), split(now)].map((range) => ({
        groups: sums(kind, group, range, where),
        total: sums(kind, "'all'", range, where),
      }));
      const found = (pick: (group: ReportGroup) => { amount: number; count: number }) =>
        new Map(
          report.currencies.flatMap(({ currency, groups }) =>
            groups
              .map((row) => [`${currency} ${row.key}`, pick(row)] as const)
              .filter(([, { count }]) => count > 0)
              .map(([key, { amount, count }]) => [key, [amount, count]] as const),
          ),
        );
      const nothing = { amount: 0, count: 0 };
      expect(
        found((row) => row),
        query,
      ).toEqual(after?.groups);
      expect(
        found(({ other = nothing }) => other),
        query,
      ).toEqual(before?.groups);
      for (const { currency, total, other = nothing } of report.currencies) {
        expect([total.amount, total.count]).toEqual(after?.total.get(`${currency} all`) ?? [0, 0]);
        expect([other.amount, other.count]).toEqual(before?.total.get(`${currency} all`) ?? [0, 0]);
      }
    }
  });

  it('gives both sides of net income', async () => {
    const report = await get<Report>(app, '?type=net&date=recent-1-month&compare=prior');
    const before = split('2026-04-01..2026-04-17');
    const [income, spending] = (['income', 'spending'] as const).map((kind) =>
      sums(kind, "'all'", before),
    );
    expect(report.currencies.map(({ currency }) => currency)).toEqual(['CAD', 'USD']);
    for (const { currency, other } of report.currencies) {
      const [came = 0] = income?.get(`${currency} all`) ?? [];
      const [went = 0] = spending?.get(`${currency} all`) ?? [];
      expect(other).toMatchObject({ income: came, spending: went, amount: came - went });
    }
  });

  it('opens exactly the lines behind either figure', async () => {
    const query = 'by=category&refunds=separate';
    const report = await get<Report>(app, `?date=recent-1-month&compare=prior&${query}`);
    const other = report.comparison?.other as DateRange;
    let checked = 0;
    for (const { currency, groups } of report.currencies) {
      for (const row of groups.flatMap((group) => [group, ...group.children])) {
        for (const [figure, range] of [
          [row, report.range],
          [row.other, other],
        ] as const) {
          const { total } = await get<ReportLinesPage>(
            app,
            `/lines?${query}&date=${params(range)}&currency=${currency}&group=${row.key}`,
          );
          expect(total).toEqual({ amount: figure?.amount, count: figure?.count });
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(40);
  });

  it('changes nothing about a report that compares with nothing', async () => {
    const plain = await get<Report>(app, '?date=recent-3-month');
    expect(JSON.stringify(plain)).not.toMatch(/"(other|comparison)"/);
    const compared = await get<Report>(app, '?date=recent-3-month&compare=prior');
    const now = { ...compared, comparison: undefined };
    for (const [index, section] of plain.currencies.entries()) {
      expect(now.currencies[index]).toMatchObject({ total: section.total });
      expect(now.currencies[index]?.groups).toMatchObject(
        section.groups.map(({ children: _, ...group }) => group),
      );
    }
  });
});

describe('a small set of records', () => {
  const db = createTestDb();
  const { app } = testApp({ db });
  const everyday = addAccount(db).id;
  const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
  const shared = addAccount(db, { name: 'Shared', excludeFromReports: true }).id;
  const food = addCategory(db, 'Food').id;
  const bread = addCategory(db, 'Bread', { parentId: food }).id;
  const gifts = addCategory(db, 'Gifts').id;
  const tag = addTag(db, 'Trip').id;
  const add = (date: string, amount: number, categoryId: string, rest: object = {}) =>
    addTransaction(db, { accountId: everyday, date, amount, categoryId, ...rest });
  beforeAll(() => {
    add('2026-03-12', -4000, food);
    add('2026-04-02', -1000, gifts, { tagIds: [tag] });
    add('2026-04-10', -2000, food);
    add('2026-04-17', 500, food);
    add('2026-04-18', -9900, food);
    add('2026-05-01', -1200, bread);
    add('2026-05-17', -300, food);
    // Dated after today, so in no period that has only come this far.
    add('2026-05-20', -7700, food);
    add('2026-04-05', -800, food, { accountId: dollars });
    add('2026-02-03', -50, food, { accountId: shared });
    add('2026-04-04', -60, food, { accountId: shared });
    add('2026-05-04', -70, food, { accountId: shared });
  });
  const outline = ({ name, amount, other, children }: ReportGroup): unknown[] => [
    ...[name, amount, other?.amount],
    ...children.map(outline),
  ];
  const outlines = ({ currencies }: Report) =>
    currencies.map(({ currency, total, other, groups }) => [
      ...[currency, total.amount, other?.amount],
      ...groups.map(outline),
    ]);

  it('has the groups, parts and currencies that only the other dates have', async () => {
    const report = await get<Report>(app, '?date=2026-05-01..2026-05-31&compare=prior');
    expect(outlines(report)).toEqual([
      [
        ...['CAD', 1500, 2500],
        ['Food', 1500, 1500, ['Bread', 1200, 0], ['Food, no sub-category', 300, 1500]],
        ['Gifts', 0, 1000],
      ],
      ['USD', 0, 800, ['Food', 0, 800]],
    ]);
    // A share of nothing is none.
    expect(report.currencies.map(({ groups }) => groups.at(-1)?.share)).toEqual([0, null]);
  });

  it('shows what is left out for both alike, and says how many lines that is', async () => {
    const report = await get<Report>(app, '?date=recent-1-month&compare=prior&excluded=show');
    const [cad] = report.currencies;
    expect([cad?.total, cad?.other]).toMatchObject([
      { amount: 1570, leftOut: 1 },
      { amount: 2560, leftOut: 1 },
    ]);
    // Its records begin earlier, with an account that others do not count.
    const old = '?date=2026-03-01..2026-03-31&compare=prior';
    expect((await get<Report>(app, old)).comparison?.missing).toBe('no-records');
    const shown = await get<Report>(app, `${old}&excluded=show`);
    expect(shown.comparison).toMatchObject({ missing: null, partlySince: '2026-02-03' });
    expect(shown.currencies[0]?.other).toMatchObject({ amount: 50, leftOut: 1 });
  });

  it('says from which day there are records, or that there are none', async () => {
    const partly = await get<Report>(app, '?date=2026-04-01..2026-04-30&compare=prior');
    expect(partly.comparison).toMatchObject({ partlySince: '2026-03-12', missing: null });
    expect(partly.currencies[0]?.other?.amount).toBe(4000);
    const chosen = await get<Report>(app, '?compare=2026-03-12..2026-03-31&date=recent-1-month');
    expect(chosen.comparison?.partlySince).toBeNull();
    for (const [query, missing] of [
      ['date=recent-1-month&compare=last-year', 'no-records'],
      ['date=recent-1-month&compare=2024-01-01..2026-03-11', 'no-records'],
      ['date=all&compare=prior', 'all-time'],
      ['date=2026-06-01..2026-06-30&compare=prior', 'not-begun'],
      ['date=recent-1-month&compare=2026-05-18..2026-05-31', 'not-begun'],
    ]) {
      const report = await get<Report>(app, `?${query}`);
      expect(report.comparison, query).toMatchObject({ other: null, missing, partlySince: null });
      expect(JSON.stringify(report.currencies), query).not.toContain('"other"');
    }
  });

  /** What is spent in Canadian dollars between two days, by separate SQL. */
  const spent = ({ from, to }: { from: string | null; to: string | null }) => {
    const [row] = queryCounted(
      db,
      `select coalesce(sum(size), 0) as total from line
       where side = 'expense' and currency = 'CAD' and date between '${from}' and '${to}'`,
    );
    return Number(row?.total);
  };

  // Counted accounts have records from 12 March on.
  it.each([
    ['inside this period', '2026-03-01..2026-03-31', '2026-04-01..2026-04-30', true],
    ['inside the other period', '2026-04-01..2026-04-30', '2026-03-01..2026-03-31', true],
    ['inside both', '2026-03-01..2026-04-30', '2026-03-10..2026-03-20', true],
    ['before both', '2026-04-01..2026-04-30', '2026-03-12..2026-03-31', false],
  ])('compares amounts when records begin %s', async (_, dates, compare, isPartly) => {
    const query = `date=${dates}&compare=${compare}`;
    const { range, comparison, currencies } = await get<Report>(app, `?${query}`);
    expect(comparison).toMatchObject({
      ...{ missing: null, partlySince: isPartly ? '2026-03-12' : null },
    });
    const cad = currencies.find(({ currency }) => currency === 'CAD');
    const other = comparison?.other as DateRange;
    expect([params(range), params(other)]).toEqual([dates, compare]);
    const [now, before] = [spent(range), spent(other)];
    expect([now > 0, before > 0]).toEqual([true, true]);
    expect([cad?.total.amount, cad?.other?.amount]).toEqual([now, before]);

    const { rows } = await readCsv(`layout=nested&${query}`);
    const total = rows.find(([currency, row]) => currency === 'CAD' && row === 'Total');
    const money = (amount: number) => (amount / 100).toFixed(2);
    expect(total?.slice(6, 9)).toEqual([money(now), money(before), money(now - before)]);
    const percents = rows.slice(1).map((row) => row[9]);
    expect(percents.some((percent) => percent !== '')).toBe(!isPartly);
    // The name of each column says it for its own dates.
    const from = (text: string) => (text < '2026-03-12' ? ', records from 2026-03-12' : '');
    expect(rows[0]?.slice(6, 8)).toEqual([
      `This period, ${dates.replace('..', ' to ')}${from(dates)}`,
      `Other period, ${compare.replace('..', ' to ')}${from(compare)}`,
    ]);
  });

  it.each([
    ['inside the other period', '2026-04', '2026-03-12', null],
    ['inside this period', '2026-03', null, 'no-records'],
    ['before both', '2026-05', null, null],
  ])('says the same as the spending page: records begin %s', async (_, period, since, missing) => {
    const response = await app.request(`/api/spending?period=${period}&compare=prior`);
    const spending = (await response.json()) as Spending;
    const month = periodRange(period);
    const report = await get<Report>(app, `?date=${month.from}..${month.to}&compare=prior`);
    for (const { comparison } of [spending, report]) {
      expect(comparison).toMatchObject({ partlySince: since, missing });
    }
    const cad = report.currencies.find(({ currency }) => currency === 'CAD');
    const before = missing ? null : spent(report.comparison?.other as DateRange);
    const section = spending.current.currencies.find(({ currency }) => currency === 'CAD');
    expect([section?.total.amount, section?.compared]).toEqual([spent(report.range), before]);
    expect([cad?.total.amount, cad?.other?.amount ?? null]).toEqual([spent(report.range), before]);
  });

  it('needs dates to compare, because without them it counts what is still to come', async () => {
    for (const path of ['?compare=prior', '/export?layout=flat&compare=2026-04-01..2026-04-30']) {
      const response = await app.request(`/api/reports${path}`);
      expect(response.status, path).toBe(400);
      expect(await response.text()).toContain('Give the dates of the report too');
    }
    const [plain, whole] = [await get<Report>(app, ''), await get<Report>(app, '?date=all')];
    expect(
      (plain.currencies[0]?.total.amount ?? 0) - (whole.currencies[0]?.total.amount ?? 0),
    ).toBe(7700);
    // Chosen dates that go on after today have begun.
    const query = '?date=2026-04-01..2026-04-30&compare=2026-05-17..2026-05-31';
    expect((await get<Report>(app, query)).currencies[0]?.other?.amount).toBe(8000);
  });

  it.each([
    'compare=2026-04-30..2026-04-01',
    'compare=2026-02-30..2026-04-01',
    'compare=2026-04-01',
    'compare=none',
    'compare=',
  ])('refuses "%s"', async (query) => {
    for (const path of [`?${query}`, `/export?layout=flat&${query}`]) {
      expect((await app.request(`/api/reports${path}`)).status, path).toBe(400);
    }
  });

  async function readCsv(query: string) {
    const response = await app.request(`/api/reports/export?${query}`);
    expect(response.status, query).toBe(200);
    const name = response.headers.get('content-disposition');
    return { rows: Papa.parse<string[]>((await response.text()).trim()).data, name };
  }

  it('exports both periods in a row, with the difference', async () => {
    const { rows, name } = await readCsv('layout=nested&date=recent-1-month&compare=prior');
    expect(name).toContain(
      'spending-by-category-2026-05-01-to-2026-05-17-against-2026-04-01-to-2026-04-17.csv',
    );
    expect(
      rows.map(([currency, row, level, group, , , ...cells]) => [
        ...[currency, row, level, group],
        ...cells,
      ]),
    ).toEqual([
      [
        ...['Currency', 'Row', 'Level', 'Group'],
        ...['This period, 2026-05-01 to 2026-05-17', 'Other period, 2026-04-01 to 2026-04-17'],
        ...['Difference', 'Difference in percent', 'Lines', 'Lines, other period'],
      ],
      ['CAD', 'Group', '1', 'Food', '15.00', '15.00', '0.00', '0', '2', '2'],
      ['CAD', 'Group', '2', 'Bread', '12.00', '0.00', '12.00', '', '1', '0'],
      ['CAD', 'Group', '2', 'Food, no sub-category', '3.00', '15.00', '-12.00', '-80', '1', '2'],
      ['CAD', 'Group', '1', 'Gifts', '0.00', '10.00', '-10.00', '-100', '0', '1'],
      ['CAD', 'Total', '1', 'Total', '15.00', '25.00', '-10.00', '-40', '2', '3'],
      ['USD', 'Group', '1', 'Food', '0.00', '8.00', '-8.00', '-100', '0', '1'],
      ['USD', 'Total', '1', 'Total', '0.00', '8.00', '-8.00', '-100', '0', '1'],
    ]);
  });

  it('exports a row per group and period, with refunds as a column', async () => {
    const query = 'layout=flat&date=recent-1-month&compare=prior&refunds=separate&by=tag';
    const { rows } = await readCsv(query);
    expect(rows.map((row) => [row[0], row[2], ...row.slice(5)])).toEqual([
      ['Currency', 'Group', 'Dates', 'Amount', 'Refunds', 'Lines'],
      ['CAD', 'Untagged', '2026-05-01 to 2026-05-17', '15.00', '0.00', '2'],
      ['CAD', 'Untagged', '2026-04-01 to 2026-04-17', '20.00', '5.00', '1'],
      ['CAD', 'Trip', '2026-05-01 to 2026-05-17', '0.00', '0.00', '0'],
      ['CAD', 'Trip', '2026-04-01 to 2026-04-17', '10.00', '0.00', '1'],
      ['CAD', 'Total, each line once', '2026-05-01 to 2026-05-17', '15.00', '0.00', '2'],
      ['CAD', 'Total, each line once', '2026-04-01 to 2026-04-17', '30.00', '5.00', '2'],
      ['USD', 'Untagged', '2026-05-01 to 2026-05-17', '0.00', '0.00', '0'],
      ['USD', 'Untagged', '2026-04-01 to 2026-04-17', '8.00', '0.00', '1'],
      ['USD', 'Total, each line once', '2026-05-01 to 2026-05-17', '0.00', '0.00', '0'],
      ['USD', 'Total, each line once', '2026-04-01 to 2026-04-17', '8.00', '0.00', '1'],
    ]);
  });

  it('exports no percentage against dates with records of only a part', async () => {
    const { rows } = await readCsv(
      'layout=nested&type=net&date=2026-04-01..2026-04-30&compare=prior&q=',
    );
    expect(rows[0]?.[7]).toBe('Other period, 2026-03-01 to 2026-03-31, records from 2026-03-12');
    const cad = rows.filter(([currency]) => currency === 'CAD');
    expect(cad.map((row) => [row[3], ...row.slice(6, 10)])).toEqual([
      ['Income', '0.00', '0.00', '0.00', ''],
      ['Spending', '124.00', '40.00', '84.00', ''],
      ['Net income', '-124.00', '-40.00', '-84.00', ''],
    ]);
    const plain = await readCsv('layout=nested&date=recent-1-month&compare=last-year');
    expect(plain.rows[0]).toContain('Average per full month');
  });
});
