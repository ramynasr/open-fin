import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const scratchVariable = 'OPENFIN_E2E_SCRATCH';

/** This run's own folder, created by global-setup.ts. */
export function scratchFolder(): string {
  const folder = process.env[scratchVariable];
  if (!folder) throw new Error(`${scratchVariable} is not set: global-setup.ts has not run`);
  return folder;
}

/** Vite only serves files under src and node_modules, so its cache cannot be in the scratch folder. */
export const viteCacheFolder = () => resolve('node_modules/.vite-e2e', basename(scratchFolder()));

export const templateDatabase = () => join(scratchFolder(), 'template.db');

const exitWithParent = `--import=${pathToFileURL(resolve('e2e/exit-with-parent.ts'))}`;

export async function freePort(): Promise<number> {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, 'close');
  return port;
}

/** Runs a package script in its own process group, so that stopping it stops its children too. */
export function run(script: string, env: Record<string, string>) {
  const child = spawn('pnpm', [script], {
    env: {
      ...process.env,
      OPENFIN_HOST: '',
      OPENFIN_ALLOWED_HOSTS: '',
      // The tests run the production build, which would otherwise contact real providers.
      OPENFIN_DEMO_BANKS: '1',
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} ${exitWithParent}`,
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => {
      output += chunk;
    });
  }
  return { child, output: () => output };
}

export async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  const exited = once(child, 'exit');
  process.kill(-child.pid, 'SIGTERM');
  await exited;
}

/** Starts the built app on a free port, with a fresh copy of the seeded database. */
export async function startApp() {
  const databasePath = join(mkdtempSync(join(scratchFolder(), 'app-')), 'openfin.db');
  copyFileSync(templateDatabase(), databasePath);

  const port = await freePort();
  const { child, output } = run('start', { API_PORT: String(port), OPENFIN_DB: databasePath });
  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', () => output().includes('is listening on') && resolve());
    child.once('exit', () => reject(new Error(`pnpm start ended early:\n${output()}`)));
  });
  return { url: `http://127.0.0.1:${port}`, databasePath, stop: () => stop(child) };
}
