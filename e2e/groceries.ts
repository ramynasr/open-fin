import { closeDatabase, openDatabase } from '../src/db/client';
import { createTransaction } from '../src/server/lib/transactions';
import { today } from '../src/shared/dates';

/** Buys groceries for more than $50 today, because what the seed has this month depends on the day. */
export function addGroceries(databasePath: string) {
  const db = openDatabase(databasePath);
  const idOf = (table: string, name: string) =>
    db.$client.prepare(`select id from ${table} where name = ?`).pluck().get(name) as string;
  const accountId = idOf('accounts', 'Everyday Chequing');
  const categoryId = idOf('categories', 'Groceries');
  const purchase = { accountId, categoryId, amount: -6_125, date: today() };
  // It reads before it writes. Unless it has the database from the start, SQLite refuses it when the
  // server writes in between, instead of waiting.
  db.transaction((tx) => createTransaction(tx, purchase, 'manual'), { behavior: 'immediate' });
  closeDatabase(db);
}
