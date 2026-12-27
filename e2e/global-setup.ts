import { execSync } from 'node:child_process';
import { globSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchVariable, templateDatabase, viteCacheFolder } from './server';

/**
 * Builds the app and one seeded database, which every server then copies. Each run has its own
 * folder, handed to the workers through the environment and deleted at the end. A run that was
 * killed leaves its folder behind; it is deleted here, as only one run at a time uses a checkout.
 */
export default function globalSetup() {
  for (const stale of globSync(['data/e2e/run-*', 'node_modules/.vite-e2e/run-*'])) {
    rmSync(stale, { recursive: true, force: true });
  }
  mkdirSync('data/e2e', { recursive: true });
  const scratch = mkdtempSync(join(resolve('data/e2e'), 'run-'));
  process.env[scratchVariable] = scratch;
  // The e2e command already owns the Mac's check lock. Do not queue a nested build.
  execSync('pnpm exec vite build', { stdio: ['ignore', 'ignore', 'inherit'] });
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
