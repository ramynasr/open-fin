import { beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { seedBase } from '../../../db/seed/base.ts';
import { randomFor } from '../../../db/seed/index.ts';
import { today } from '../../../shared/dates.ts';
import {
  type Filter,
  filterFromParams,
  filterToParams,
  toLedgerFilter,
} from '../../../shared/filters.ts';
import {
  type Drill,
  drillQuery,
  drillToParams,
  type Figure,
  type Report,
  type ReportGroup,
  type ReportLinesPage,
  registerFilter,
  reportGroupings,
  reportQuery,
} from '../../../shared/reports.ts';
import { ledgerLines } from '../../lib/ledger.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
  createTestDb,
  queryCounted,
  testApp,
} from '../../lib/testing.ts';
import { readReference } from '../reference/service.ts';

const db = createTestDb();
const { app } = testApp({ db });
const sample = testApp();

async function get<T>(on: typeof app, path: string): Promise<T> {
  const response = await on.request(`/api/reports${path}`);
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
}
const clean = (params: object): Record<string, string> => JSON.parse(JSON.stringify(params));
const report = (query: string) => get<Report>(app, `?${query}`);
const linesOf = (query: string) => get<ReportLinesPage>(app, `/lines?${query}`);

beforeAll(() => seedBase({ db, today: today(), random: randomFor('base') }));

type Row = ReturnType<typeof queryCounted>[number];
const query = (sql: string) => queryCounted(db, sql);

const lastYear = Number(today().slice(0, 4)) - 1;
const year = `date=${lastYear}-01-01..${lastYear}-12-31`;
const inYear = `date between '${lastYear}-01-01' and '${lastYear}-12-31'`;

const amounts = ({ currencies }: Report, pick: (figure: Figure) => number = (f) => f.amount) =>
  Object.fromEntries(
    currencies.flatMap(({ currency, groups }) =>
      groups.map((group) => [`${currency} ${group.name}`, pick(group)]),
    ),
  );
const byName = (rows: Row[]) =>
  Object.fromEntries(rows.map(({ currency, name, total }) => [`${currency} ${name}`, total]));

