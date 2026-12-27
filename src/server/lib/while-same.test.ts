import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { closeDatabase, openDatabase } from '../../db/client.ts';
import { accounts, transactions } from '../../db/schema/index.ts';
import { addAccount, addTransaction, createTestDb } from './testing.ts';
import { whileSame } from './while-same.ts';

it('works out an answer once for each key, until a record changes', () => {
  const db = createTestDb();
  const { id: accountId } = addAccount(db);
  const { id } = addTransaction(db, { accountId, amount: -100 });
  const count = vi.fn(() => db.select().from(transactions).all().length);
  const ask = (key = 'count') => whileSame(db, key, count);
  expect([ask(), ask(), count.mock.calls.length]).toEqual([1, 1, 1]);
  expect([ask('other'), ask('other'), count.mock.calls.length]).toEqual([1, 1, 2]);

  addTransaction(db, { accountId, amount: -200 });
  expect([ask(), count.mock.calls.length]).toEqual([2, 3]);
  db.update(transactions).set({ notes: 'Lunch' }).where(eq(transactions.id, id)).run();
  expect([ask(), count.mock.calls.length]).toEqual([2, 4]);
  // Also what goes along with another record.
  db.delete(accounts).run();
  expect([ask(), count.mock.calls.length]).toEqual([0, 5]);
});

it('keeps an answer for one database and not for another', () => {
  const [one, other] = [createTestDb(), createTestDb()];
  expect(whileSame(one, 'name', () => 'one')).toBe('one');
  expect(whileSame(other, 'name', () => 'other')).toBe('other');
});

it('notices what another connection changes', () => {
  const folder = mkdtempSync(join(tmpdir(), 'open-fin-same-'));
  const path = join(folder, 'records.db');
  const [db, other] = [openDatabase(path), openDatabase(path)];
  try {
    const count = () => whileSame(db, 'count', () => db.select().from(accounts).all().length);
    expect(count()).toBe(0);
    addAccount(other);
    expect(count()).toBe(1);
  } finally {
    closeDatabase(db);
    closeDatabase(other);
    rmSync(folder, { recursive: true });
  }
});

it('forgets the oldest of many answers', () => {
  const db = createTestDb();
  const work = vi.fn(() => 'answer');
  for (let nth = 0; nth <= 50; nth += 1) whileSame(db, `key ${nth}`, work);
  whileSame(db, 'key 50', work);
  expect(work).toHaveBeenCalledTimes(51);
  whileSame(db, 'key 0', work);
  expect(work).toHaveBeenCalledTimes(52);
});
