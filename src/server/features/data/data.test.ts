import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import SqliteDatabase from 'better-sqlite3';
import { ne } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import {
  settings,
  syncConnections,
  transactionExternalIds,
  transactions,
} from '../../../db/schema/index.ts';
import { type CheckedBackup, dataVersionHeader } from '../../../shared/data.ts';
import { newId } from '../../../shared/ids.ts';
import { addAccount, addTransaction, requester, testApp } from '../../lib/testing.ts';
import { startServer } from '../../lib/testing-server.ts';
import { importCalls, statement } from '../imports/testing.ts';
import { exportedTables } from './export.ts';
import { nameForReplaced, removeLeftovers } from './files.ts';
import { checkUpload } from './service.ts';
import { fileApp } from './testing.ts';

/** The database file inside a backup. */
const databaseIn = (backup: Buffer) => {
  const tar = gunzipSync(backup);
  const start = tar.indexOf('SQLite format 3\0');
  const size = Number.parseInt(tar.toString('latin1', start - 512 + 124, start - 512 + 135), 8);
  return tar.subarray(start, start + size);
};

/** A database file with changes made to it, as bytes. */
function changed(file: Buffer, change: (client: SqliteDatabase.Database) => void): Buffer {
  const folder = mkdtempSync(join(tmpdir(), 'openfin-test-'));
  try {
    const path = join(folder, 'changed.db');
    writeFileSync(path, file);
    const client = new SqliteDatabase(path);
    client.pragma('foreign_keys = OFF');
    change(client);
    client.close();
    return readFileSync(path);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const errorOf = async (response: Response) => {
  const { error } = await response.json();
  return [response.status, error.code] as const;
};

describe('a backup', () => {
  it('has what is only in the side file so far, and leaves no copy behind', async () => {
    const { db, path, backup, leftovers } = fileApp();
    addAccount(db, { name: 'Everyday' });
    expect(existsSync(`${path}-wal`)).toBe(true);
    const file = databaseIn(await backup());
    const copy = new SqliteDatabase(file);
    expect(copy.prepare('select name from accounts').pluck().all()).toEqual(['Everyday']);
    copy.close();
    await vi.waitFor(() => expect(leftovers()).toEqual([]));
  });

  it('is a file with the date in its name that no cache keeps', async () => {
    const { app } = testApp();
    const { headers } = await app.request('/api/data/backup', { method: 'HEAD' });
    expect(headers.get('content-disposition')).toMatch(
      /^attachment; filename="open-fin-backup-\d{4}-\d\d-\d\d\.tar\.gz"$/,
    );
    expect(headers.get('cache-control')).toBe('no-store');
  });

  it('is deleted from the server when the download is given up', async () => {
    const { app, leftovers } = fileApp();
    const { body } = await app.request('/api/data/backup');
    expect(leftovers()).toHaveLength(1);
    await body?.cancel();
    await vi.waitFor(() => expect(leftovers()).toEqual([]));
  });
});

describe('a file whose import waits', () => {
  const number = '9988-7766554';
  /** Long enough for its preview to fill many pages of the database. */
  const file = (of = number) =>
    ['Account Number,Date,Description,Amount']
      .concat(Array.from({ length: 400 }, (_, i) => `${of},2026-03-02,KETTLE ${i},-${i + 1}.00`))
      .join('\n')
      .concat('\n');

  it('is not in a backup or an export, also not in what is left of earlier ones', async () => {
    const { app, db, path, backup } = fileApp();
    const accountId = addAccount(db, { name: 'Everyday' }).id;
    const { upload, commit, setUp } = importCalls(() => ({ app, accountId }));
    await commit((await upload(file('5544-3322110'))).id);
    const { id, routes } = await upload(file(), null);
    // A preview that grows moves to other pages, and leaves a copy in the old ones.
    const [{ key, currency } = { key: '', currency: null }] = routes;
    await setUp(id, { routes: [{ key, currency, accountId }] });

    const copy = databaseIn(await backup());
    const text = await (await app.request('/api/data/export')).text();
    for (const secret of [number, '5544-3322110']) {
      expect(copy.includes(secret), secret).toBe(false);
      expect(text.includes(secret), secret).toBe(false);
    }
    const { tables } = JSON.parse(text);
    expect(tables.importBatches).toMatchObject([
      { status: 'committed' },
      { id, status: 'failed', preview: null },
    ]);
    // It still waits here.
    expect(
      readFileSync(path).includes(number) || readFileSync(`${path}-wal`).includes(number),
    ).toBe(true);
    expect(await (await app.request(`/api/imports/${id}`)).json()).toMatchObject({
      status: 'preview',
    });
  });

  it('has to be uploaded again after a restore, which takes the place of the old import', async () => {
    const { app, db, call, upload: send, backup } = fileApp();
    const accountId = addAccount(db, { name: 'Everyday' }).id;
    const imports = importCalls(() => ({ app, accountId }));
    const { id } = await imports.upload(file());
    const checked = await (await send(await backup())).json();
    expect((await call('POST', `/restore/${checked.id}`)).status).toBe(204);
    const list = async () => (await imports.call<{ items: object[] }>('GET', '')).items;
    expect(await list()).toMatchObject([{ id, status: 'failed', fileName: 'own.csv' }]);
    expect(await imports.call('GET', `/${id}`)).toMatchObject({ status: 'failed' });
    const again = await imports.upload(file());
    expect(again.counts?.added).toBe(400);
    expect(await list()).toMatchObject([{ id: again.id, status: 'preview' }]);
  });
});

it('lets nobody else on the machine read a copy of the records', async () => {
  const { app, path, call, upload, backup, leftovers } = fileApp();
  const modeOf = (file: string) => (statSync(file).mode & 0o777).toString(8);
  chmodSync(path, 0o640);
  const { body } = await app.request('/api/data/backup');
  const [job = ''] = leftovers();
  const folder = join(`${path}.work`, job);
  expect(modeOf(folder)).toBe('700');
  const modes = readdirSync(folder).map((name) => [name, modeOf(join(folder, name))]);
  expect(modes.sort()).toEqual([
    ['copy.db', '600'],
    ['lock', '600'],
  ]);
  await body?.cancel();

  const { id } = await (await upload(await backup())).json();
  expect((await call('POST', `/restore/${id}`)).status).toBe(204);
  const [kept = ''] = readdirSync(`${path}.replaced`);
  expect(modeOf(`${path}.replaced`)).toBe('700');
  expect(modeOf(join(`${path}.replaced`, kept))).toBe('600');
  expect(modeOf(path)).toBe('600');
});

it('does not list the records in use as replaced, after a server was cut off before the swap', async () => {
  const { app, path, call, upload, backup, names } = fileApp();
  const { id } = await (await upload(await backup())).json();
  await call('POST', `/restore/${id}`);
  const kept = readdirSync(`${path}.replaced`);
  linkSync(path, nameForReplaced(path));
  expect(readdirSync(`${path}.replaced`)).toHaveLength(2);
  removeLeftovers(path);
  expect(readdirSync(`${path}.replaced`)).toEqual(kept);
  expect(await names()).toEqual([]);
  expect((await app.request('/api/data/backup')).status).toBe(200);
});

describe('a start of the server', () => {
  /** Work in a folder of its own, by a process that is then ended as a power cut would. */
  function cutOff(path: string) {
    const script = `
      const { newWorkFolder } = await import(${JSON.stringify(join(import.meta.dirname, 'files.ts'))});
      const { writeFileSync } = await import('node:fs');
      writeFileSync(newWorkFolder(${JSON.stringify(path)}) + '/copy.db', 'records');
      process.kill(process.pid, 'SIGKILL');`;
    const { signal, stderr } = spawnSync(
      process.execPath,
      ['--input-type=module', '--eval', script],
      { encoding: 'utf8' },
    );
    expect(signal, stderr).toBe('SIGKILL');
  }

  it('deletes the work that was cut off, and none that another copy of the server has under way', async () => {
    const { app, db, path, call, upload, backup, names, leftovers } = fileApp();
    addAccount(db, { name: 'Before' });
    const { id } = await (await upload(await backup())).json();
    addAccount(db, { name: 'After' });
    // Too much to be sent before anyone reads it.
    const value = randomBytes(4_000_000).toString('base64');
    db.insert(settings).values({ key: 'other', value }).run();
    const download = await app.request('/api/data/backup');
    await vi.waitFor(() => expect(leftovers()).toHaveLength(2));
    const underWay = leftovers().sort();
    cutOff(path);
    // As an earlier version left it.
    mkdirSync(join(`${path}.work`, 'job-older'));
    writeFileSync(join(`${path}.work`, 'job-older', 'copy.db'), 'records');
    expect(leftovers()).toHaveLength(4);

    expect((await startServer(path, leftovers)).sort()).toEqual(underWay);
    const copy = new SqliteDatabase(databaseIn(Buffer.from(await download.arrayBuffer())));
    expect(copy.prepare('select count(*) from accounts').pluck().get()).toBe(2);
    copy.close();
    expect((await call('POST', `/restore/${id}`)).status).toBe(204);
    expect(await names()).toEqual(['Before']);
    await vi.waitFor(() => expect(leftovers()).toEqual([]));
  }, 30_000);

  it('leaves the name of the records in use alone while another copy may be replacing them', async () => {
    const { path, call, upload, backup } = fileApp();
    await upload(await backup());
    mkdirSync(`${path}.replaced`);
    linkSync(path, nameForReplaced(path));
    removeLeftovers(path);
    expect(readdirSync(`${path}.replaced`)).toHaveLength(1);
    await call('DELETE', '/restore');
    removeLeftovers(path);
    expect(readdirSync(`${path}.replaced`)).toEqual([]);
  });

  it('goes on without deleting anything when the replaced records cannot be read', async () => {
    const { path, leftovers } = fileApp();
    cutOff(path);
    writeFileSync(`${path}.replaced`, 'not a folder');
    expect(await startServer(path, leftovers)).toHaveLength(1);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    removeLeftovers(path);
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
    rmSync(`${path}.replaced`);
    removeLeftovers(path);
    expect(leftovers()).toEqual([]);
  }, 30_000);

  it('passes over work that cannot be looked at, and deletes the rest', async () => {
    const { path, call, upload, backup, leftovers } = fileApp();
    await upload(await backup());
    const [underWay = ''] = leftovers();
    // On both sides of the others by name. A folder cannot be locked.
    const unreadable = ['job-', 'job-zzzzzzz'];
    for (const name of unreadable) {
      mkdirSync(join(`${path}.work`, name, 'lock'), { recursive: true });
    }
    mkdirSync(`${path}.replaced`);
    linkSync(path, nameForReplaced(path));
    cutOff(path);
    const kept = [underWay, ...unreadable].sort();
    expect((await startServer(path, leftovers)).sort()).toEqual(kept);

    await call('DELETE', '/restore');
    cutOff(path);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    removeLeftovers(path);
    const told = spy.mock.calls.map(([text]) => text).sort();
    spy.mockRestore();
    expect(told).toEqual(unreadable.map((name) => expect.stringContaining(`/${name} `)));
    expect(leftovers().sort()).toEqual(unreadable);
    // One that cannot be looked at may be the work of another copy, which may need this name.
    expect(readdirSync(`${path}.replaced`)).toHaveLength(1);
  }, 30_000);
});

describe('restoring', () => {
  it('brings back the preferences and when to give notices', async () => {
    const { app, call, upload, backup } = fileApp();
    const notices = requester(app, '/api/notifications/settings');
    const read = async () => [
      (await call('GET', '/preferences')).body,
      (await notices('GET', '')).body,
    ];
    const [{ id: kind, isOn }] = (await notices('GET', '')).body.kinds;
    await call('PATCH', '/preferences', { currency: 'USD', hideAmounts: true });
    expect((await notices('PATCH', '', { isPaused: true })).status).toBeLessThan(300);
    expect((await notices('PATCH', `/${kind}`, { isOn: !isOn })).status).toBeLessThan(300);
    const before = await read();
    const file = await backup();
    await call('PATCH', '/preferences', { currency: 'CAD', hideAmounts: false });
    await notices('PATCH', '', { isPaused: false });
    await notices('PATCH', `/${kind}`, { isOn });
    expect(await read()).not.toEqual(before);
    const { id } = await (await upload(file)).json();
    expect((await call('POST', `/restore/${id}`)).status).toBe(204);
    expect(await read()).toEqual(before);
  });

  it('brings the records back, keeps those it replaced, and can go back to them', async () => {
    const { db, live, app, call, upload, backup, names, leftovers } = fileApp();
    const account = addAccount(db, { name: 'Before' });
    addTransaction(db, { accountId: account.id, amount: -500, date: '2026-01-05' });
    addTransaction(db, { accountId: account.id, amount: -700, date: '2026-02-09' });
    const file = await backup();
    addAccount(db, { name: 'After' });
    const version = live.version;

    const response = await upload(file);
    expect(response.status).toBe(201);
    const checked: CheckedBackup = await response.json();
    expect(checked).toMatchObject({
      accounts: 1,
      transactions: 2,
      from: '2026-01-05',
      to: '2026-02-09',
      isUpgraded: false,
    });
    expect(Date.parse(checked.createdAt ?? '')).toBeGreaterThan(Date.now() - 60_000);
    // Nothing is replaced before the owner says so.
    expect(await names()).toEqual(['After', 'Before']);

    expect((await call('POST', `/restore/${checked.id}`)).status).toBe(204);
    expect(await names()).toEqual(['Before']);
    expect(live.version).not.toBe(version);
    expect(leftovers()).toEqual([]);
    expect(await errorOf(await app.request(`/api/data/restore/${checked.id}`, { method: 'POST' })))
      // The same backup is not restored twice by a second press.
      .toEqual([404, 'not_found']);

    const { body: kept } = await call('GET', '/replaced');
    expect(kept).toHaveLength(1);
    const again = await call('POST', `/replaced/${kept[0].id}/check`);
    expect(again.body).toMatchObject({ accounts: 2, createdAt: null });
    await call('POST', `/restore/${again.body.id}`);
    expect(await names()).toEqual(['After', 'Before']);
    expect((await call('GET', '/replaced')).body).toHaveLength(2);
    expect((await call('DELETE', `/replaced/${kept[0].id}`)).status).toBe(204);
    expect((await call('GET', '/replaced')).body).toHaveLength(1);
  });

  it('takes a bare database file as well', async () => {
    const { db, call, upload, backup, names } = fileApp();
    addAccount(db, { name: 'Before' });
    const file = databaseIn(await backup());
    addAccount(db, { name: 'After' });
    const checked = await (await upload(file)).json();
    expect(checked.createdAt).toBeNull();
    await call('POST', `/restore/${checked.id}`);
    expect(await names()).toEqual(['Before']);
  });

  it('brings a backup of an older version up to date', async () => {
    const { call, upload, names } = fileApp();
    const older = new SqliteDatabase(':memory:');
    older.exec(
      'create table __drizzle_migrations (id serial primary key, hash text not null, created_at numeric)',
    );
    for (const part of readFileSync('drizzle/0000_initial.sql', 'utf8').split(
      '--> statement-breakpoint',
    )) {
      older.exec(part);
    }
    const { when } = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8')).entries[0];
    older
      .prepare('insert into __drizzle_migrations (hash, created_at) values (?, ?)')
      .run('x', when);
    older
      .prepare(
        `insert into accounts (id, name, type, created_at, updated_at) values (?, 'Old', 'chequing', '2025', '2025')`,
      )
      .run(newId());
    const checked = await (await upload(new Uint8Array(older.serialize()))).json();
    expect(checked).toMatchObject({ accounts: 1, isUpgraded: true });
    await call('POST', `/restore/${checked.id}`);
    expect(await names()).toEqual(['Old']);
  });

  it('gives a transaction in it all that an earlier version left out', async () => {
    const { app, db, call, upload, backup } = fileApp();
    const accountId = addAccount(db, { name: 'Everyday' }).id;
    const imports = importCalls(() => ({ app, accountId }));
    const bank = statement([['K1', '2026-03-03', '-5.00', 'CAFE LUNA']]);
    const list = 'Date,Description,Amount\n2026-03-03,Cafe Luna Toronto,-5.00\n';
    const purge = async () => {
      const ids = db
        .select()
        .from(transactions)
        .all()
        .map(({ id }) => id);
      const send = requester(app, '/api/transactions');
      await send('POST', '/bulk/delete', { target: { kind: 'rows', ids } });
      expect((await send('POST', '/deleted/purge', { ids })).status).toBe(200);
    };
    for (const file of [bank, list]) await imports.importFile(file);
    await purge();
    const { id } = await imports.upload(bank);
    await imports.decide(id, { action: 'add', rows: { proposal: 'deleted', except: [] } });
    await imports.commit(id);
    // It took over nothing then.
    db.delete(transactionExternalIds).where(ne(transactionExternalIds.externalId, 'K1')).run();
    await purge();
    expect((await imports.upload(list)).proposed).toMatchObject({ new: 1, deleted: 0 });

    const checked = await (await upload(await backup())).json();
    expect((await call('POST', `/restore/${checked.id}`)).status).toBe(204);
    expect((await imports.upload(list)).proposed).toMatchObject({ new: 0, deleted: 1 });
  });

  describe('refuses, and says why', () => {
    const cases: [what: string, code: string, make: (backup: Buffer) => Buffer][] = [
      [
        'a file of another kind',
        'not_a_backup',
        () => Buffer.from('Date,Payee\n2026-01-01,Cafe\n'),
      ],
      ['an empty file', 'not_a_backup', () => Buffer.alloc(0)],
      ['another gzip file', 'not_a_backup', () => gzipSync(Buffer.alloc(2048, 'x'))],
      ['a backup that is cut short', 'not_a_backup', (file) => file.subarray(0, file.length / 2)],
      ['one without its last bytes', 'not_a_backup', (file) => file.subarray(0, -4)],
      [
        'one with a file named like a path',
        'not_a_backup',
        (file) => gzipSync(renamed(gunzipSync(file), 'openfin.db', '../../evil')),
      ],
      [
        'one with a file more',
        'not_a_backup',
        (file) => gzipSync(Buffer.concat([gunzipSync(file), Buffer.alloc(512, 'x')])),
      ],
      [
        'one of a newer format',
        'newer_backup',
        (file) => gzipSync(replaced(gunzipSync(file), '"version":1', '"version":3')),
      ],
      ['a database of another app', 'not_a_backup', () => otherDatabase()],
      [
        'a database of a newer version',
        'newer_backup',
        (file) =>
          changed(databaseIn(file), (client) =>
            client.exec(`insert into __drizzle_migrations (hash, created_at) values ('x', 9e12)`),
          ),
      ],
      [
        'a database with another history',
        'not_a_backup',
        (file) =>
          changed(databaseIn(file), (client) =>
            client.exec('update __drizzle_migrations set created_at = created_at + 1'),
          ),
      ],
      [
        'a trigger from elsewhere',
        'not_a_backup',
        (file) =>
          changed(databaseIn(file), (client) =>
            client.exec(
              'create trigger t after insert on accounts begin delete from transactions; end',
            ),
          ),
      ],
      ...['__drizzle_migrations', 'sqlite_x'].map((name): (typeof cases)[number] => [
        `a trigger with the name ${name}`,
        'not_a_backup',
        (file) =>
          changed(databaseIn(file), (client) => {
            client.exec(
              'create trigger t_new after insert on accounts begin delete from transactions; end',
            );
            client.unsafeMode(true);
            client.pragma('writable_schema = ON');
            client
              .prepare(
                `update sqlite_master set name = ?, sql = replace(sql, 't_new', ?)
                 where name = 't_new'`,
              )
              .run(name, name);
          }),
      ]),
      [
        'a table that lacks a column',
        'not_a_backup',
        (file) =>
          changed(databaseIn(file), (client) => client.exec('alter table goals drop column notes')),
      ],
      [
        'rows that refer to nothing',
        'damaged_backup',
        (file) =>
          changed(databaseIn(file), (client) =>
            client.exec(
              `insert into attachments (id, transaction_id, file_name, mime_type, size, storage_key, created_at, updated_at)
               values ('a', 'gone', 'x', 'x', 1, 'x', 'x', 'x')`,
            ),
          ),
      ],
      [
        'pages that are overwritten',
        'damaged_backup',
        (file) => Buffer.from(databaseIn(file)).fill(0xff, 4096 * 3, 4096 * 12),
      ],
    ];
    it.each(cases)('%s', async (_what, code, make) => {
      const { db, folder, call, upload, backup, names, leftovers } = fileApp();
      addAccount(db, { name: 'Mine' });
      const response = await upload(new Uint8Array(make(await backup())));
      expect(await errorOf(response)).toEqual([422, code]);
      expect(await names()).toEqual(['Mine']);
      expect(leftovers()).toEqual([]);
      expect((await call('GET', '/replaced')).body).toEqual([]);
      expect(readdirSync(folder).filter((name) => !name.startsWith('openfin.db'))).toEqual([]);
    });

    it('more than it takes, sent or unpacked', async () => {
      const { live, backup, leftovers } = fileApp();
      const file = await backup();
      const send = (limits: { upload: number; unpacked: number }) =>
        checkUpload(live, new Blob([new Uint8Array(file)]).stream(), limits);
      await expect(send({ upload: 100, unpacked: 1e9 })).rejects.toMatchObject({ status: 413 });
      await expect(send({ upload: 1e9, unpacked: 100_000 })).rejects.toThrow('larger');
      expect(leftovers()).toEqual([]);
    });

    it('an upload that a form of another site could send', async () => {
      const { upload } = fileApp();
      for (const type of [
        'text/plain',
        'multipart/form-data',
        'application/x-www-form-urlencoded',
      ]) {
        expect((await upload('x', type)).status).toBe(415);
      }
    });
  });

  it('only replaces with the last file that was checked', async () => {
    const { call, upload, backup, leftovers } = fileApp();
    const file = new Uint8Array(await backup());
    const first = await (await upload(file)).json();
    const second = await (await upload(file)).json();
    expect(leftovers()).toHaveLength(1);
    expect((await call('POST', `/restore/${first.id}`)).status).toBe(404);
    await call('DELETE', '/restore');
    expect(leftovers()).toEqual([]);
    expect((await call('POST', `/restore/${second.id}`)).status).toBe(404);
  });

  it('refuses while another program has the database open, and carries on', async () => {
    const { db, path, call, upload, backup, names } = fileApp();
    addAccount(db, { name: 'Mine' });
    const { id } = await (await upload(new Uint8Array(await backup()))).json();
    const other = new SqliteDatabase(path);
    other.prepare('select count(*) from accounts').get();
    const refused = await call('POST', `/restore/${id}`);
    expect([refused.status, refused.body.error.code]).toEqual([409, 'busy']);
    addAccount(db, { name: 'Still open' });
    expect(await names()).toEqual(['Mine', 'Still open']);
    other.close();
    expect((await call('POST', `/restore/${id}`)).status).toBe(204);
    expect(await names()).toEqual(['Mine']);
  });

  it('refuses a change from a page that still shows the old records', async () => {
    const { db, live, app, call, upload, backup } = fileApp();
    const { id } = addAccount(db, { name: 'Mine' });
    const seen = (await app.request('/api/reference')).headers.get(dataVersionHeader) ?? '';
    const checked = await (await upload(new Uint8Array(await backup()))).json();
    await call('POST', `/restore/${checked.id}`);
    const rename = (version: string) =>
      app.request(`/api/accounts/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', [dataVersionHeader]: version },
        body: '{"name":"Renamed"}',
      });
    const stale = await rename(seen);
    expect(stale.headers.get(dataVersionHeader)).toBe(live.version);
    expect(await errorOf(stale)).toEqual([409, 'data_replaced']);
    expect((await rename(live.version)).status).toBe(200);
  });
});

it('exports every table with every column but the keys to a bank', async () => {
  const { app, db } = testApp();
  const account = addAccount(db, { name: 'Zoë’s "main"', hidden: true });
  addTransaction(db, { accountId: account.id, amount: -1234 });
  db.insert(settings)
    .values({ key: 'test.list', value: [1, { a: null }] })
    .run();
  db.insert(syncConnections)
    .values({ provider: 'test', name: 'Bank', secret: 'do-not-tell' } as never)
    .run();
  const response = await app.request('/api/data/export');
  const text = await response.text();
  expect(text).not.toContain('do-not-tell');
  const { tables, ...head } = JSON.parse(text);
  expect(head).toEqual({ format: 'open-fin-export', version: 1, exportedAt: expect.any(String) });
  expect(tables.accounts).toMatchObject([{ id: account.id, name: 'Zoë’s "main"', hidden: true }]);
  expect(tables.transactions).toMatchObject([{ amount: -1234, date: '2026-03-10' }]);
  expect(tables.settings).toMatchObject([{ key: 'test.list', value: [1, { a: null }] }]);

  const stored = db.$client
    .prepare(
      `select name from sqlite_master where type = 'table' and name not like '\\_\\_%' escape '\\' and name not like 'sqlite%'`,
    )
    .pluck()
    .all();
  expect(Object.keys(tables)).toHaveLength(stored.length);
  const doc = readFileSync('docs/data-export.md', 'utf8');
  const described = [...doc.matchAll(/^\| (`.+?) \|/gm)].flatMap(([, names = '']) =>
    names.split(', ').map((name) => name.replaceAll('`', '')),
  );
  expect(described.filter((name) => /^[a-zA-Z]+$/.test(name)).sort()).toEqual(
    exportedTables.map(([name]) => name).sort(),
  );
});

describe('preferences', () => {
  it('start with defaults, change one by one, and survive a value that no longer fits', async () => {
    const { app, db } = testApp();
    const call = requester(app, '/api/data');
    const initial = { currency: 'CAD', weekStart: 'sunday', theme: 'system', hideAmounts: false };
    expect((await call('GET', '/preferences')).body).toEqual(initial);
    await call('PATCH', '/preferences', { currency: 'USD' });
    const { body } = await call('PATCH', '/preferences', { hideAmounts: true });
    expect(body).toEqual({ ...initial, currency: 'USD', hideAmounts: true });
    expect((await call('PATCH', '/preferences', { currency: 'EUR' })).status).toBe(400);
    db.update(settings)
      .set({ value: { currency: 'EUR', weekStart: 'monday' } })
      .run();
    expect((await call('GET', '/preferences')).body).toEqual({ ...initial, weekStart: 'monday' });
  });
});

/** A tar file with one name in it changed, and its checksum with it. */
function renamed(tar: Buffer, from: string, to: string): Buffer {
  const at = tar.indexOf(`${from}\0`);
  const header = Buffer.from(tar.subarray(at, at + 512));
  header.fill(0, 0, 100).write(to, 0);
  header.fill(' ', 148, 156);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return Buffer.concat([tar.subarray(0, at), header, tar.subarray(at + 512)]);
}

function replaced(file: Buffer, from: string, to: string): Buffer {
  const copy = Buffer.from(file);
  copy.write(to, copy.indexOf(from));
  return copy;
}

function otherDatabase(): Buffer {
  const client = new SqliteDatabase(':memory:');
  client.exec('create table accounts (id integer primary key, name text)');
  const file = client.serialize();
  client.close();
  return file;
}