describe('the seeded records, against separate SQL', () => {
  const top = "coalesce((select name from categories where id = top), 'Uncategorised')";
  const payee = "coalesce((select name from payees where id = payee_id), 'No payee')";
  const spent = `side = 'expense' and ${inYear}`;

  it.each<[title: string, params: string, name: string, where: string]>([
    ['spending by category', `by=category&${year}`, top, spent],
    ['spending by payee', `by=payee&${year}`, payee, spent],
    ['spending by account', `by=account&${year}`, 'account', spent],
    ['income by category', `type=income&${year}`, top, `side = 'income' and ${inYear}`],
    ['income by payee', `type=income&by=payee&${year}`, payee, `side = 'income' and ${inYear}`],
    ['spending without its refunds', `refunds=separate&${year}`, top, `${spent} and not is_refund`],
    ['large amounts only', `amount=10000..&${year}`, top, `${spent} and abs(amount) >= 10000`],
    ['uncategorised only', `category=none&${year}`, top, `${spent} and category_id is null`],
    ['all but uncategorised', `category=not.none&${year}`, top, `${spent} and top is not null`],
    ['all of time', 'date=all', top, `side = 'expense' and date <= '${today()}'`],
  ])('%s', async (_, params, name, where) => {
    const expected = byName(
      query(`select currency, ${name} as name, sum(size) as total
        from line where ${where} group by 1, 2`),
    );
    expect(Object.keys(expected).length).toBeGreaterThan(0);
    expect(amounts(await report(params))).toEqual(expected);
  });

  it('refunds, as a figure of their own', async () => {
    const expected = byName(
      query(`select currency, ${top} as name, sum(amount) as total
        from line where is_refund and ${inYear} group by 1, 2`),
    );
    expect(Object.keys(expected).length).toBeGreaterThan(0);
    const found = amounts(await report(`refunds=separate&${year}`), ({ refunds }) => refunds);
    expect(Object.fromEntries(Object.entries(found).filter(([, sum]) => sum !== 0))).toEqual(
      expected,
    );
  });

  it('spending by tag, with each line once in the total', async () => {
    const tagged = `(select tag_id, transaction_id from transaction_tags)`;
    const rows = query(`select currency, name, sum(size) as total from (
        select distinct line.id, currency, size, coalesce(tags.name, 'Untagged') as name
        from line left join ${tagged} own on own.transaction_id in (line.id, line.parent_id)
          left join tags on tags.id = own.tag_id
        where ${spent}) group by 1, 2`);
    const found = await report(`by=tag&${year}`);
    expect(amounts(found)).toEqual(byName(rows));
    const totals = query(`select currency, sum(size) as total, count(*) as count
        from line where ${spent} group by 1 order by 1`);
    expect(
      found.currencies.map(({ currency, total }) => ({
        currency,
        total: total.amount,
        count: total.count,
      })),
    ).toEqual(totals);
  });

  it.each([
    ['month', 'substr(date, 1, 7)', 12],
    ['quarter', "substr(date, 1, 4) || '-Q' || ((substr(date, 6, 2) + 2) / 3)", 4],
    ['year', 'substr(date, 1, 4)', 1],
  ])('net income by %s', async (bucket, key, count) => {
    const { periods, currencies } = await report(`type=net&bucket=${bucket}&${year}`);
    expect(periods).toHaveLength(count);
    const found = currencies.flatMap(({ currency, periods: figures }) =>
      figures.flatMap(({ income, spending, amount, count }, index) =>
        count > 0 ? { currency, period: periods[index], income, spending, net: amount } : [],
      ),
    );
    expect(found).toEqual(
      query(`select currency, ${key} as period,
          sum(iif(side = 'income', size, 0)) as income,
          sum(iif(side = 'expense', size, 0)) as spending, sum(amount) as net
        from line where ${inYear} group by 1, 2 order by 1, 2`),
    );
  });

  it('each month of each category, and the lines behind it', async () => {
    const { periods, currencies } = await report(`by=category&${year}`);
    const rows = query(`select currency, ${top} as name, substr(date, 1, 7) as period,
        sum(size) as total from line where ${spent} group by 1, 2, 3`);
    const cells = currencies.flatMap(({ currency, groups }) =>
      groups.flatMap(({ key, name, periods: figures }) =>
        figures.flatMap((figure, index) =>
          figure ? { currency, key, name, period: periods[index], total: figure.amount } : [],
        ),
      ),
    );
    const sorted = (values: string[]) => values.toSorted();
    expect(sorted(cells.map((c) => `${c.currency} ${c.name} ${c.period} ${c.total}`))).toEqual(
      sorted(rows.map((r) => `${r.currency} ${r.name} ${r.period} ${r.total}`)),
    );

    const { currency, key, name, period, total } = cells[17] as (typeof cells)[number];
    const page = await linesOf(
      `${year}&limit=200&currency=${currency}&period=${period}&group=${key}`,
    );
    expect(page.total.amount).toBe(total);
    expect(page.items.map(({ id }) => id).sort()).toEqual(
      query(`select id from line where ${spent} and currency = '${currency}'
        and ${top} = '${name}' and substr(date, 1, 7) = '${period}' order by id`).map(
        ({ id }) => id,
      ),
    );
  });
});

/** The lines the register shows for a link, which gets there as text in a URL. */
const idsBehind = (db: Db, filter: Filter) => {
  const arrived = filterFromParams(filterToParams(filter));
  return ledgerLines(db, toLedgerFilter(arrived, 'all', today())).map(({ id }) => id);
};

