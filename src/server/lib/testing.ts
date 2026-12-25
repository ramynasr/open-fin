import { type Db, openDatabase } from '../../db/client.ts';
import * as schema from '../../db/schema/index.ts';
import { type AppOptions, createApp } from '../app.ts';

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
    .values({ kind: 'expense', ...values, name })
    .returning()
    .get();

export const addPayee = (db: Db, name: string) =>
  db.insert(schema.payees).values({ name }).returning().get();

export const addTag = (db: Db, name: string) =>
  db.insert(schema.tags).values({ name }).returning().get();

type NewTransaction = New<typeof schema.transactions> & { accountId: string; amount: number };
type NewPart = New<typeof schema.transactions> & { amount: number; tagIds?: string[] };

/** Adds a transaction with its tags and, when `parts` is given, its split rows. */
export function addTransaction(
  db: Db,
  { tagIds = [], parts = [], ...values }: NewTransaction & { tagIds?: string[]; parts?: NewPart[] },
) {
  const row = db
    .insert(schema.transactions)
    .values({ date: '2026-03-10', ...values })
    .returning()
    .get();
  for (const tagId of tagIds) {
    db.insert(schema.transactionTags).values({ transactionId: row.id, tagId }).run();
  }
  for (const part of parts) {
    const { accountId, date } = row;
    addTransaction(db, { accountId, date, ...part, parentId: row.id });
  }
  return row;
}
