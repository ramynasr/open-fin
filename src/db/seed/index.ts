import { existsSync, renameSync, rmSync } from 'node:fs';
import { readEnv } from '../../server/env.ts';
import { today as currentDate } from '../../shared/dates.ts';
import { closeDatabase, type Db, openDatabase } from '../client.ts';
import { seedBase } from './base.ts';
import { seedGoals } from './goals.ts';
import { seedNotifications } from './notifications.ts';
import { seedPlan } from './plan.ts';
import { seedRecurring } from './recurring.ts';
import { seedRefunds } from './refunds.ts';
import { seedRules } from './rules.ts';
import { seedSaved } from './saved.ts';
import { seedSync } from './sync.ts';
import { seedTrackers } from './trackers.ts';

export interface SeedContext {
  db: Db;
  /** The last day of the demo data. */
  today: string;
  /** Repeatable numbers from 0 up to 1. Never use `Math.random()` in a seed module. */
  random: () => number;
}

export interface SeedModule {
  name: string;
  run: (context: SeedContext) => void;
}

/** Run in this order. A later module can look up what the earlier ones made. */
const seedModules: SeedModule[] = [
  { name: 'base', run: seedBase },
  { name: 'rules', run: seedRules },
  { name: 'recurring', run: seedRecurring },
  { name: 'sync', run: seedSync },
  { name: 'trackers', run: seedTrackers },
  { name: 'goals', run: seedGoals },
  { name: 'plan', run: seedPlan },
  { name: 'saved', run: seedSaved },
  { name: 'refunds', run: seedRefunds },
  // Last, because it looks at everything the others made.
  { name: 'notifications', run: seedNotifications },
];

/** Each module draws its own numbers, so that adding one leaves the data of the others as it is. */
export function randomFor(name: string): () => number {
  let state = 20;
  for (const char of name) state = Math.imul(state ^ char.charCodeAt(0), 16_777_619);
  // mulberry32
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

function removeDatabase(path: string) {
  for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });
}

/**
 * Builds a demo database. An existing file may hold someone's real records, so it is only replaced
 * when `force` is set, and only once the new one is complete. The result is closed and in one file.
 */
export function seed(
  path: string,
  {
    force = false,
    today = currentDate(),
    modules = seedModules,
  }: { force?: boolean; today?: string; modules?: SeedModule[] } = {},
): 'created' | 'exists' {
  if (!force && existsSync(path)) return 'exists';

  const draft = `${path}.new`;
  removeDatabase(draft);
  const db = openDatabase(draft);
  try {
    db.transaction(() => {
      for (const { name, run } of modules) run({ db, today, random: randomFor(name) });
    });
    closeDatabase(db);
  } catch (error) {
    closeDatabase(db);
    removeDatabase(draft);
    throw error;
  }
  removeDatabase(path);
  renameSync(draft, path);
  return 'created';
}

if (import.meta.main) {
  const { databasePath } = readEnv(process.env);
  const result = seed(databasePath, { force: process.argv.includes('--force') });
  console.log(
    result === 'created'
      ? `Created a demo database at ${databasePath}.`
      : `${databasePath} already exists, so nothing was changed. To replace it and lose everything in it, stop the server and run pnpm seed --force.`,
  );
}
