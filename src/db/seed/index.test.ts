import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { named } from '../../shared/names.ts';
import { closeDatabase, openDatabase } from '../client.ts';
import { tags } from '../schema/index.ts';
import { randomFor, type SeedModule, seed } from './index.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'openfin-seed-'));
});
afterEach(() => rmSync(dir, { recursive: true }));

const addOneTag: SeedModule[] = [
  { name: 'tags', run: ({ db }) => void db.insert(tags).values(named('A')).run() },
];

it('creates one complete file, with its folder', () => {
  const path = join(dir, 'nested', 'demo.db');
  expect(seed(path, { modules: addOneTag })).toBe('created');
  expect(readdirSync(join(dir, 'nested'))).toEqual(['demo.db']);
  const db = openDatabase(path);
  expect(db.select().from(tags).all()).toMatchObject([{ name: 'A' }]);
  closeDatabase(db);
});

it('leaves an existing database untouched', () => {
  const path = join(dir, 'mine.db');
  writeFileSync(path, 'my data');
  expect(seed(path, { modules: addOneTag })).toBe('exists');
  expect(readFileSync(path, 'utf8')).toBe('my data');
});

it('replaces an existing database when forced, along with its side files', () => {
  const path = join(dir, 'old.db');
  for (const suffix of ['', '-wal', '-shm']) writeFileSync(path + suffix, 'old data');
  expect(seed(path, { force: true, modules: addOneTag })).toBe('created');
  expect(readdirSync(dir)).toEqual(['old.db']);
  expect(readFileSync(path, 'latin1')).toContain('SQLite format 3');
});

it('keeps the old database when a module fails', () => {
  const path = join(dir, 'mine.db');
  writeFileSync(path, 'my data');
  const run = () => {
    throw new Error('broken module');
  };
  expect(() => seed(path, { force: true, modules: [{ name: 'bad', run }] })).toThrow('broken');
  expect(readFileSync(path, 'utf8')).toBe('my data');
  expect(existsSync(`${path}.new`)).toBe(false);
});

it('gives each module its own repeatable random numbers', () => {
  const draw = (name: string) => Array.from({ length: 5 }, randomFor(name));
  expect(draw('base')).toEqual(draw('base'));
  expect(draw('base')).not.toEqual(draw('goals'));
  for (const value of draw('base')) expect(value >= 0 && value < 1).toBe(true);
});
