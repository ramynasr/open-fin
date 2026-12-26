import { sql } from 'drizzle-orm';
import Papa from 'papaparse';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { savedReports } from '../../../db/schema/index.ts';
import { seedBase } from '../../../db/seed/base.ts';
import { randomFor } from '../../../db/seed/index.ts';
import { addPeriods, periodOf, periodRange, periodsIn, today } from '../../../shared/dates.ts';
import {
  type Filter,
  filterFromParams,
  mostRecords,
  toLedgerFilter,
} from '../../../shared/filters.ts';
import { newId } from '../../../shared/ids.ts';
import { averageOfRow, fullPeriods } from '../../../shared/report-table.ts';
import {
  type Drill,
  drillToParams,
  type Report,
  type ReportGroup,
  type ReportLinesPage,
  registerFilter,
  reportQuery,
} from '../../../shared/reports.ts';
import type { SavedReport, SavedReportConfig } from '../../../shared/saved-reports.ts';
import { ledgerLines } from '../../lib/ledger.ts';
import { reassignCategory, reassignPayee, reassignTag } from '../../lib/reassign.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
  createTestDb,
  requester,
  testApp,
} from '../../lib/testing.ts';
import { readReference } from '../reference/service.ts';

const get = async <T>(app: ReturnType<typeof testApp>['app'], path: string): Promise<T> => {
  const response = await app.request(`/api/reports${path}`);
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
};
async function readCsv(app: ReturnType<typeof testApp>['app'], query: string) {
  const response = await app.request(`/api/reports/export?${query}`);
  expect(response.status, query).toBe(200);
  // `text()` would drop the byte-order mark.
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer());
  expect(text.startsWith('\uFEFF')).toBe(true);
  const { data } = Papa.parse<Record<string, string>>(text.slice(1), {
    header: true,
    skipEmptyLines: true,
  });
  return { rows: data, headers: response.headers };
}
const clean = (params: object): Record<string, string> => JSON.parse(JSON.stringify(params));
const cents = (text = '') => Math.round(Number(text) * 100);

