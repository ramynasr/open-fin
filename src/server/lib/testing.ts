import { type Db, openDatabase } from '../../db/client.ts';
import * as schema from '../../db/schema/index.ts';
import { named } from '../../shared/names.ts';
import { type AppOptions, createApp } from '../app.ts';
import { registerListener } from './hooks.ts';
import { type ChangedBy, createTransaction, type NewTransaction } from './transactions.ts';

/** An empty database in memory with the real migrations applied. One per test file or test. */
export const createTestDb = () => openDatabase(':memory:');

/** The API on a test database. Send requests with `app.request('/api/...')`. */
export function testApp(options: Partial<AppOptions> = {}) {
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
