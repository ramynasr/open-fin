import { type Database, type Db, openDatabase, openMemoryCopy } from '../../db/client.ts';
import * as schema from '../../db/schema/index.ts';
import { named } from '../../shared/names.ts';
import { type AppOptions, createApp } from '../app.ts';
import { registerListener } from './hooks.ts';
import { type ChangedBy, createTransaction, type NewTransaction } from './transactions.ts';

// Vitest isolates modules by file. Capture the empty database before the first caller changes it.
let template: Buffer | undefined;
export function createTestDb() {
  if (template) return openMemoryCopy(template);
  const db = openDatabase(':memory:');
  template = db.$client.serialize();
  return db;
}

/** The API on a test database. Send requests with `app.request('/api/...')`. */
export function testApp(options: Partial<AppOptions> & { db?: Database } = {}) {
  const db = options.db ?? createTestDb();
  return { db, app: createApp({ ...options, db }) };
}

type New<T extends { $inferInsert: object }> = Partial<T['$inferInsert']>;

export const addAccount = (db: Db, values: New<typeof schema.accounts> = {}) =>
  db
    .insert(schema.accounts)
    .values({ name: 'Chequing', type: 'chequing', ...values })
    .returning()
    .get();

export const addCategory = (db: Db, name: string, values: New<typeof schema.categories> = {}) =>
  db
    .insert(schema.categories)
    .values({ kind: 'expense', ...values, ...named(name) })
    .returning()
    .get();

export const addPayee = (db: Db, name: string) =>
  db.insert(schema.payees).values(named(name)).returning().get();

export const addTag = (db: Db, name: string) =>
  db.insert(schema.tags).values(named(name)).returning().get();

/** `createTransaction` with a date filled in, as an import unless `by` says otherwise. */
export const addTransaction = (
  db: Db,
  values: Omit<NewTransaction, 'date'> & { date?: string },
  by: ChangedBy = 'import',
) => createTransaction(db, { date: '2026-03-10', ...values }, by);

/** Sends JSON to one feature: `call('POST', '/merge', { … })` gives the status and the answer. */
export const requester =
  (app: ReturnType<typeof createApp>, base: string) =>
  async (method: string, path: string, json?: object) => {
    const response = await app.request(base + path, {
      method,
      headers: json && { 'content-type': 'application/json' },
      body: json && JSON.stringify(json),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };

/** The ids in each `transactions.changed` that a request causes. */
export async function heardDuring(request: () => Promise<unknown>): Promise<string[][]> {
  const heard: string[][] = [];
  const stopListening = registerListener(
    'transactions.changed',
    ({ transactionIds }) => void heard.push(transactionIds.toSorted()),
    { name: 'test', phase: 'notify' },
  );
  await request();
  stopListening();
  return heard;
}

/** How many statements the database gets while something runs. Each query is prepared once. */
export async function statementsDuring(db: Database, run: () => unknown): Promise<number> {
  const { $client } = db;
  const prepare = $client.prepare;
  let count = 0;
  $client.prepare = ((source: string) => {
    count += 1;
    return prepare.call($client, source);
  }) as typeof prepare;
  try {
    await run();
  } finally {
    $client.prepare = prepare;
  }
  return count;
}

/**
 * The lines that count, put together without the ledger helper, so that a mistake in either shows.
 * `size` is positive for money spent and for money that came in.
 */
const countedLines = `
  with recursive tree(id, top, kind) as (
    select id, id, kind from categories where parent_id is null
    union all
    select c.id, tree.top, tree.kind from categories c join tree on c.parent_id = tree.id
  ),
  whole as (
    select t.id, t.amount, t.category_id, t.date, t.payee_id, t.account_id, null as parent_id
    from transactions t
    where t.parent_id is null and t.deleted_at is null and t.exclude_from_reports = 0
      and t.id not in (
        select parent_id from transactions where parent_id is not null and deleted_at is null)
    union all
    select part.id, part.amount, part.category_id, t.date, t.payee_id, t.account_id, t.id
    from transactions part join transactions t on t.id = part.parent_id
    where part.deleted_at is null and t.deleted_at is null
      and part.exclude_from_reports = 0 and t.exclude_from_reports = 0
  ),
  signed as (
    select whole.*, a.currency, a.name as account, tree.top,
      case when tree.kind in ('income', 'expense') then tree.kind
        when whole.amount <= 0 then 'expense'
        else 'income' end as side
    from whole join accounts a on a.id = whole.account_id
      left join tree on tree.id = whole.category_id
    where a.exclude_from_reports = 0
  ),
  line as (
    select *, case side when 'expense' then -amount else amount end as size,
      side = 'expense' and amount > 0 as is_refund
    from signed
  )`;

/** Reads the table `line` of the lines that count in reports, with their `side`, `size`, `top` category and `currency`. */
export const queryCounted = (db: ReturnType<typeof createTestDb>, sql: string) =>
  db.$client.prepare(`${countedLines} ${sql}`).all() as Record<string, string | number | null>[];