describe('the seeded records, against separate SQL', () => {
  const db = createTestDb();
  const { app } = testApp({ db });
  beforeAll(() => seedBase({ db, today: today(), random: randomFor('base') }));

  const year = Number(today().slice(0, 4));
  /** From the middle of a month, so that the first one is cut short, to the day it is. */
  const from = `${year - 1}-01-15`;
  const dates = `date=${from}..${today()}`;

  /** Every line with its spending side, put together without the ledger helper. */
  const lines = `
    with recursive tree(id, top, kind) as (
      select id, id, kind from categories where parent_id is null
      union all
      select c.id, tree.top, tree.kind from categories c join tree on c.parent_id = tree.id
    ),
    whole as (
      select t.id, t.amount, t.category_id, t.date, t.account_id, t.exclude_from_reports as is_out
      from transactions t
      where t.parent_id is null and t.deleted_at is null and t.id not in (
        select parent_id from transactions where parent_id is not null and deleted_at is null)
      union all
      select part.id, part.amount, part.category_id, t.date, t.account_id,
        max(part.exclude_from_reports, t.exclude_from_reports)
      from transactions part join transactions t on t.id = part.parent_id
      where part.deleted_at is null and t.deleted_at is null
    ),
    spent as (
      select a.currency, tree.top, substr(whole.date, 1, 7) as month, -whole.amount as size,
        max(is_out, a.exclude_from_reports) as is_out
      from whole join accounts a on a.id = whole.account_id
        left join tree on tree.id = whole.category_id
      where whole.date between '${from}' and '${today()}'
        and (tree.kind = 'expense' or (coalesce(tree.kind, 'transfer') = 'transfer' and whole.amount <= 0))
    )`;
  type Row = Record<string, string | number | null>;
  const query = (sql: string) => db.$client.prepare(`${lines} ${sql}`).all() as Row[];
  const since = () =>
    (
      db.$client
        .prepare(
          `select min(t.date) as since from transactions t join accounts a on a.id = t.account_id
            where a.exclude_from_reports = 0 and t.parent_id is null and t.deleted_at is null`,
        )
        .get() as { since: string }
    ).since;
  const topName = "coalesce((select name from categories where id = top), 'Uncategorised')";

  it.each([
    ['', 'is_out = 0'],
    ['&excluded=show', 'true'],
  ])('totals and averages of the matrix%s', async (params, where) => {
    const report = await get<Report>(app, `?${dates}${params}`);
    const span = fullPeriods(report, today(), since());
    if (!span) throw new Error('No full month');
    const months = `month > '${from.slice(0, 7)}' and month < '${today().slice(0, 7)}'`;
    const [{ count }] = query(
      `select count(distinct month) as count from spent where ${months}`,
    ) as [{ count: number }];
    expect(span.count).toBe(count);

    const about = `sum(size) as total, coalesce(sum(size) filter (where ${months}), 0) as full`;
    const key = (row: { currency: string; name: string }) => `${row.currency} ${row.name}`;
    const rounded = (sum: number) => Math.sign(sum) * Math.round(Math.abs(sum) / span.count);
    const expected = [
      ...query(
        `select currency, ${topName} as name, ${about} from spent where ${where} group by 1, 2`,
      ),
      ...query(`select currency, 'Total' as name, ${about} from spent where ${where} group by 1`),
    ].map((row) => [key(row as never), row.total, rounded(Number(row.full))]);
    const found = report.currencies.flatMap(({ currency, total, periods, groups }) =>
      [...groups, { ...total, name: 'Total', periods }].map((row) => [
        key({ currency, name: row.name }),
        row.amount,
        averageOfRow(row.periods, report.periods, span).amount,
      ]),
    );
    expect(found.toSorted()).toEqual(expected.toSorted());

    // The columns: each month over all groups.
    for (const { currency, periods } of report.currencies) {
      const rows = query(`select month, sum(size) as total, sum(is_out) as out from spent
        where ${where} and currency = '${currency}' group by 1`);
      const byMonth = new Map(rows.map(({ month, ...row }) => [month, row]));
      expect(periods.map(({ amount }) => amount)).toEqual(
        report.periods.map((month) => byMonth.get(month)?.total ?? 0),
      );
      if (params) {
        expect(periods.reduce((sum, { leftOut = 0 }) => sum + leftOut, 0)).toBe(
          rows.reduce((sum, { out }) => sum + Number(out), 0),
        );
        if (currency === 'CAD') expect(rows.some(({ out }) => Number(out) > 0)).toBe(true);
      }
    }
  });

  it('opens exactly the lines behind an average', async () => {
    const report = await get<Report>(app, `?${dates}`);
    const span = fullPeriods(report, today(), since());
    const [section] = report.currencies;
    const [group] = section?.groups ?? [];
    if (!span || !section || !group) throw new Error('Nothing was spent');
    const { amount, count } = averageOfRow(group.periods, report.periods, span);
    const page = await get<ReportLinesPage>(
      app,
      `/lines?${dates}&currency=${section.currency}&group=${group.key}&period=${span.key}`,
    );
    expect(page.total.count).toBe(count);
    expect(Math.round(page.total.amount / span.count)).toBe(amount);
  });

  it.each([
    'by=category',
    'type=net',
    'by=payee&kind=expense',
    'by=tag&kind=expense',
    'by=category&kind=income.expense&refunds=separate',
    'type=income&by=account',
    // Both ways a filter can say it all, transfers included.
    'type=net&reports=no',
    'by=category&direction=out',
    'type=income&direction=in',
  ])('links to every line behind a figure, left out or not: %s', async (text) => {
    const query = `${dates}&${text}&excluded=show`;
    const params = Object.fromEntries(new URLSearchParams(query));
    const about = {
      ...{ filter: filterFromParams(params), config: reportQuery.parse(params) },
      ...readReference(db, true),
    };
    const report = await get<Report>(app, `?${query}`);
    const drills = report.currencies.flatMap(({ currency, groups }): Drill[] => [
      { currency },
      { currency, period: report.periods[2] },
      ...groups.slice(0, 2).map(({ key }) => ({ currency, group: { keys: [key] } })),
    ]);
    let leftOut = 0;
    const inexact: Drill[] = [];
    for (const drill of drills) {
      const figure = new URLSearchParams(clean(drillToParams(drill)));
      const page = await get<ReportLinesPage>(app, `/lines?${query}&limit=200&${figure}`);
      const link = registerFilter({ ...about, drill, kinds: page.kinds, range: page.range });
      if (!link) throw new Error(`There is no link for ${JSON.stringify(drill)}`);
      const found = ledgerLines(db, toLedgerFilter(link.filter, 'all', today()));
      const ids = new Set(found.map(({ id }) => id));
      const why = JSON.stringify([drill, link]);
      const missing = page.items.filter(({ id }) => !ids.has(id));
      expect(missing, why).toEqual([]);
      // Otherwise the panel says that the list has more.
      if (link.isExact) expect(ids.size, why).toBe(page.total.count);
      else inexact.push(drill);
      leftOut += page.items.filter(({ inReports }) => !inReports).length;
    }
    expect(leftOut).toBeGreaterThan(0);
    // Only a side with transfers in it cannot be told apart, and only when both ways are asked for.
    if (/net|direction|kind=/.test(text)) expect(inexact).toEqual([]);
    else expect(inexact).not.toEqual([]);
  });

  it.each([
    'by=category',
    'by=payee&bucket=quarter',
    'by=tag',
    'by=category&level=2&refunds=separate',
    'type=income&by=account&bucket=year',
    'type=net&refunds=separate',
    'by=category&excluded=show&category=not.none',
  ])('the export says what the report does: %s', async (params) => {
    const report = await get<Report>(app, `?${dates}&${params}`);
    const flat = await readCsv(app, `${dates}&${params}&layout=flat`);
    const nested = await readCsv(app, `${dates}&${params}&layout=nested`);
    const isNet = report.type === 'net';
    const totals = (rows: Record<string, string>[], name: string) =>
      rows.filter((row) => row.Row === 'Total').map((row) => [row.Currency, cents(row[name])]);
    expect(report.currencies.length).toBeGreaterThan(0);
    expect(totals(nested.rows, 'Total')).toEqual(
      report.currencies.map(({ currency, total }) => [currency, total.amount]),
    );
    expect(totals(flat.rows, 'Amount')).toEqual(
      report.currencies.flatMap(({ currency, periods }) =>
        periods.map(({ amount }) => [currency, amount]),
      ),
    );
    if (report.refunds === 'separate') {
      const refunds = nested.rows.filter(({ Row }) => Row === 'Refunds');
      expect(
        refunds.map((row) => [cents(row.Total), ...report.periods.map((key) => cents(row[key]))]),
      ).toEqual(
        report.currencies.map(({ total, periods }) => [total, ...periods].map((f) => f.refunds)),
      );
    }
    if (isNet) return;
    // No two rows could be added together by mistake.
    const places = flat.rows.map((row) => [row.Currency, row['Group id'], row.Period].join());
    expect(new Set(places).size).toBe(places.length);
    expect(
      flat.rows
        .filter(({ Row }) => Row === 'Group')
        .map((row) => [row.Currency, row.Group, row.Period, cents(row.Amount), Number(row.Lines)]),
    ).toEqual(
      report.currencies.flatMap(({ currency, groups }) =>
        groups.flatMap(({ name, periods }) =>
          report.periods.map((period, index) => [
            currency,
            name,
            period,
            periods[index]?.amount ?? 0,
            periods[index]?.count ?? 0,
          ]),
        ),
      ),
    );
    const outline = (groups: ReportGroup[], level = 1): unknown[] =>
      groups.flatMap(({ name, amount, count, refunds, children }) => [
        [level, name, amount, count, refunds],
        ...outline(children, level + 1),
      ]);
    expect(
      nested.rows
        .filter(({ Row }) => Row === 'Group')
        .map((row) => [Number(row.Level), row.Group, cents(row.Total), Number(row.Lines)]),
    ).toEqual(
      report.currencies.flatMap(({ groups }) =>
        (outline(groups) as unknown[][]).map((row) => row.slice(0, 4)),
      ),
    );
  });
});

