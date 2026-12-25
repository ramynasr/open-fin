import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { readEnv } from '../../server/env.ts';

/**
 * Creates an empty database file. The schema and the demo data arrive with the data foundation.
 * An existing file is never overwritten, because it may hold someone's real records.
 */
export function seed(databasePath: string): 'created' | 'exists' {
  if (existsSync(databasePath)) return 'exists';
  mkdirSync(dirname(databasePath), { recursive: true });
  closeSync(openSync(databasePath, 'wx'));
  return 'created';
}

if (import.meta.main) {
  const { databasePath } = readEnv(process.env);
  console.log(
    seed(databasePath) === 'created'
      ? `Created an empty database at ${databasePath}. Demo data is not available yet.`
      : `${databasePath} already exists, so nothing was changed. Delete it to start again.`,
  );
}
