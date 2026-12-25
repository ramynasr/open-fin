import { execSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { scratch, templateDatabase } from './server';

/** Builds the app and one seeded database, which every worker then copies. */
export default function globalSetup() {
  rmSync(scratch, { recursive: true, force: true });
  execSync('pnpm build', { stdio: ['ignore', 'ignore', 'inherit'] });
  execSync('pnpm seed', {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, OPENFIN_DB: templateDatabase },
  });
}
