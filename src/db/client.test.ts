import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { closeDatabase, openDatabase } from './client.ts';
import { accountBalanceAnchors, accounts } from './schema/index.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'openfin-db-'));
});
afterEach(() => rmSync(dir, { recursive: true }));

it('creates the file, its folder and every table, and keeps the data when opened again', () => {
  const path = join(dir, 'nested', 'openfin.db');
  const first = openDatabase(path);
  first.insert(accounts).values({ name: 'Wallet', type: 'cash' }).run();
  closeDatabase(first);

  const second = openDatabase(path);
  expect(second.select().from(accounts).all()).toMatchObject([
    { name: 'Wallet', kind: 'cash', currency: 'CAD', importKeys: [], closedAt: null },
  ]);
  closeDatabase(second);
});

it('sets the pragmas the app relies on', () => {
  const db = openDatabase(join(dir, 'a.db'));
  const pragma = (name: string) => db.$client.pragma(name, { simple: true });
  expect(pragma('journal_mode')).toBe('wal');
  expect(pragma('foreign_keys')).toBe(1);
  expect(pragma('busy_timeout')).toBe(5000);
  expect(pragma('synchronous')).toBe(1);
  closeDatabase(db);
});

it('leaves everything in the main file once closed, so that copying it is enough', () => {
  const path = join(dir, 'a.db');
  closeDatabase(openDatabase(path));
  expect(existsSync(`${path}-wal`)).toBe(false);
});

it('refuses rows that point at nothing', () => {
  const db = openDatabase(':memory:');
  const orphan = { accountId: 'gone', date: '2026-01-01', balance: 0, source: 'opening' as const };
  expect(() => db.insert(accountBalanceAnchors).values(orphan).run()).toThrow(/FOREIGN KEY/);
});

it('says which file it could not open', () => {
  const path = join(dir, 'notes.db');
  writeFileSync(path, 'this is not a database, only a text file with a misleading name');
  expect(() => openDatabase(path)).toThrow(path);
});
