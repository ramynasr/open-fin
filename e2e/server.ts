import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { basename, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import SqliteDatabase from 'better-sqlite3';
// Every feature registers its daily work when the app is loaded.
import '../src/server/app';
import { dailyNames } from '../src/server/lib/hooks';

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

/** The app says it as Node does, and Vite in its own words. */
const isPortTaken = (error: unknown) =>
  /EADDRINUSE|port \d+ is already in use/i.test((error as Error).message);

/**
 * Starts something on a free port. Another worker or program can take the port after it was found free
 * and before it is used. Only then this tries again, on another one.
 */
export async function onFreePort<T>(start: (port: number) => Promise<T>): Promise<T> {
  for (let left = 4; ; left -= 1) {
    try {
      return await start(await freePort());
    } catch (error) {
      if (left === 0 || !isPortTaken(error)) throw error;
    }
  }
}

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
  return { child, output: lastOutput(child) };
}

/** How many characters of what a server says are kept, for the message when it fails. */
export const keptOutput = 64 * 1024;

/** Gives the last part of what a process has said so far. */
export function lastOutput(child: ChildProcess): () => string {
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding('utf8').on('data', (chunk: string) => {
      output = (output + chunk).slice(-keptOutput);
    });
  }
  return () => output;
}

/** Waits until a script says `text`. It fails when the script ends before, or takes too long. */
export async function started(
  { child, output }: ReturnType<typeof run>,
  text: string,
  limit = 20_000,
) {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const look = () => output().includes(text) && resolve();
  // Unlike 'exit', this comes after everything it said has been read, such as why it ended.
  const onClose = () => reject(new Error('It ended early'));
  const timer = setTimeout(
    () => reject(new Error(`It did not say “${text}” within ${limit / 1000} s`)),
    limit,
  );
  child.stdout.on('data', look);
  child.once('close', onClose);
  child.once('error', reject);
  try {
    await promise;
  } finally {
    clearTimeout(timer);
    child.stdout.off('data', look);
    child.off('close', onClose);
    child.off('error', reject);
  }
}

/** Ends a script and its children. One that does not end by itself in time is killed, and fails. */
export async function stop(child: ChildProcess, limit = 10_000) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  const { pid } = child;
  const exited = once(child, 'exit');
  let isKilled = false;
  const timer = setTimeout(() => {
    isKilled = true;
    process.kill(-pid, 'SIGKILL');
  }, limit);
  try {
    process.kill(-pid, 'SIGTERM');
    await exited;
  } finally {
    clearTimeout(timer);
  }
  if (isKilled) throw new Error(`Process ${pid} did not stop within ${limit / 1000} s`);
}

/**
 * Waits for the daily work, which the server starts right after it is listening and which would
 * otherwise write in the middle of what a test does.
 */
async function dailyWorkDone(databasePath: string) {
  const names = dailyNames();
  if (names.length === 0) throw new Error('No feature has any daily work');
  const db = new SqliteDatabase(databasePath, { readonly: true });
  const read = db.prepare("select value from settings where key = 'server.daily'").pluck();
  try {
    for (let waited = 0; waited < 30_000; waited += 20) {
      const { done } = JSON.parse((read.get() as string | undefined) ?? '{"done":[]}');
      if (names.every((name) => done.includes(name))) return;
      await sleep(20);
    }
  } finally {
    db.close();
  }
  throw new Error(`The daily work was not done within 30 s: ${names.join(', ')}`);
}

/** Starts the built app on this port, with a fresh copy of the seeded database. */
export async function startServer(port: number) {
  const databasePath = join(mkdtempSync(join(scratchFolder(), 'app-')), 'openfin.db');
  copyFileSync(templateDatabase(), databasePath);

  const server = run('start', { API_PORT: String(port), OPENFIN_DB: databasePath });
  const { child, output } = server;
  try {
    await started(server, 'is listening on');
    await dailyWorkDone(databasePath);
  } catch (error) {
    // Why it did not start says more than that it did not stop either. It is killed all the same.
    await stop(child).catch(() => {});
    throw new Error(`${(error as Error).message}\n${output()}`, { cause: error });
  }
  return { url: `http://127.0.0.1:${port}`, databasePath, stop: () => stop(child) };
}

/** The same on any free port. */
export const startApp = () => onFreePort(startServer);
