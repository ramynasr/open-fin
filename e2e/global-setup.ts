import { execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchVariable, templateDatabase, viteCacheFolder } from './server';

/**
 * Builds the app and one seeded database, which every server then copies. Each run has its own
 * folder, handed to the workers through the environment and deleted at the end.
 */
export default function globalSetup() {
  mkdirSync('data/e2e', { recursive: true });
  const scratch = mkdtempSync(join(resolve('data/e2e'), 'run-'));
  process.env[scratchVariable] = scratch;
  execSync('pnpm build', { stdio: ['ignore', 'ignore', 'inherit'] });
  execSync('pnpm seed', {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, OPENFIN_DB: templateDatabase() },
  });
  return () => {
    for (const folder of [scratch, viteCacheFolder()]) {
      rmSync(folder, { recursive: true, force: true });
    }
  };
}
