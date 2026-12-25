/**
 * `pnpm reset-password`, for an owner who forgot it. Whoever can run this can read the database as
 * well, so it asks for nothing. The server notices by itself.
 */
import { existsSync, realpathSync, rmSync } from 'node:fs';
import { readEnv } from './env.ts';
import { accessFile } from './features/access/store.ts';

const { databasePath } = readEnv(process.env);
if (!existsSync(databasePath)) {
  console.error(`There is no database at ${databasePath}. Set OPENFIN_DB to the one you use.`);
  process.exit(1);
}
const database = realpathSync(databasePath);
const file = accessFile(database);
if (existsSync(file)) {
  rmSync(file);
  console.log(`The password for ${database} is gone, and Open Fin opens without one.`);
  console.log('Set a new one now, under Settings, Password.');
} else {
  console.log(`There is no password for ${database}.`);
}
