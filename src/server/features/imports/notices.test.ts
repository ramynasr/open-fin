import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { importBatches } from '../../../db/schema/index.ts';
import type { ImportBatch, ImportFolder } from '../../../shared/imports.ts';
import type { NoticeList } from '../../../shared/notifications.ts';
import { checkNotices, mostAtOnce } from '../../lib/notices.ts';
import { addAccount, requester, testApp } from '../../lib/testing.ts';
import { scanFolder } from './folder.ts';
import { importCalls, statement } from './testing.ts';

let { app, db } = testApp();
let path: string;
let accountId: string;
/** The clock that the scans go by. */
let now: number;

beforeEach(() => {
  ({ app, db } = testApp());
  path = mkdtempSync(join(tmpdir(), 'openfin-notices-'));
  now = 1_800_000_000_000;
  accountId = addAccount(db, { name: 'Everyday' }).id;
  checkNotices(db);
});
afterEach(() => rmSync(path, { recursive: true, force: true }));

const { call, upload, confirm, commit, undo } = importCalls(() => ({ app, accountId }));
const watch = (values: Partial<ImportFolder> = {}) =>
  call('PUT', '/folder', { path, autoSave: false, moveDone: false, ...values });
const drop = (name: string, content: string | Uint8Array) =>
  writeFileSync(join(path, name), content);
async function look(seconds = 5) {
  now += seconds * 1000;
  await scanFolder(db, now);
}
/** Looks twice, which is what it takes to see that a file is whole. */
async function settle() {
  await look();
  await look();
}
const told = async () => {
  const { body } = await requester(app, '/api')('GET', '/notifications?limit=200');
  return (body as NoticeList).items.filter(({ kind }) => kind === 'import_folder');
};
const titles = async () => (await told()).map(({ title }) => title);
const waiting = async () =>
  (await call<{ items: ImportBatch[] }>('GET', '')).items.filter(
    ({ status }) => status === 'preview',
  );
const month = (id = 'a', account = '1234567-0001') =>
  statement([[id, '2026-03-02', '-4.75', 'TINY KETTLE']], { account });
const minutes = 60;

it('tells once of a file that waits, and leads to its import', async () => {
  await watch();
  drop('march.ofx', month());
  await settle();
  const [batch] = await waiting();
  expect(await told()).toMatchObject([
    {
      title: 'march.ofx waits for you',
      text: ['It was read from your watched folder and is not saved yet.'],
      link: `/settings/import/${batch?.id}`,
      readAt: null,
    },
  ]);
  await settle();
  checkNotices(db, { isDaily: true });
  // A new time alone makes no new file, nor does the same one under another name.
  utimesSync(join(path, 'march.ofx'), 1_000_000, 1_000_000);
  await settle();
  renameSync(join(path, 'march.ofx'), join(path, 'other.ofx'));
  await settle();
  drop('copy.ofx', month());
  await settle();
  expect(await told()).toHaveLength(1);

  // The bank adds to the file: that is another one to look at.
  drop('other.ofx', month('b'));
  await settle();
  expect(await titles()).toEqual(['other.ofx waits for you', 'march.ofx waits for you']);
});

it('does not tell of a file that was thrown away, or saved, or read anew after a restore', async () => {
  await watch();
  drop('march.ofx', month());
  await settle();
  const [batch] = await waiting();
  const id = batch?.id ?? '';
  db.update(importBatches).set({ status: 'failed' }).where(eq(importBatches.id, id)).run();
  await settle();
  const [again] = await waiting();
  expect(again?.id).not.toBe(id);
  expect(await told()).toHaveLength(1);

  await call('DELETE', `/${again?.id}`, undefined, 204);
  await settle();
  checkNotices(db, { isDaily: true });
  expect(await told()).toHaveLength(1);
});

it('says nothing of a file that is saved by itself, nor of one that the owner uploads', async () => {
  // The first of an account is agreed to by the owner, and the next one needs no check.
  const first = await upload(month(), null);
  await confirm(first.id, {
    routes: first.routes.map(({ key, currency }) => ({ key, currency, accountId })),
  });
  await commit(first.id, { profileName: 'My bank' });
  await watch({ autoSave: true });
  drop('april.ofx', month('b'));
  await settle();
  expect(await waiting()).toEqual([]);
  expect((await call<{ items: ImportBatch[] }>('GET', '')).items).toHaveLength(2);
  const own = month('c', '7654321-0009');
  await upload(own);
  drop('mine.ofx', own);
  await settle();
  checkNotices(db, { isDaily: true });
  expect(await told()).toEqual([]);
  // What was undone is in the folder still, and stays the owner's.
  const [saved] = (await call<{ items: ImportBatch[] }>('GET', '')).items.filter(
    ({ fileName }) => fileName === 'april.ofx',
  );
  await undo(saved?.id ?? '');
  await settle();
  expect(await told()).toEqual([]);
});