describe('averages when the records begin', () => {
  const month = (back: number) => addPeriods(periodOf(today(), 'month'), -back);
  const range = `${month(6)}-01..${today()}`;

  /** The average per month in the sheet and in the file, and by SQL over the months that count. */
  async function averages(first: string, date: string) {
    const db = createTestDb();
    const { app } = testApp({ db });
    const accountId = addAccount(db).id;
    const [food, home] = [addCategory(db, 'Food').id, addCategory(db, 'Home').id];
    // The records begin with something else than the spending of the report.
    addTransaction(db, { accountId, date: first, amount: 5000, categoryId: null });
    const add = (back: number, amount: number, categoryId = food) =>
      addTransaction(db, { accountId, date: `${month(back)}-28`, amount, categoryId });
    add(2, -12_000);
    add(1, -12_000);
    add(1, -700, home);
    const params = `date=${date}&category=${food}.${home}`;
    const report = await get<Report>(app, `?${params}`);
    expect(report.since).toBe(first);
    const span = fullPeriods(report, today(), first);
    const { rows } = await readCsv(app, `${params}&layout=nested`);
    const net = await readCsv(app, `${params}&type=net&layout=nested`);
    const whole = periodsIn({ from: first, to: `${month(1)}-01` }, 'month').filter(
      (key) => key >= month(6) || date !== range,
    );
    const covered = whole.filter((key) => periodRange(key).from >= first);
    const sum = (where: string) =>
      (
        db.$client
          .prepare(
            `select coalesce(-sum(amount), 0) as sum from transactions
              where substr(date, 1, 7) in (${covered.map((key) => `'${key}'`).join()}) and ${where}`,
          )
          .get() as { sum: number }
      ).sum;
    const perMonth = (where: string) => Math.round(sum(where) / covered.length);
    const expected = [
      perMonth(`category_id = '${food}'`),
      perMonth(`category_id = '${home}'`),
      perMonth('category_id is not null'),
    ];
    const [section] = report.currencies;
    if (!span || !section) throw new Error('No average');
    expect(span.count).toBe(covered.length);
    expect(
      [...section.groups, section].map(({ periods }) => {
        return averageOfRow(periods, report.periods, span).amount;
      }),
    ).toEqual(expected);
    expect(rows.map((row) => cents(row['Average per full month']))).toEqual(expected);
    const spending = net.rows.find((row) => row.Group === 'Spending');
    expect(cents(spending?.['Average per full month'])).toBe(expected[2]);
    return { count: span.count, periods: report.periods };
  }

  it('are over the months from their first day, wherever that is', async () => {
    // Inside a month of the dates, on the first of one, and before all of them.
    expect((await averages(`${month(4)}-02`, range)).count).toBe(3);
    expect((await averages(`${month(4)}-01`, range)).count).toBe(4);
    expect((await averages(`${month(9)}-15`, range)).count).toBe(6);
  });

  it('are over every month of them for all dates, also before the first line', async () => {
    const { count, periods } = await averages(`${month(9)}-15`, 'all');
    expect(count).toBe(8);
    expect([periods[0], periods.at(-1), periods.length]).toEqual([month(9), month(0), 10]);
    expect((await averages(`${month(9)}-01`, 'all')).count).toBe(9);
  });

  it('are over the months of the records when the dates have more than 240', async () => {
    const { count, periods } = await averages(`${month(9)}-15`, `1990-01-01..${today()}`);
    expect(count).toBe(8);
    expect([periods[0], periods.at(-1), periods.length]).toEqual([month(9), month(0), 10]);
  });

  it('go back to the first day of an account that is left out, once its lines are shown', async () => {
    const { app, db } = testApp();
    const everyday = addAccount(db).id;
    const apart = addAccount(db, { name: 'Apart', excludeFromReports: true }).id;
    addTransaction(db, { accountId: apart, date: `${month(5)}-10`, amount: -90_000 });
    addTransaction(db, { accountId: apart, date: `${month(2)}-10`, amount: -600 });
    addTransaction(db, { accountId: everyday, date: `${month(3)}-01`, amount: -300 });
    async function read(params: string) {
      const report = await get<Report>(app, `?${params}`);
      const { rows } = await readCsv(app, `${params}&layout=nested`);
      const total = rows.find((row) => row.Row === 'Total');
      const span = fullPeriods(report, today(), report.since ?? null);
      return [
        ...[report.since, report.periods, span],
        ...[total?.Total, total?.['Average per full month']],
      ];
    }
    // The three months since the other account began: 3.00 / 3.
    expect(await read('date=all')).toEqual([
      ...[`${month(3)}-01`, [3, 2, 1, 0].map(month)],
      ...[{ key: `${month(3)}..${month(1)}`, count: 3 }, '3.00', '1.00'],
    ]);
    // The first month did not have all its days, so 9.00 over the four after it.
    const shown = [
      ...[`${month(5)}-10`, [5, 4, 3, 2, 1, 0].map(month)],
      ...[{ key: `${month(4)}..${month(1)}`, count: 4 }, '909.00', '2.25'],
    ];
    expect(await read('date=all&excluded=show')).toEqual(shown);
    // Dates that are compared with others keep the same months.
    const dates = `${month(5)}-01..${today()}`;
    const compared = await get<Report>(app, `?date=${dates}&excluded=show&compare=prior`);
    expect([compared.since, compared.periods]).toEqual(shown.slice(0, 2));
    expect(fullPeriods(compared, today(), compared.since ?? null)).toEqual(shown[2]);
  });

  it('are there when every account is left out, and their lines are shown', async () => {
    const { app, db } = testApp();
    const apart = addAccount(db, { name: 'Apart', excludeFromReports: true }).id;
    for (const back of [3, 1]) {
      addTransaction(db, { accountId: apart, date: `${month(back)}-01`, amount: -600 });
    }
    const report = await get<Report>(app, '?date=all&excluded=show');
    expect(report.since).toBe(`${month(3)}-01`);
    const { rows } = await readCsv(app, 'date=all&excluded=show&layout=nested');
    const total = rows.find((row) => row.Row === 'Total');
    expect([total?.Total, total?.['Average per full month']]).toEqual(['12.00', '4.00']);
    // Without them there is nothing to begin with.
    const hidden = await get<Report>(app, '?date=all');
    expect([hidden.since, hidden.periods]).toEqual([null, []]);
  });

  it('are none before there is a full month', async () => {
    const { app, db } = testApp();
    addTransaction(db, { accountId: addAccount(db).id, date: `${month(1)}-02`, amount: -100 });
    const { rows } = await readCsv(app, `date=${range}&layout=nested`);
    expect(rows.map((row) => [row.Total, row['Average per full month']])).toEqual([
      ['1.00', ''],
      ['1.00', ''],
    ]);
    const empty = await get<Report>(testApp().app, '?date=all');
    expect([empty.since, empty.periods]).toEqual([null, []]);
  });
});

