import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { seed } from './index.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'openfin-seed-'));
});
afterEach(() => rmSync(dir, { recursive: true }));

it('creates the database file and its folder', () => {
  const path = join(dir, 'nested', 'demo.db');
  expect(seed(path)).toBe('created');
  expect(existsSync(path)).toBe(true);
});

it('leaves an existing database untouched', () => {
  const path = join(dir, 'mine.db');
  writeFileSync(path, 'my data');
  expect(seed(path)).toBe('exists');
  expect(readFileSync(path, 'utf8')).toBe('my data');
});
