import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { closeDatabase, type Database, openDatabase } from '../../db/client.ts';
import { accounts } from '../../db/schema/index.ts';
import { LiveDatabase, markAsNew } from './live-db.ts';
import { addAccount } from './testing.ts';

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'openfin-test-'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** A closed database file with one account. */
function fileWith(name: string): string {
  const path = join(folder, `${name}.db`);
  const db = openDatabase(path);
  addAccount(db, { name });
  markAsNew(db);
  db.$client.pragma('journal_mode = DELETE');
  closeDatabase(db);
  return path;
}
const nameIn = (db: Database) => db.select().from(accounts).get()?.name;

it('waits for work under way, and lets what comes meanwhile wait for the new records', async () => {
  const live = new LiveDatabase(openDatabase(fileWith('old')));
  const [next, kept] = [fileWith('new'), join(folder, 'kept', 'old.db')];
  const slow = Promise.withResolvers<void>();
  const seen: (string | undefined)[] = [];
  const before = live.use(async (db) => {
    await slow.promise;
    seen.push(nameIn(db));
  });
  const swap = live.use(() => live.replaceWith(next, kept));
  const after = live.use((db) => void seen.push(nameIn(db)));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(seen).toEqual([]);
  slow.resolve();
  await Promise.all([before, swap, after]);
  expect(seen).toEqual(['old', 'new']);
  expect(existsSync(next)).toBe(false);
  const replaced = openDatabase(kept);
  expect(nameIn(replaced)).toBe('old');
  closeDatabase(replaced);
  live.close();
});

it('gives up when the work does not end, and stays as it was', async () => {
  const live = new LiveDatabase(openDatabase(fileWith('old')));
  const { version } = live;
  const slow = Promise.withResolvers<void>();
  const before = live.use(() => slow.promise);
  const swap = live.use(() =>
    live.replaceWith(fileWith('new'), join(folder, 'kept.db'), { wait: 20 }),
  );
  await expect(swap).rejects.toMatchObject({ status: 409, code: 'busy' });
  expect(await live.use(nameIn)).toBe('old');
  expect(live.version).toBe(version);
  expect(existsSync(join(folder, 'kept.db'))).toBe(false);
  slow.resolve();
  await before;
  live.close();
});

it('puts the old file back when the new one cannot be opened', async () => {
  const live = new LiveDatabase(openDatabase(fileWith('old')));
  const broken = join(folder, 'broken');
  writeFileSync(broken, 'no database at all, but long enough to be read as one'.repeat(20));
  const kept = join(folder, 'kept.db');
  await expect(live.use(() => live.replaceWith(broken, kept))).rejects.toThrow('Cannot open');
  expect(await live.use(nameIn)).toBe('old');
  // Nor when the file is missing, or something is in the way of the copy to keep.
  await expect(live.use(() => live.replaceWith(broken, kept))).rejects.toThrow('ENOENT');
  const other = fileWith('other');
  await expect(live.use(() => live.replaceWith(fileWith('new'), other))).rejects.toThrow('EEXIST');
  expect(await live.use(nameIn)).toBe('old');
  live.close();
  expect(readdirSync(folder).sort()).toEqual(['new.db', 'old.db', 'other.db']);
});

it('replaces the file behind a link, and not the link', async () => {
  const path = fileWith('old');
  const link = join(folder, 'link.db');
  symlinkSync(path, link);
  const live = new LiveDatabase(openDatabase(link));
  await live.use(() => live.replaceWith(fileWith('new'), join(folder, 'kept.db')));
  live.close();
  for (const opened of [path, link]) {
    const db = openDatabase(opened);
    expect(nameIn(db)).toBe('new');
    closeDatabase(db);
  }
});

it('refuses a second replacement while one is waiting', async () => {
  const live = new LiveDatabase(openDatabase(fileWith('old')));
  const slow = Promise.withResolvers<void>();
  const before = live.use(() => slow.promise);
  const first = live.use(() => live.replaceWith(fileWith('new'), join(folder, 'kept.db')));
  await expect(live.replaceWith('x', 'y')).rejects.toMatchObject({ code: 'busy' });
  slow.resolve();
  await Promise.all([before, first]);
  expect(await live.use(nameIn)).toBe('new');
  live.close();
});