describe('a small export', () => {
  const { app, db } = testApp();
  let food = '';
  let snacks = '';
  let tripSnacks = '';
  beforeAll(() => {
    const everyday = addAccount(db).id;
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
    food = addCategory(db, 'Food, "fresh"').id;
    snacks = addCategory(db, '=Snacks', { parentId: food }).id;
    tripSnacks = addCategory(db, '=Snacks', { parentId: addCategory(db, 'Trips').id }).id;
    const tags = [addTag(db, 'Trip').id, addTag(db, 'Gift').id];
    const add = (values: Partial<Parameters<typeof addTransaction>[1]>) =>
      addTransaction(db, { accountId: everyday, amount: -1000, ...values });
    add({ date: '2025-01-10', categoryId: snacks, amount: -123456 });
    add({ date: '2025-03-10', categoryId: food, amount: -50, tagIds: tags });
    add({ date: '2025-03-11', categoryId: food, amount: 150 });
    add({ date: '2025-02-01', categoryId: food, amount: -300, accountId: dollars });
    add({ date: '2025-02-02', categoryId: food, amount: -9, excludeFromReports: true });
    add({ date: '2024-06-01', categoryId: tripSnacks, amount: -10 });
    add({ date: '2025-02-03', categoryId: food, amount: 4, excludeFromReports: true });
  });
  const dates = 'date=2025-01-01..2025-03-31';
  const textOf = async (query: string) =>
    (await (await app.request(`/api/reports/export?${dates}&${query}`)).text())
      .replace('\uFEFF', '')
      .split('\r\n');

  it('has a row per group and period when it is flat', async () => {
    const fresh = `"Food, ""fresh""",,${food}`;
    expect(await textOf('layout=flat')).toEqual([
      'Currency,Row,Group,Parent,Group id,Period,Amount,Lines',
      `CAD,Group,${fresh},2025-01,1234.56,1`,
      `CAD,Group,${fresh},2025-02,0.00,0`,
      `CAD,Group,${fresh},2025-03,-1.00,2`,
      'CAD,Total,Total,,,2025-01,1234.56,1',
      'CAD,Total,Total,,,2025-02,0.00,0',
      'CAD,Total,Total,,,2025-03,-1.00,2',
      `USD,Group,${fresh},2025-01,0.00,0`,
      `USD,Group,${fresh},2025-02,3.00,1`,
      `USD,Group,${fresh},2025-03,0.00,0`,
      'USD,Total,Total,,,2025-01,0.00,0',
      'USD,Total,Total,,,2025-02,3.00,1',
      'USD,Total,Total,,,2025-03,0.00,0',
      '',
    ]);
  });

  it('has sub-categories under their group when it is nested, and refunds as a row', async () => {
    const [head, ...rows] = await textOf('layout=nested&refunds=separate');
    expect(head).toBe(
      'Currency,Row,Level,Group,Parent,Group id,Total,Refunds,Lines,Average per full month,2025-01,2025-02,2025-03',
    );
    const inFresh = '"Food, ""fresh"""';
    expect(rows.slice(0, 5)).toEqual([
      `CAD,Group,1,${inFresh},,${food},1235.06,1.50,2,411.69,1234.56,,0.50`,
      `CAD,Group,2,'=Snacks,${inFresh},${snacks},1234.56,0.00,1,411.52,1234.56,,`,
      `CAD,Group,2,"Food, ""fresh"", no sub-category",${inFresh},own_${food},0.50,1.50,1,0.17,,,0.50`,
      'CAD,Refunds,1,Refunds,,,1.50,,,0.50,0.00,0.00,1.50',
      'CAD,Total,1,Total,,,1235.06,1.50,2,411.69,1234.56,0.00,0.50',
    ]);
    // A column there, so that a pivot table does not add them to the groups.
    const flat = await textOf('layout=flat&refunds=separate');
    expect(flat.filter((row) => row.startsWith('CAD,Refunds'))).toEqual([]);
    expect(flat).toContain('CAD,Total,Total,,,2025-03,0.50,1.50,1');
  });

  it('tells sub-categories with one name apart by the category above', async () => {
    for (const layout of ['flat', 'nested']) {
      const { rows } = await readCsv(
        app,
        `date=2024-01-01..2025-03-31&level=2&bucket=year&layout=${layout}`,
      );
      const found = rows.filter(({ Currency, Row }) => Currency === 'CAD' && Row === 'Group');
      const once = found.filter(({ Period = '2025' }) => Period === '2025');
      expect(once.map((row) => [row.Group, row.Parent, row['Group id']])).toEqual([
        ["'=Snacks", 'Food, "fresh"', snacks],
        ["'=Snacks", 'Trips', tripSnacks],
        ['Food, "fresh", no sub-category', 'Food, "fresh"', `own_${food}`],
      ]);
    }
  });

  it('says that the total has each line once by tag, and counts what is normally left out', async () => {
    const byTag = await textOf('layout=nested&by=tag');
    const total = 'CAD,Total,1,"Total, each line once",,,1233.56,3,411.19,1234.56,0.00,-1.00';
    expect(byTag).toContain(total);
    expect(
      byTag
        .filter((row) => row.startsWith('CAD,Group'))
        .map((row) => row.replace(/[\da-f-]{36}/, 'id').slice(0, 29)),
    ).toEqual([
      'CAD,Group,1,Untagged,,none,12',
      'CAD,Group,1,Gift,,id,0.50,1,0',
      'CAD,Group,1,Trip,,id,0.50,1,0',
    ]);
    const all = await textOf('layout=flat&excluded=show&refunds=separate');
    expect(all[0]).toMatch(/Lines,Lines normally left out,Refunds normally left out$/);
    expect(all).toContain('CAD,Total,Total,,,2025-02,0.09,0.04,1,1,1');
  });

  it('has the sides of net income', async () => {
    const rows = await textOf('layout=nested&type=net&refunds=separate');
    expect(rows.slice(1, 5)).toEqual([
      'CAD,Group,1,Income,,,0.00,,0.00,0.00,0.00,0.00',
      'CAD,Group,1,Spending,,,1235.06,,411.69,1234.56,0.00,0.50',
      'CAD,Refunds,1,Refunds,,,1.50,,0.50,0.00,0.00,1.50',
      'CAD,Total,1,Net income,,,-1233.56,3,-411.19,-1234.56,0.00,1.00',
    ]);
  });

  it('is a file with a name, and nothing else is one', async () => {
    const { headers } = await app.request(`/api/reports/export?${dates}&layout=flat`);
    expect(headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(headers.get('content-disposition')).toBe(
      'attachment; filename="spending-by-category-2025-01-01-to-2025-03-31.csv"',
    );
    for (const query of [
      '',
      '?layout=wide',
      '?layout=flat&date=someday',
      '?layout=flat&excluded=no',
    ]) {
      expect((await app.request(`/api/reports/export${query}`)).status, query).toBe(400);
    }
  });
});

describe('saved reports', () => {
  let db: Db;
  let call: ReturnType<typeof requester>;
  beforeEach(() => {
    const sample = testApp();
    db = sample.db;
    call = requester(sample.app, '/api/reports/saved');
  });
  const list = async () => (await call('GET', '')).body as SavedReport[];
  const configWith = (filter: Filter = {}): SavedReportConfig => ({
    type: 'spending',
    by: 'category',
    level: 1,
    bucket: 'month',
    refunds: 'net',
    view: 'matrix',
    filter: { ...filter, dates: { kind: 'recent', count: 12, unit: 'month' } },
  });
  const save = async (name: string, rest: object = {}): Promise<string> => {
    const { status, body } = await call('POST', '', { name, config: configWith(), ...rest });
    expect(status).toBe(201);
    return body.id;
  };

  it('keeps the settings, with the dates as a rule', async () => {
    const config = { ...configWith({ text: 'tea' }), excluded: 'show', chart: 'time' };
    const id = await save(' Groceries by month ', { config });
    expect(await list()).toEqual([
      { id, name: 'Groceries by month', pinned: false, updatedAt: expect.any(String), config },
    ]);
  });

  it('keeps what it is compared with, as a rule or as two dates', async () => {
    for (const compare of ['prior', 'last-year', '2025-01-01..2025-03-31'] as const) {
      await save(compare, { config: { ...configWith(), compare } });
      expect((await list()).find(({ name }) => name === compare)?.config).toEqual({
        ...configWith(),
        compare,
      });
    }
  });

  it('lists the pinned ones first, then by name', async () => {
    await save('Item 10');
    await save('Item 9');
    await save('Zinnia', { pinned: true });
    expect((await list()).map(({ name }) => name)).toEqual(['Zinnia', 'Item 9', 'Item 10']);
  });

  it('renames, pins, updates and deletes', async () => {
    const id = await save('Tea');
    expect((await call('PATCH', `/${id}`, { name: 'Coffee', pinned: true })).status).toBe(204);
    const config = { ...configWith(), by: 'payee' as const };
    expect((await call('PATCH', `/${id}`, { config })).status).toBe(204);
    expect(await list()).toMatchObject([{ name: 'Coffee', pinned: true, config }]);
    expect((await call('PATCH', `/${id}`, {})).status).toBe(204);
    expect((await call('DELETE', `/${id}`)).status).toBe(204);
    expect(await list()).toEqual([]);
    expect((await call('DELETE', `/${id}`)).status).toBe(404);
    expect((await call('PATCH', `/${id}`, { pinned: true })).status).toBe(404);
  });

  it('saves a name with one space between words, as a page shows it', async () => {
    const id = await save('Green  tea');
    expect((await list())[0]?.name).toBe('Green tea');
    await call('PATCH', `/${id}`, { name: 'Black   tea' });
    expect((await list())[0]?.name).toBe('Black tea');
  });

  it('refuses a name that another one has, but not its own', async () => {
    const id = await save('Épicerie');
    const other = await save('Tea');
    const refused = await call('POST', '', { name: 'epicerie', config: configWith() });
    expect(refused).toMatchObject({
      status: 409,
      body: { error: { code: 'name_taken', details: { id, name: 'Épicerie' } } },
    });
    expect((await call('PATCH', `/${other}`, { name: 'ÉPICERIE' })).status).toBe(409);
    expect((await call('PATCH', `/${id}`, { name: 'Epicerie' })).status).toBe(204);
  });

  it.each([
    { name: '', config: configWith() },
    { name: 'A' },
    { name: 'A', config: { ...configWith(), type: 'profit' } },
    { name: 'A', config: { ...configWith(), colour: 'red' } },
    { name: 'A', config: configWith({ categoryIds: ['food'] }) },
    { name: 'A', config: { ...configWith(), compare: 'none' } },
    { name: 'A', config: { ...configWith(), compare: '2025-03-31..2025-01-01' } },
    // The page would fill in dates of its own.
    { name: 'A', config: { ...configWith(), filter: { text: 'tea' } } },
    // Dropped without a word, it would be a report of more than was asked for.
    { name: 'A', config: configWith({ merchantIds: ['x'] } as Filter) },
    { name: 'A', config: configWith({ minAmount: 2, maxAmount: 1 }) },
  ])('refuses %j', async (json) => {
    expect((await call('POST', '', json)).status).toBe(400);
  });

  it('refuses to store more records than a report can be asked for, but reads what is there', async () => {
    const ids = Array.from({ length: mostRecords + 1 }, () => newId());
    const [most, tooMany] = [ids.slice(1), ids].map((payeeIds) => configWith({ payeeIds }));
    const id = await save('Most', { config: most });
    const refused = await call('POST', '', { name: 'Too many', config: tooMany });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('300 is the most');
    expect((await call('PATCH', `/${id}`, { config: tooMany })).status).toBe(400);
    // Deleting a category can put the ones under it in its place.
    db.insert(savedReports)
      .values({ name: 'Grown', config: tooMany as SavedReportConfig })
      .run();
    expect(await list()).toMatchObject([
      { name: 'Grown', config: tooMany },
      { name: 'Most', config: most },
    ]);
  });

  it('lists one with a filter this version does not know without its settings', async () => {
    const config = configWith({ merchantIds: ['x'] } as Filter);
    db.insert(savedReports).values({ name: 'Newer', config }).run();
    expect(await list()).toMatchObject([{ name: 'Newer', config: null }]);
  });

  it.each(['\'{"type":"profit"}\'', '\'{"type":\'', "''"])(
    'lists one that is stored as %s, without its settings',
    async (stored) => {
      db.insert(savedReports)
        .values({ name: 'Old', config: sql.raw(stored) })
        .run();
      const id = await save('Tea');
      const [old] = await list();
      expect(old).toMatchObject({ name: 'Old', config: null });
      expect((await call('PATCH', `/${old?.id}`, { name: 'Older' })).status).toBe(204);
      expect((await call('DELETE', `/${old?.id}`)).status).toBe(204);
      expect((await list()).map((report) => report.id)).toEqual([id]);
    },
  );

  it('follows a category, payee and tag that are merged, and survives their deletion', async () => {
    const [food, dining] = ['Food', 'Dining'].map((name) => addCategory(db, name).id);
    const [mill, fern] = ['Mill', 'Fern'].map((name) => addPayee(db, name).id);
    const [trip, gift] = ['Trip', 'Gift'].map((name) => addTag(db, name).id);
    if (!food || !dining || !mill || !fern || !trip || !gift) throw new Error('Not added');
    await save('Tea', {
      config: configWith({ categoryIds: [food], payeeIds: [mill, fern], tagIds: [trip] }),
    });
    const filter = async () => (await list())[0]?.config?.filter;
    reassignCategory(db, food, dining);
    reassignPayee(db, mill, null);
    reassignTag(db, trip, gift);
    const dates = configWith().filter.dates;
    expect(await filter()).toEqual({
      dates,
      categoryIds: [dining],
      payeeIds: [fern],
      tagIds: [gift],
    });
    // The last one stays behind and matches nothing. Without it the report would be of everything.
    reassignTag(db, gift, null);
    expect(await filter()).toMatchObject({ tagIds: [gift] });
  });
});
