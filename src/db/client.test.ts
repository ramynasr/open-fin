import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { is } from 'drizzle-orm';
import { toSnakeCase } from 'drizzle-orm/casing';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accountTypes } from '../shared/lists.ts';
import { named } from '../shared/names.ts';
import { closeDatabase, openDatabase } from './client.ts';
import * as schema from './schema/index.ts';
import { accountBalanceAnchors, accounts, categories, payees, tags } from './schema/index.ts';

const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : 1);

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
  expect(pragma('secure_delete')).toBe(1);
  closeDatabase(db);
});

it('leaves everything in the main file once closed, so that copying it is enough', () => {
  const path = join(dir, 'a.db');
  closeDatabase(openDatabase(path));
  expect(existsSync(`${path}-wal`)).toBe(false);
});

describe('the file', () => {
  const modes = () =>
    readdirSync(dir).map((name) => [name, (statSync(join(dir, name)).mode & 0o777).toString(8)]);

  it('can be read by its owner only, with its side files, also when it was open to all', () => {
    const path = join(dir, 'a.db');
    const first = openDatabase(path);
    first.insert(accounts).values({ name: 'Wallet', type: 'cash' }).run();
    const all = [
      ['a.db', '600'],
      ['a.db-shm', '600'],
      ['a.db-wal', '600'],
    ];
    expect(modes().sort()).toEqual(all);
    for (const [name] of all) chmodSync(join(dir, name as string), 0o644);
    const second = openDatabase(path);
    expect(modes().sort()).toEqual(all);
    closeDatabase(second);
    closeDatabase(first);
    expect(modes()).toEqual([['a.db', '600']]);
  });

  it('keeps nothing of what was deleted or replaced after it was opened again', () => {
    const path = join(dir, 'a.db');
    const words = ['first-Kq83hd', 'second-Vm20xs'];
    const reopened = (work: (db: ReturnType<typeof openDatabase>) => void) => {
      const db = openDatabase(path);
      work(db);
      closeDatabase(db);
      return words.map((word) => readFileSync(path).includes(word));
    };
    const [first = '', second = ''] = words;
    const add = reopened((db) => {
      for (let index = 0; index < 50; index += 1) {
        const values = { name: `${first} ${index}`, type: 'cash' as const };
        db.insert(accounts).values(values).run();
      }
    });
    expect(add).toEqual([true, false]);
    expect(reopened((db) => db.update(accounts).set({ name: second }).run())).toEqual([
      false,
      true,
    ]);
    expect(reopened((db) => db.delete(accounts).run())).toEqual([false, false]);
  });

  it('has what a killed process left in the log, and not what that replaced, as soon as it is open', () => {
    const [path, killed] = [join(dir, 'a.db'), join(dir, 'killed.db')];
    const first = openDatabase(path);
    first.insert(accounts).values({ name: 'first-Kq83hd', type: 'cash' }).run();
    closeDatabase(first);
    const second = openDatabase(path);
    second.update(accounts).set({ name: 'second-Vm20xs' }).run();
    // The files as they are now, which is how a kill would leave them.
    for (const end of ['', '-wal']) copyFileSync(path + end, killed + end);
    closeDatabase(second);
    expect(readFileSync(killed).includes('first-Kq83hd')).toBe(true);
    const next = openDatabase(killed);
    expect(readFileSync(killed).includes('first-Kq83hd')).toBe(false);
    expect(readFileSync(killed).includes('second-Vm20xs')).toBe(true);
    expect(statSync(`${killed}-wal`).size).toBe(0);
    closeDatabase(next);
  });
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

it('has the tables, columns and indexes that the schema files describe', () => {
  const { $client: client } = openDatabase(':memory:');
  const tables = Object.values(schema).filter((value) => is(value, SQLiteTable));
  const described = tables.map(getTableConfig).map((table) => ({
    name: table.name,
    columns: table.columns
      .map((column) => ({
        name: toSnakeCase(column.name),
        type: column.getSQLType(),
        notNull: column.notNull,
        generated: column.generated !== undefined,
      }))
      .toSorted(byName),
    indexes: table.indexes.map((index) => index.config.name).toSorted(),
  }));

  const read = <T>(query: string, name: string) => client.prepare<[string], T>(query).all(name);
  const actual = client
    .prepare<[], { name: string }>(
      "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '\\_\\_%' escape '\\'",
    )
    .all()
    .map(({ name }) => ({
      name,
      columns: read<{ name: string; type: string; notnull: number; hidden: number }>(
        'select * from pragma_table_xinfo(?)',
        name,
      )
        .map((column) => ({
          name: column.name,
          type: column.type.toLowerCase(),
          notNull: column.notnull === 1,
          generated: column.hidden !== 0,
        }))
        .toSorted(byName),
      indexes: read<{ name: string }>(
        "select name from pragma_index_list(?) where origin = 'c' and name not like '%\\_unique' escape '\\'",
        name,
      )
        .map((index) => index.name)
        .toSorted(),
    }));
  expect(actual.toSorted(byName)).toEqual(described.toSorted(byName));
});

it('knows the kind of every account type', () => {
  const db = openDatabase(':memory:');
  for (const type of accountTypes) db.insert(accounts).values({ name: type, type }).run();
  const kinds = db.select({ type: accounts.type, kind: accounts.kind }).from(accounts).all();
  expect(Object.fromEntries(kinds.map(({ type, kind }) => [type, kind]))).toEqual({
    chequing: 'cash',
    savings: 'cash',
    cash: 'cash',
    credit_card: 'credit',
    line_of_credit: 'credit',
    mortgage: 'loan',
    loan: 'loan',
  });
});

it('treats names as the same whatever their case, accents included', () => {
  const db = openDatabase(':memory:');
  for (const table of [payees, tags]) {
    db.insert(table).values(named('Épicerie du Coin')).run();
    expect(() => db.insert(table).values(named('ÉPICERIE DU COIN')).run()).toThrow(/UNIQUE/);
  }
});

it('lets a category name be used again only under another parent', () => {
  const db = openDatabase(':memory:');
  const add = (name: string, parentId?: string) =>
    db
      .insert(categories)
      .values({ ...named(name), kind: 'expense', parentId })
      .returning()
      .get().id;
  const [home, car] = [add('Home'), add('Car')];
  add('Insurance', home);
  add('Insurance', car);
  expect(() => add('insurance', car)).toThrow(/UNIQUE/);
  expect(() => add('HOME'), 'at the top as well').toThrow(/UNIQUE/);
});

describe('a migration that rebuilds a table', () => {
  /** A copy of the real migrations with one more after them. */
  function migrationsWith(sql: string) {
    const folder = join(dir, 'drizzle');
    cpSync('drizzle', folder, { recursive: true });
    const journalPath = join(folder, 'meta/_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
    journal.entries.push({
      ...journal.entries.at(-1),
      idx: 99,
      when: Date.now(),
      tag: '0099_next',
    });
    writeFileSync(journalPath, JSON.stringify(journal));
    writeFileSync(join(folder, '0099_next.sql'), sql);
    return folder;
  }
  const statements = (...sql: string[]) => sql.join('\n--> statement-breakpoint\n');

  let path: string;
  beforeEach(() => {
    path = join(dir, 'openfin.db');
    const db = openDatabase(path);
    const { id } = db.insert(accounts).values({ name: 'A', type: 'cash' }).returning().get();
    const anchor = { accountId: id, date: '2026-01-01', balance: 5, source: 'opening' as const };
    db.insert(accountBalanceAnchors).values(anchor).run();
    closeDatabase(db);
  });

  it('keeps the rows that refer to it', () => {
    const folder = migrationsWith(
      statements(
        'create table new_accounts (id text primary key not null, name text not null);',
        'insert into new_accounts select id, name from accounts;',
        'drop table accounts;',
        'alter table new_accounts rename to accounts;',
      ),
    );
    const db = openDatabase(path, folder);
    expect(db.select().from(accountBalanceAnchors).all()).toMatchObject([{ balance: 5 }]);
    closeDatabase(db);
  });

  it('stops the app when it leaves rows that point at nothing', () => {
    const folder = migrationsWith('delete from accounts;');
    expect(() => openDatabase(path, folder)).toThrow(/account_balance_anchors/);
  });
});
