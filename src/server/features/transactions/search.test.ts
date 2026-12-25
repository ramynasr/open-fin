import Papa from 'papaparse';
import { beforeAll, expect, it } from 'vitest';
import { seedBase } from '../../../db/seed/base.ts';
import { randomFor } from '../../../db/seed/index.ts';
import { today } from '../../../shared/dates.ts';
import { type Filter, filterToParams, longestText, mostRecords } from '../../../shared/filters.ts';
import { newId } from '../../../shared/ids.ts';
import { searchNames } from '../../../shared/search/names.ts';
import { parseSearch } from '../../../shared/search/parse.ts';
import {
  inAccount,
  type TransactionPage,
  type TransactionTotals,
} from '../../../shared/transactions.ts';
import { createTestDb, testApp } from '../../lib/testing.ts';
import { readReference } from '../reference/service.ts';

const db = createTestDb();
const { app } = testApp({ db });
beforeAll(() => seedBase({ db, today: today(), random: randomFor('base') }));

/** Every line with what a search asks about, put together without the ledger helper. */
const lines = `
  with recursive tree(id, path, kind) as (
    select id, '/' || name || '/', kind from categories where parent_id is null
    union all
    select c.id, tree.path || c.name || '/', tree.kind
    from categories c join tree on c.parent_id = tree.id
  ),
  line as (
    select t.id, coalesce(w.id, t.id) as shown, t.amount, abs(t.amount) as size, a.currency,
      a.name as account, coalesce(w.date, t.date) as date, coalesce(w.status, t.status) as status,
      coalesce(w.reviewed, t.reviewed) as reviewed, p.name as payee, t.notes,
      coalesce(tree.path, '') as path,
      coalesce(tree.kind, case when t.amount <= 0 then 'expense' else 'income' end) as kind,
      (select group_concat(g.name) from transaction_tags tt join tags g on g.id = tt.tag_id
        where tt.transaction_id = t.id) as tags
    from transactions t
    left join transactions w on w.id = t.parent_id
    join accounts a on a.id = t.account_id
    left join payees p on p.id = coalesce(w.payee_id, t.payee_id)
    left join tree on tree.id = t.category_id
    where t.deleted_at is null and w.deleted_at is null and not exists (
      select 1 from transactions part where part.parent_id = t.id and part.deleted_at is null)
  )`;

const [year, month] = today().split('-').map(Number) as [number, number];
const firstDay = (months: number) =>
  new Date(Date.UTC(year, month - 1 + months, 1)).toISOString().slice(0, 10);
const thisMonth = `date between '${firstDay(0)}' and '${today()}'`;
const lastQuarter = `date >= '${firstDay(-3)}' and date < '${firstDay(0)}'`;

