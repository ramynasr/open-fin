import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeDatabase, type Database, openDatabase } from '../../../db/client.ts';
import { settings } from '../../../db/schema/index.ts';
import { randomFor } from '../../../db/seed/index.ts';
import { today } from '../../../shared/dates.ts';
import { requester, testApp } from '../../lib/testing.ts';
import { syncDaily } from './run.ts';
import { configureSync } from './setup.ts';
import {
  budgetOf,
  changeState,
  findConnection,
  removeConnection,
  saveSecret,
  settleRequests,
} from './store.ts';
import { accountSet } from './testing.ts';

let folder: string;
let path: string;
const opened: Database[] = [];
const open = () => {
  const db = openDatabase(path);
  opened.push(db);
  return db;
};
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'openfin-store-'));
  path = join(folder, 'test.db');
});
afterEach(() => {
  for (const db of opened.splice(0)) if (db.$client.open) closeDatabase(db);
  configureSync({ http: null });
  rmSync(folder, { recursive: true });
});

/** Whether any file of the database has the text: the main one, the log or its index. */
const isStored = (text: string) =>
  readdirSync(folder).some((name) => readFileSync(join(folder, name)).includes(text));
const secretOf = (count: number) => `https://user${count}:SECRET-${count}-end@h.example/simplefin`;

/**
 * Connections that come, grow, get another secret and go, until one secret is replaced or deleted at
 * the last step. Gives the secrets that must be gone by then.
 */
async function liveThrough(db: Database, name: string, steps: number) {
  const random = randomFor(name);
  const pick = (max: number) => Math.floor(random() * max);
  const live: { id: string; secret: string; size: number }[] = [];
  const gone: string[] = [];
  let made = 0;
  for (let step = 0; step < steps; step += 1) {
    const kind = random();
    const secret = secretOf(made);
    if (live.length < 2 || (kind < 0.25 && live.length < 12)) {
      made += 1;
      const id = await saveSecret(db, { secret, host: 'h.example' }, { provider: 'simplefin' });
      live.push({ id, secret, size: 0 });
      continue;
    }
    const index = pick(live.length);
    const one = live[index] ?? expect.fail();
    if (kind < 0.85) {
      one.size += pick(400);
      const { size } = one;
      changeState(db, one.id, () => ({ moved: ['x'.repeat(size)] }));
      continue;
    }
    gone.push(one.secret);
    if (kind < 0.92) {
      live.splice(index, 1);
      removeConnection(db, one.id);
    } else {
      made += 1;
      one.secret = secret;
      await saveSecret(db, { secret, host: 'h.example' }, { connectionId: one.id });
    }
  }
  return gone;
}

/** Runs this in a process of its own, with `kill` to end it as a power cut would. */
function runKilled(script: string) {
  const load = `
    const { openDatabase } = await import(${JSON.stringify(join(process.cwd(), 'src/db/client.ts'))});
    const { clearLeftovers, removeConnection } = await import(${JSON.stringify(join(import.meta.dirname, 'store.ts'))});
    const kill = () => process.kill(process.pid, 'SIGKILL');
    const db = openDatabase(${JSON.stringify(path)});`;
  const { signal, stderr } = spawnSync(
    process.execPath,
    ['--input-type=module', '--eval', load + script],
    { encoding: 'utf8' },
  );
  expect(signal, stderr).toBe('SIGKILL');
}

/** Starts the real server, and gives what `look` finds at the moment it begins to answer. */
async function startServer<T>(look: () => T): Promise<T> {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  const server = spawn(process.execPath, [join(process.cwd(), 'src/server/index.ts')], {
    env: { ...process.env, NODE_ENV: 'test', OPENFIN_DB: path, API_PORT: String(port) },
  });
  const ended = once(server, 'exit');
  let output = '';
  try {
    return await new Promise((resolve, reject) => {
      server.stderr.on('data', (text) => {
        output += text;
      });
      server.stdout.on('data', (text) => {
        if (String(text).includes('is listening on')) resolve(look());
      });
      server.once('exit', () => reject(new Error(`The server ended early: ${output}`)));
    });
  } finally {
    server.kill('SIGKILL');
    await ended;
  }
}

// In each of these a page was split, which left a second copy of the secret that goes last.
const histories: [string, number][] = [
  ['s168', 42],
  ['s225', 43],
  ['s336', 49],
];