it('links to a filter that finds the same lines, whatever the figure', async () => {
  const reference = readReference(db, true);
  const { categories, accounts, tags } = reference;
  const everyone = { categories, accounts, tags };
  const { id: groceries = '', parentId } =
    reference.categories.find(({ name }) => name === 'Groceries') ?? {};
  const food = parentId as string;
  const within = `date between '${lastYear}-03-10' and '${lastYear}-05-20'`;
  // Which tag has lines in these dates depends on the day the seed is made on.
  const [tag] = query(`select tag_id as id from line
    join transaction_tags on transaction_id in (line.id, line.parent_id)
    where side = 'expense' and ${within} group by 1 order by count(*) desc, 1 limit 1`);
  const filters: Filter[] = [
    {},
    { categoryIds: [groceries] },
    { categoryIds: [food, groceries] },
    { categoryIds: [groceries], exclude: ['categories'] },
    { untagged: true },
    { tagIds: [tag?.id as string] },
    { direction: 'out' },
  ];
  /** A period that the URL can still name after the range was changed. */
  const outside = `${lastYear}-08`;
  let exact = 0;
  for (const by of reportGroupings) {
    for (const part of filters) {
      const filter: Filter = {
        ...part,
        dates: { kind: 'fixed', from: `${lastYear}-03-10`, to: `${lastYear}-05-20` },
      };
      const params = `by=${by}&limit=200&${new URLSearchParams(filterToParams(filter))}`;
      const found = await report(params);
      const { currency, groups } = found.currencies[0] as Report['currencies'][number];
      const drills: Drill[] = [
        { currency, period: `${lastYear}-05` },
        { currency, period: outside },
        { currency, group: { keys: [groups[0]?.key ?? ''] } },
        { currency, group: { keys: [groups[0]?.key ?? ''], except: true } },
        { currency, part: 'refunds' },
        ...(by === 'category' ? [{ currency, group: { keys: [food] } }] : []),
        ...(by === 'category' ? [{ currency, group: { keys: [`own_${food}`] } }] : []),
        ...(by === 'payee' ? [{ currency, group: { keys: ['none'] } }] : []),
      ];
      for (const drill of drills) {
        const query = new URLSearchParams({ currency, ...clean(drillToParams(drill)) });
        const { items, total, range } = await linesOf(`${params}&${query}`);
        const { type, by, level, bucket, refunds } = found;
        const config = { type, by, level, bucket, refunds };
        const link = registerFilter({ filter, config, drill, range, ...everyone });
        if (drill.period === outside) {
          expect([link, total.count]).toEqual([null, 0]);
          continue;
        }
        if (!link) throw new Error(`There is no link for ${JSON.stringify(drill)}`);
        const ids = idsBehind(db, link.filter);
        const about = JSON.stringify([by, filter, drill, link]);
        expect(ids, about).toEqual(expect.arrayContaining(items.map(({ id }) => id)));
        // It is wider only where the filter and the figure have nothing in common, or for lines that
        // have a tag of the filter and another one: a filter has one list of tags.
        const isTwoTags = by === 'tag' && filter.tagIds !== undefined && drill.group?.except;
        expect(link.isExact || total.count === 0 || isTwoTags, about).toBe(true);
        if (link.isExact) {
          expect(ids.length, about).toBe(total.count);
          if (ids.length > 0) exact += 1;
        }
      }
    }
  }
  // Those with lines: two empty lists are always the same.
  expect(exact).toBeGreaterThanOrEqual(70);
}, 30_000);

it('pages through a quarter in small steps, without losing or repeating a line', async () => {
  const quarter = [`${lastYear}-10-01`, `${lastYear}-12-31`];
  const wanted = query(`select id from line where side = 'expense' and currency = 'CAD'
    and date between '${quarter.join("' and '")}' order by date desc, id desc`).map(({ id }) => id);
  const found: string[] = [];
  let cursor: string | null = null;
  do {
    const next = cursor ? `&cursor=${cursor}` : '';
    const page: ReportLinesPage = await linesOf(
      `date=${quarter.join('..')}&currency=CAD&limit=30${next}`,
    );
    found.push(...page.items.map(({ id }) => id));
    cursor = page.nextCursor;
  } while (cursor && found.length <= wanted.length);
  expect(wanted.length).toBeGreaterThan(300);
  expect(found).toEqual(wanted);
}, 30_000);