it.each([
  ['category:groceries amount:>50', `path like '%/Groceries/%' and size > 5000`],
  [
    'category:groceries amount:>50 date:this-month',
    `path like '%/Groceries/%' and size > 5000 and ${thisMonth}`,
  ],
  [
    'category:"food and drink" -category:groceries',
    `path like '/Food and drink/%' and path not like '%/Groceries/%'`,
  ],
  [
    '-category:"food and drink",none date:last-3-months',
    `path <> '' and path not like '/Food and drink/%' and ${lastQuarter}`,
  ],
  ['amount:20..50 is:out', 'amount between -5000 and -2000'],
  ['amount:<=20 kind:income', `size <= 2000 and kind = 'income'`],
  ['-kind:transfer is:in', `kind <> 'transfer' and amount > 0`],
  ['not:reviewed', 'not reviewed'],
  ['is:pending', `status = 'pending'`],
  ['is:uncategorised', `path = ''`],
  ['-tag:none', 'tags is not null'],
  ['payee:none', 'payee is null'],
  [`date:${year - 1}`, `date like '${year - 1}-%'`],
  [`date:<${year}-02-01`, `date < '${year}-02-01'`],
])('finds and exports with %s what SQL finds', async (search, where) => {
  const names = searchNames(readReference(db, true));
  const { filter, problems } = parseSearch(search, { names, today: today() });
  expect(problems).toEqual([]);
  const get = async (path: string, params: Record<string, string>) => {
    const query = new URLSearchParams({ ...filterToParams(filter), ...params });
    const response = await app.request(`/api/transactions${path}?${query}`);
    expect(response.status).toBe(200);
    return response.json();
  };

  const wanted = db.$client
    .prepare(`${lines} select shown, sum(amount) as amount from line where ${where} group by shown`)
    .all() as { shown: string; amount: number }[];
  const found = new Map<string, number>();
  let cursor: string | null = null;
  do {
    const page: TransactionPage = await get('', { limit: '200', ...(cursor && { cursor }) });
    for (const { id, matchedAmount } of page.items) found.set(id, matchedAmount);
    cursor = page.nextCursor;
  } while (cursor);
  expect([...found].sort()).toEqual(wanted.map(({ shown, amount }) => [shown, amount]).sort());

  const sums = db.$client
    .prepare(
      `${lines} select currency, count(distinct shown) as count, sum(amount) as net
       from line where ${where} group by currency order by currency`,
    )
    .all();
  const { currencies }: TransactionTotals = await get('/totals', {});
  expect(currencies).toMatchObject(sums);
  expect(currencies).toHaveLength(sums.length);

  const file = await app.request(
    `/api/transactions/export?${new URLSearchParams(filterToParams(filter))}`,
  );
  const { data } = Papa.parse<Record<string, string>>((await file.text()).trimEnd(), {
    header: true,
  });
  const exported = data.map((row) => [row.ID, row['Split ID'] || row.ID, row.Amount, row.Currency]);
  const rows = db.$client
    .prepare(
      `${lines} select id, shown, printf('%.2f', amount / 100.0), currency from line where ${where}`,
    )
    .raw()
    .all();
  expect(exported.sort()).toEqual(rows.sort());
});

it('has something to find for most of these', () => {
  const count = (where: string) =>
    db.$client.prepare(`${lines} select count(*) from line where ${where}`).pluck().get();
  for (const where of [`path like '%/Groceries/%' and size > 5000`, `path = ''`, 'not reviewed']) {
    expect(count(where), where).toBeGreaterThan(0);
  }
});

it('never finds a line of another account on the page of one', async () => {
  const [own, other] = readReference(db, true).accounts.map(({ id }) => id) as [string, string];
  const get = async (filter: Filter) => {
    const query = new URLSearchParams({ ...filterToParams(filter), limit: '200' });
    const { items }: TransactionPage = await (
      await app.request(`/api/transactions?${query}`)
    ).json();
    return items;
  };
  const all = (await get({ accountIds: [own] })).map(({ id }) => id);
  expect(all.length).toBeGreaterThan(0);
  const filters: Filter[] = [
    {},
    { accountIds: [other] },
    { accountIds: [own], exclude: ['accounts'] },
    { accountIds: [other], exclude: ['accounts'], except: { accountIds: [own] } },
    { except: { accountIds: [own] } },
  ];
  for (const filter of filters) {
    const items = await get(inAccount(filter, own));
    expect(items.map(({ id }) => id)).toEqual(all);
    expect(new Set(items.map(({ accountId }) => accountId))).toEqual(new Set([own]));
  }
});

it.each([
  ['too many records', { tag: Array.from({ length: mostRecords + 1 }, newId).join('.') }],
  [
    'records in two lists',
    {
      tag: `${newId()}.not.${newId()}`,
      payee: Array.from({ length: mostRecords - 1 }, newId).join('.'),
    },
  ],
  ['a text that is too long', { q: 'a'.repeat(longestText + 1) }],
])('refuses %s with a reason', async (_, params) => {
  for (const path of ['/api/transactions', '/api/transactions/totals', '/api/reports']) {
    const response = await app.request(`${path}?${new URLSearchParams(params)}`);
    expect(response.status).toBe(400);
    expect(await response.text()).toMatch(/is the most/);
  }
});