describe('an old secret', () => {
  it.each(histories)('leaves no copy in a page that was split (%s)', async (name, steps) => {
    const db = open();
    const gone = await liveThrough(db, name, steps);
    expect(gone.length).toBeGreaterThan(0);
    expect(gone.filter(isStored), 'while it is open').toEqual([]);
    closeDatabase(db);
    expect(gone.filter(isStored), 'once it is closed').toEqual([]);
  });

  // Where the app is killed after it deleted a connection, and where each start after it is.
  const before = 'db.run = kill;';
  const vacuumed = 'const { run } = db; db.run = (query) => { run.call(db, query); kill(); };';
  const emptied = 'const { get } = db; db.get = (query) => { get.call(db, query); kill(); };';
  it.each([
    ['nothing else', [], null],
    ['starts killed before and after each step', [before, vacuumed, emptied], null],
    ['the file open in another process', [], 'open'],
    ['another process that reads for a while', [vacuumed], 'reading'],
  ])(
    'is gone before the next start answers, after a kill and with %s',
    async (_, starts, use) => {
      const db = open();
      const secret = { secret: secretOf(1), host: 'h.example' };
      const id = await saveSecret(db, secret, { provider: 'simplefin' });
      closeDatabase(db);
      runKilled(`${before} removeConnection(db, ${JSON.stringify(id)});`);
      expect(isStored(secretOf(1)), 'until the next start').toBe(true);
      for (const start of starts) runKilled(`${start} clearLeftovers(db);`);

      if (use) {
        const other = open().$client;
        if (use === 'reading') {
          other.exec('begin; select * from accounts');
          setTimeout(() => other.exec('commit'), 2_000);
        }
      }
      expect(await startServer(() => isStored(secretOf(1)))).toBe(false);
      const mark = eq(settings.key, 'sync.leftovers');
      expect(open().select().from(settings).where(mark).all(), 'nothing is left to do').toEqual([]);
    },
    60_000,
  );

  it('does not make the change fail while the file cannot be cleared', async () => {
    const [db, other] = [open(), open()];
    const id = await saveSecret(
      db,
      { secret: secretOf(1), host: 'h.example' },
      { provider: 'simplefin' },
    );
    db.$client.pragma('busy_timeout = 10');
    const warned: unknown[] = [];
    const { warn } = console;
    console.warn = (text) => void warned.push(text);
    try {
      other.$client.exec('begin; select * from sync_connections');
      const to = { connectionId: id };
      await saveSecret(db, { secret: secretOf(2), host: 'h.example' }, to);
    } finally {
      console.warn = warn;
      other.$client.exec('commit');
    }
    expect(warned).toEqual([expect.stringContaining('tries again when it starts')]);
    expect(isStored(secretOf(1))).toBe(true);
    await syncDaily({ db, date: today() });
    expect(isStored(secretOf(1))).toBe(false);
    expect(isStored(secretOf(2))).toBe(true);
  });
});

describe('two copies of the app on one database', () => {
  it('lose no token and answer every look-up while the other one writes', async () => {
    const db = open();
    const call = requester(testApp({ db }).app, '/api/sync');
    let used = 0;
    configureSync({
      http: async ({ method }) => {
        if (method === 'GET') return { status: 200, body: JSON.stringify(accountSet()) };
        used += 1;
        // Each time another host, so that there is something to read before the first change.
        return { status: 200, body: `https://user:pass-${used}@h${used}.example/simplefin` };
      },
    });
    const credential = Buffer.from('https://h.example/claim/1').toString('base64');
    const { body } = await call('POST', '/connections', { provider: 'simplefin', credential });

    const script = `
      const { default: Sqlite } = await import('better-sqlite3');
      const db = new Sqlite(${JSON.stringify(path)});
      db.pragma('busy_timeout = 5000');
      const write = db.prepare("insert into settings (key, value, created_at, updated_at) values ('other', '1', '', '') on conflict do update set value = value + 1");
      const pause = new Int32Array(new SharedArrayBuffer(4));
      console.log('ready');
      for (;;) { for (let i = 0; i < 20; i += 1) write.run(); Atomics.wait(pause, 0, 0, 1); }`;
    const other = spawn(process.execPath, ['--input-type=module', '--eval', script]);
    try {
      await new Promise((resolve) => other.stdout.once('data', resolve));
      const failed: unknown[] = [];
      for (let count = 0; count < 60; count += 1) {
        const relinked = await call('POST', `/connections/${body.id}/relink`, { credential });
        const { name, state } = findConnection(db, body.id);
        if (relinked.status !== 200 || name !== `h${used}.example`) failed.push(relinked);
        // Otherwise the look-ups end with the requests of a day.
        if (state) changeState(db, body.id, () => ({ requests: [] }));
        const found = await call('POST', `/connections/${body.id}/accounts`);
        if (found.status !== 200) failed.push(found);
      }
      expect(failed).toEqual([]);
    } finally {
      const ended = new Promise((resolve) => other.once('exit', resolve));
      other.kill('SIGKILL');
      await ended;
    }
  }, 60_000);

  it('forget no request that the other one counts while the clock is settled', async () => {
    const [db, other] = [open(), open()];
    const id = await saveSecret(
      db,
      { secret: secretOf(1), host: 'h.example' },
      { provider: 'simplefin' },
    );
    const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
    changeState(db, id, () => ({ requests: [inDays(3)] }));
    const { transaction } = db;
    // The other copy counts one after this one has looked and before it writes.
    db.transaction = ((...args: Parameters<typeof transaction>) => {
      db.transaction = transaction;
      changeState(other, id, ({ requests }) => ({ requests: [...requests, inDays(0)] }));
      return transaction.apply(db, args);
    }) as typeof transaction;
    settleRequests(db, id);
    const { limit, left } = budgetOf(findConnection(db, id));
    expect(limit - left).toBe(2);
  });
});
