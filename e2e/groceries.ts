import { createTransaction } from '../src/server/lib/transactions';
import { today } from '../src/shared/dates';
import { changeDatabase } from './register';

/** Buys groceries for more than $50 today, because what the seed has this month depends on the day. */
export const addGroceries = (databasePath: string) =>
  changeDatabase(databasePath, (db) => {
    const idOf = (table: string, name: string) =>
      db.$client.prepare(`select id from ${table} where name = ?`).pluck().get(name) as string;
    const accountId = idOf('accounts', 'Everyday Chequing');
    const categoryId = idOf('categories', 'Groceries');
    createTransaction(db, { accountId, categoryId, amount: -6_125, date: today() }, 'manual');
  });