it.each([
  '2026-01-01..9999-12-31',
  '0001-01-01..9999-11-30',
  '0001-01-01..9999-12-31',
  '9999-12-01..9999-12-31',
  '0001-01-01..',
])('answers a report over %s with no more periods than it has lines for', async (date) => {
  for (const bucket of ['month', 'quarter', 'year']) {
    const { periods } = await report(`date=${date}&bucket=${bucket}`);
    expect(periods.length).toBeLessThanOrEqual(240);
  }
  await linesOf(`date=${date}&currency=CAD&period=9999-12`);
});

describe('a small set of records', () => {
  const ids: Record<string, string> = {};
  beforeAll(() => {
    const { db } = sample;
    const everyday = addAccount(db).id;
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
    const food = addCategory(db, 'Food', { colour: 'green' }).id;
    const snacks = addCategory(db, 'Snacks', { parentId: food }).id;
    const move = addCategory(db, 'Moves', { kind: 'transfer' }).id;
    const tag = addTag(db, 'Trip').id;
    const payee = addPayee(db, 'Tin Mitten').id;
    Object.assign(ids, { food, snacks, tag, payee });
    const add = (values: Partial<Parameters<typeof addTransaction>[1]>) =>
      addTransaction(db, { accountId: everyday, amount: -1000, ...values });
    for (const day of ['01', '02', '03', '04', '05']) {
      add({ date: `2026-03-${day}`, categoryId: snacks, payeeId: payee });
    }
    add({ date: '2026-03-31', categoryId: food, tagIds: [tag], amount: -70 });
    add({ date: '2026-04-01', categoryId: food, amount: -5 });
    add({ categoryId: move, amount: -4000 });
    add({ accountId: dollars, categoryId: food, amount: -300 });
  });
  const march = 'date=2026-03-01..2026-03-31';

  it('says which dates it covers, and what it was asked', async () => {
    const found = await get<Report>(sample.app, `?bucket=quarter&${march}`);
    expect(found).toMatchObject({
      type: 'spending',
      by: 'category',
      level: 1,
      bucket: 'quarter',
      refunds: 'net',
      range: { from: '2026-03-01', to: '2026-03-31' },
      periods: ['2026-Q1'],
    });
    const all = await get<Report>(sample.app, '?date=all');
    expect(all).toMatchObject({ range: { from: null, to: today() }, today: today() });
    const compared = await get<Report>(sample.app, `?compare=prior&${march}`);
    expect(compared.today).toBe(today());
  });

  it('gives groups with names, colours and sub-categories, per currency', async () => {
    const { currencies } = await get<Report>(sample.app, `?${march}`);
    const brief = ({ name, colour, amount, children }: ReportGroup): unknown => [
      name,
      colour,
      amount,
      children.map(brief),
    ];
    expect(currencies.map(({ currency, groups }) => [currency, groups.map(brief)])).toEqual([
      [
        'CAD',
        [
          [
            'Food',
            'green',
            5070,
            [
              ['Snacks', null, 5000, []],
              ['Food, no sub-category', 'green', 70, []],
            ],
          ],
        ],
      ],
      ['USD', [['Food', 'green', 300, []]]],
    ]);
  });

  it('pages through the lines, newest first, with the total on each page', async () => {
    const path = `/lines?${march}&currency=CAD&limit=4`;
    const first = await get<ReportLinesPage>(sample.app, path);
    expect(first.items.map(({ date }) => date)).toEqual([
      '2026-03-31',
      '2026-03-05',
      '2026-03-04',
      '2026-03-03',
    ]);
    const second = await get<ReportLinesPage>(sample.app, `${path}&cursor=${first.nextCursor}`);
    expect(second.items.map(({ date }) => date)).toEqual(['2026-03-02', '2026-03-01']);
    expect(second.nextCursor).toBeNull();
    for (const page of [first, second]) {
      expect(page).toMatchObject({ total: { amount: 5070, count: 6 }, kinds: ['expense'] });
    }
  });

  it('gives the kinds among all of the lines, whatever is on the page', async () => {
    const { app, db } = testApp();
    const accountId = addAccount(db).id;
    const pay = addCategory(db, 'Pay', { kind: 'income' }).id;
    const food = addCategory(db, 'Food').id;
    addTransaction(db, { accountId, categoryId: pay, amount: 5000, date: '2026-03-01' });
    addTransaction(db, { accountId, categoryId: food, amount: -70, date: '2026-03-02' });
    const path = `/lines?type=net&currency=CAD&limit=1&${march}`;
    const first = await get<ReportLinesPage>(app, path);
    const second = await get<ReportLinesPage>(app, `${path}&cursor=${first.nextCursor}`);
    expect([first, second].map(({ items }) => items[0]?.kind)).toEqual(['expense', 'income']);
    for (const { kinds } of [first, second]) expect(kinds).toEqual(['income', 'expense']);
  });

  it('names closed accounts and hidden categories', async () => {
    const { app, db } = testApp();
    const closed = addAccount(db, { name: 'Old savings', closedAt: '2026-04-01' }).id;
    const hidden = addCategory(db, 'Lessons', { hidden: true }).id;
    addTransaction(db, { accountId: closed, categoryId: hidden, amount: -900 });
    for (const [by, name] of [
      ['account', 'Old savings'],
      ['category', 'Lessons'],
    ]) {
      const { currencies } = await get<Report>(app, `?by=${by}&${march}`);
      expect(currencies[0]?.groups).toMatchObject([{ name, amount: 900 }]);
    }
  });

  it.each([
    ['by=category&group=own_FOOD', 1],
    ['by=category&group=not.own_FOOD', 5],
    ['by=payee&group=none', 1],
    ['by=payee&group=not.none', 5],
    ['by=payee&group=none&category=own_FOOD', 1],
    ['by=category&group=own_FOOD&payee=none', 1],
  ])('links to the lines behind %s', async (text, count) => {
    const { app, db } = sample;
    const query = `${march}&currency=CAD&${text.replaceAll('FOOD', ids.food as string)}`;
    const { items, total, range } = await get<ReportLinesPage>(app, `/lines?${query}`);
    expect(total.count).toBe(count);
    const params = Object.fromEntries(new URLSearchParams(query));
    const link = registerFilter({
      filter: filterFromParams(params),
      config: reportQuery.parse(params),
      drill: drillQuery.parse(params),
      range,
      ...readReference(db, true),
    });
    expect(link?.isExact).toBe(true);
    const behind = idsBehind(db, link?.filter as Filter);
    expect(behind.toSorted()).toEqual(items.map(({ id }) => id).toSorted());
  });

  it('applies the filter and the group together', async () => {
    const count = async (query: string) =>
      (await get<ReportLinesPage>(sample.app, `/lines?${march}&currency=CAD&${query}`)).total.count;
    expect(await count(`group=${ids.snacks}`)).toBe(5);
    expect(await count(`group=own_${ids.food}`)).toBe(1);
    expect(await count(`group=${ids.food}&tag=${ids.tag}`)).toBe(1);
    expect(await count(`by=payee&group=not.${ids.payee}`)).toBe(1);
    expect(await count(`group=${ids.food}&category=not.${ids.snacks}`)).toBe(1);
  });

  it.each([
    '?type=profit',
    '?date=someday',
    '?category=food',
    '?date=2026-02-30..2026-03-31',
    '?date=2026-03-31..2026-03-01',
    '?date=2026-01-01..10000-01-01',
    '/lines',
    '/lines?currency=EUR',
    '/lines?currency=CAD&cursor=x',
    '/lines?currency=CAD&limit=0',
    '/lines?currency=CAD&period=2026-13',
  ])('refuses %s', async (path) => {
    const response = await sample.app.request(`/api/reports${path}`);
    expect(response.status).toBe(400);
  });
});