it('tells once of a file that cannot be read, until it is another one', async () => {
  await watch();
  drop('notes.csv', 'nothing of a bank');
  await settle();
  const [notice] = await told();
  expect(notice).toMatchObject({
    title: 'notes.csv could not be read',
    link: '/settings/import',
  });
  expect(String(notice?.text[0]).length).toBeGreaterThan(20);
  utimesSync(join(path, 'notes.csv'), 1_000_000, 1_000_000);
  await settle();
  checkNotices(db, { isDaily: true });
  expect(await told()).toHaveLength(1);
  drop('notes.csv', 'still nothing of a bank');
  await settle();
  expect(await told()).toHaveLength(2);
  drop('notes.csv', month());
  await settle();
  expect((await titles())[0]).toBe('notes.csv waits for you');
});

it('gives a file that cannot be opened some time before it tells of it', async () => {
  await watch();
  drop('march.ofx', month());
  chmodSync(join(path, 'march.ofx'), 0o000);
  await settle();
  await look(9 * minutes);
  expect(await told()).toEqual([]);
  await look(1 * minutes);
  await look(60 * minutes);
  expect(await titles()).toEqual(['march.ofx could not be read']);
  chmodSync(join(path, 'march.ofx'), 0o600);
  await settle();
  expect(await titles()).toEqual(['march.ofx waits for you', 'march.ofx could not be read']);
});

it('never shows a whole number that a name has', async () => {
  await watch();
  drop('4500123412344242.csv', 'nothing of a bank');
  drop('1234567890123.ofx', month());
  await settle();
  const notices = await told();
  expect(notices).toHaveLength(2);
  expect(JSON.stringify(notices)).not.toMatch(/450012341234|1234567890123/);
});

it('tells of a folder that is gone for a while, once for each time', async () => {
  await watch();
  await settle();
  const away = `${path}-away`;
  renameSync(path, away);
  // A drive can be away for a moment.
  await look();
  await look(9 * minutes);
  renameSync(away, path);
  await look();
  renameSync(path, away);
  await look();
  await look(9 * minutes);
  expect(await told()).toEqual([]);
  await look(2 * minutes);
  const notice = {
    title: 'Your watched folder cannot be read',
    text: ['There is no folder at this path. No statement comes in from it until that is solved.'],
    link: '/settings/import',
  };
  expect(await told()).toMatchObject([notice]);
  await look(60 * minutes);
  checkNotices(db, { isDaily: true });
  expect(await told()).toHaveLength(1);

  renameSync(away, path);
  await look();
  renameSync(path, away);
  await look();
  await look(11 * minutes);
  expect(await told()).toHaveLength(2);
  mkdirSync(path);
  rmSync(away, { recursive: true });
});

it('says nothing more once the owner stops watching', async () => {
  await watch();
  rmSync(path, { recursive: true });
  await look();
  await call('PUT', '/folder', { path: null, autoSave: false, moveDone: false });
  await look(11 * minutes);
  checkNotices(db, { isDaily: true });
  expect(await told()).toEqual([]);
});

it('tells nothing during a pause, nor afterwards what came in it', async () => {
  const pause = (isPaused: boolean) =>
    requester(app, '/api')('PATCH', '/notifications/settings', { isPaused });
  await watch();
  await pause(true);
  drop('march.ofx', month());
  await settle();
  await pause(false);
  await settle();
  expect(await told()).toEqual([]);
  drop('april.ofx', month('b'));
  await settle();
  expect(await titles()).toEqual(['april.ofx waits for you']);
});

it('sums up a whole pile of files', async () => {
  await watch();
  for (let index = 0; index < mostAtOnce + 3; index += 1) drop(`${index}.ofx`, month(`${index}`));
  await settle();
  const notices = await told();
  expect(notices).toHaveLength(mostAtOnce + 1);
  expect(notices.filter(({ title }) => title === '3 more files from your watched folder')).toEqual([
    expect.objectContaining({ link: '/settings/import' }),
  ]);
});
