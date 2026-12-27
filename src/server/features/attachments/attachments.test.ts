import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { eq, like } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { closeDatabase, type Database, openDatabase } from '../../../db/client.ts';
import { attachments, importBatches, transactions } from '../../../db/schema/index.ts';
import { attachmentUploadType, maxAttachments } from '../../../shared/attachments.ts';
import { addAccount, addTransaction, requester, testApp } from '../../lib/testing.ts';
import { fileApp } from '../data/testing.ts';
import type { BatchChanges } from '../imports/commit.ts';
import { cleanName, savedAs, typeOf } from './names.ts';
import { addAttachment } from './service.ts';
import { cleanUp } from './storage.ts';

const png = (text = '') =>
  Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.from(text)]);
const pdf = (text = '') => Buffer.from(`%PDF-1.7 ${text}`);
const contentOf = (file: Buffer) => createHash('sha256').update(file).digest('hex');

function setup() {
  const app = fileApp();
  const { id } = addTransaction(app.db, { accountId: addAccount(app.db).id, amount: -500 });
  const call = requester(app.app, '/api/attachments');
  const attach = (
    file: Uint8Array,
    name = 'receipt.png',
    { to = id, type = attachmentUploadType } = {},
  ) =>
    app.app.request(`/api/attachments?${new URLSearchParams({ transaction: to, name })}`, {
      method: 'POST',
      headers: { 'content-type': type },
      body: new Uint8Array(file),
    });
  const list = async (of = id) => (await call('GET', `?transaction=${of}`)).body;
  const stored = () =>
    existsSync(`${app.path}.files`) ? readdirSync(`${app.path}.files`).sort() : [];
  const data = requester(app.app, '/api/data');
  const restore = async (file: Uint8Array) => {
    const checked = await (await app.upload(new Uint8Array(file))).json();
    expect((await data('POST', `/restore/${checked.id}`)).status).toBe(204);
    return checked;
  };
  return { ...app, transactionId: id, attach, list, stored, data, restore, files: call };
}
const errorOf = async (response: Response) => [
  response.status,
  (await response.json()).error.code as string,
];

describe('a file', () => {
  it('is stored under the hash of its contents, for this user only, and comes back as it was', async () => {
    const { app, path, attach, list, stored, leftovers } = setup();
    const response = await attach(png('one'), 'Café.png');
    expect(response.status).toBe(201);
    const { id } = await response.json();
    expect(await list()).toEqual([
      expect.objectContaining({
        id,
        fileName: 'Café.png',
        size: png('one').length,
        isMissing: false,
      }),
    ]);
    expect(stored()).toEqual([contentOf(png('one'))]);
    const modes = [`${path}.files`, join(`${path}.files`, contentOf(png('one')))].map((file) =>
      (statSync(file).mode & 0o777).toString(8),
    );
    expect(modes).toEqual(['700', '600']);
    expect(leftovers()).toEqual([]);

    const file = await app.request(`/api/attachments/${id}/file`);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(png('one'));
    expect(Object.fromEntries(file.headers)).toMatchObject({
      'content-type': 'image/png',
      'content-disposition': `attachment; filename="Caf_.png"; filename*=UTF-8''Caf%C3%A9.png`,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': 'no-store',
    });
  });

  it('is never served as what a changed database says that it is', async () => {
    const { app, db, attach } = setup();
    const { id } = await (await attach(png())).json();
    db.update(attachments)
      .set({ mimeType: 'text/html', fileName: 'x.html"\r\nSet-Cookie: a=b' })
      .run();
    const { headers } = await app.request(`/api/attachments/${id}/file`);
    expect(headers.get('content-type')).toBe('application/octet-stream');
    expect(headers.get('content-disposition')).toMatch(/^attachment; filename="file";/);
    expect(headers.get('set-cookie')).toBeNull();
  });

  it('cannot be read from elsewhere through the key in the database', async () => {
    const { app, db, folder, attach, list } = setup();
    writeFileSync(join(folder, 'secret'), 'secret');
    const { id } = await (await attach(png())).json();
    for (const storageKey of ['../secret', `${'a'.repeat(64)}/../../secret`, '/etc/hosts']) {
      db.update(attachments).set({ storageKey }).run();
      expect(await errorOf(await app.request(`/api/attachments/${id}/file`))).toEqual([
        404,
        'file_missing',
      ]);
      expect(await list()).toMatchObject([{ isMissing: true }]);
    }
  });

  it('can be on two transactions, and goes with the last of them', async () => {
    const { db, files, attach, stored } = setup();
    const other = addTransaction(db, { accountId: addAccount(db).id, amount: -1 });
    const first = await (await attach(png())).json();
    const second = await (await attach(png(), 'same.png', { to: other.id })).json();
    expect(stored()).toHaveLength(1);
    expect((await files('DELETE', `/${first.id}`)).status).toBe(204);
    expect(stored()).toHaveLength(1);
    expect((await files('DELETE', `/${second.id}`)).status).toBe(204);
    expect(stored()).toEqual([]);
    expect((await files('DELETE', `/${second.id}`)).status).toBe(404);
  });
});

describe('refuses', () => {
  it.each([
    ['a page', Buffer.from('<!doctype html><script>alert(1)</script>')],
    ['a drawing with a script', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['an empty file', Buffer.alloc(0)],
    ['a program', Buffer.from('MZ\x90\0')],
  ])('%s, whatever its name says', async (_what, file) => {
    const { attach, list, stored, leftovers } = setup();
    expect(await errorOf(await attach(file, 'photo.png'))).toEqual([422, 'unknown_type']);
    expect([await list(), stored(), leftovers()]).toEqual([[], [], []]);
  });

  it('one that is too large, also when it does not say so', async () => {
    const { attach, stored, leftovers } = setup();
    expect((await attach(Buffer.concat([png(), Buffer.alloc(20 * 1024 ** 2)]))).status).toBe(413);
    expect([stored(), leftovers()]).toEqual([[], []]);
  });

  it('more than a transaction can have, and more than there is room for', async () => {
    const { db, path, transactionId, attach, stored } = setup();
    for (let index = 0; index < maxAttachments; index += 1) await attach(png(`${index}`));
    expect(await errorOf(await attach(png('more')))).toEqual([409, 'too_many_files']);
    db.delete(attachments).run();
    const file = new Blob([new Uint8Array(png('new'))]).stream();
    const add = addAttachment(db, path, { transactionId, name: 'a.png' }, file, 5);
    await expect(add).rejects.toMatchObject({ code: 'files_full' });
    expect(stored()).not.toContain(contentOf(png('new')));
  });

  it('one for a part of a split, a deleted transaction, or none', async () => {
    const { db, transactionId, attach } = setup();
    const { accountId } = db.select().from(transactions).get() ?? { accountId: '' };
    const category = { categoryId: null };
    const split = addTransaction(db, {
      ...{ accountId, amount: -300 },
      parts: [
        { ...category, amount: -100 },
        { ...category, amount: -200 },
      ],
    });
    const part = db.select().from(transactions).where(eq(transactions.parentId, split.id)).get();
    expect((await attach(png(), 'a.png', { to: part?.id ?? '' })).status).toBe(404);
    expect((await attach(png(), 'a.png', { to: split.id })).status).toBe(201);
    db.update(transactions).set({ deletedAt: '2026-01-01T00:00:00.000Z' }).run();
    expect((await attach(png(), 'a.png', { to: transactionId })).status).toBe(404);
  });

  it('what a form of another site could send, and a database in memory', async () => {
    const { attach } = setup();
    expect((await attach(png(), 'a.png', { type: 'text/plain' })).status).toBe(415);
    const { app, db } = testApp();
    const { id } = addTransaction(db, { accountId: addAccount(db).id, amount: -1 });
    const response = await app.request(`/api/attachments?transaction=${id}&name=a.png`, {
      method: 'POST',
      headers: { 'content-type': attachmentUploadType },
      body: new Uint8Array(png()),
    });
    expect(response.status).toBe(409);
  });
});

describe('a backup', () => {
  it('brings the files along, to a machine that has none', async () => {
    const from = setup();
    const { id } = await (await from.attach(pdf('bill'), 'bill.pdf')).json();
    await from.attach(png('photo'));
    const to = setup();
    await to.attach(png('of before'));
    expect(await to.restore(await from.backup())).toMatchObject({ files: 2, missingFiles: 0 });
    expect(to.stored()).toEqual(
      [pdf('bill'), png('photo'), png('of before')].map(contentOf).sort(),
    );
    const file = await to.app.request(`/api/attachments/${id}/file`);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(pdf('bill'));
    expect(to.leftovers()).toEqual([]);

    // What was replaced keeps its file until it is deleted.
    const [kept] = (await to.data('GET', '/replaced')).body;
    expect((await to.data('DELETE', `/replaced/${kept.id}`)).status).toBe(204);
    expect(to.stored()).toEqual([pdf('bill'), png('photo')].map(contentOf).sort());
  });

  it('still says version 1 without files, which an older app reads', async () => {
    const { attach, backup } = setup();
    expect(gunzipSync(await backup()).toString('latin1')).toContain('"version":1');
    await attach(png());
    expect(gunzipSync(await backup()).toString('latin1')).toContain('"version":2');
  });

  it('goes on without a file that is gone, and says so when it is restored', async () => {
    const { path, attach, backup, upload, stored } = setup();
    await attach(png('here'));
    await attach(png('gone'));
    rmSync(join(`${path}.files`, contentOf(png('gone'))));
    const checked = await (await upload(new Uint8Array(await backup()))).json();
    expect(checked).toMatchObject({ files: 2, missingFiles: 1 });
    expect(stored()).toEqual([contentOf(png('here'))]);
  });

  it('is complete while a file is deleted during the download', async () => {
    const { app, files, attach, upload } = setup();
    const { id } = await (await attach(png('here'))).json();
    const response = await app.request('/api/data/backup');
    await files('DELETE', `/${id}`);
    const checked = await (await upload(await response.arrayBuffer())).json();
    expect(checked).toMatchObject({ files: 1, missingFiles: 0 });
  });

  it.each([
    ['another content', 'damaged_backup', (tar: Buffer) => swap(tar, 'photo', 'other')],
    [
      'a name like a path',
      'not_a_backup',
      (tar: Buffer) => renamed(tar, `attachments/${contentOf(png('photo'))}`, 'attachments/../x'),
    ],
    [
      'the same file twice',
      'not_a_backup',
      (tar: Buffer) => {
        const at = tar.indexOf('attachments/');
        const entry = tar.subarray(at, at + 1024);
        return Buffer.concat([tar.subarray(0, at), entry, tar.subarray(at)]);
      },
    ],
    [
      'files in the first version of the format',
      'not_a_backup',
      (tar: Buffer) => swap(tar, '"version":2', '"version":1'),
    ],
  ])('is refused with %s', async (_what, code, change) => {
    const { attach, backup, upload, leftovers } = setup();
    await attach(png('photo'));
    const file = gzipSync(change(gunzipSync(await backup())));
    expect(await errorOf(await upload(new Uint8Array(file)))).toEqual([422, code]);
    expect(leftovers()).toEqual([]);
  });

  it('has the files it promised, also when the kept records it is from are deleted meanwhile', async () => {
    const { attach, backup, restore, data, stored } = setup();
    const empty = await backup();
    await attach(png('photo'));
    await restore(empty);
    const [kept] = (await data('GET', '/replaced')).body;
    const { body: checked } = await data('POST', `/replaced/${kept.id}/check`);
    expect(checked).toMatchObject({ files: 1, missingFiles: 0 });
    expect((await data('DELETE', `/replaced/${kept.id}`)).status).toBe(204);
    expect((await data('POST', `/restore/${checked.id}`)).status).toBe(204);
    expect(stored()).toEqual([contentOf(png('photo'))]);
  });

  it('has a file that was put aside but is needed', async () => {
    const { path, attach, backup, upload } = setup();
    await attach(png('photo'));
    const file = join(`${path}.files`, contentOf(png('photo')));
    renameSync(file, `${file}.unused`);
    const to = setup();
    const checked = await (await to.upload(new Uint8Array(await backup()))).json();
    expect(checked).toMatchObject({ files: 1, missingFiles: 0 });
    expect(await (await upload(new Uint8Array(await backup()))).json()).toMatchObject({
      missingFiles: 0,
    });
  });

  it('leaves out files that its records do not refer to', async () => {
    const from = setup();
    await from.attach(png('photo'));
    const tar = gunzipSync(await from.backup());
    const at = tar.indexOf('attachments/');
    const entry = tar.subarray(at, at + 1024);
    from.db.delete(attachments).run();
    await from.attach(pdf('other'), 'a.pdf');
    const own = gunzipSync(await from.backup());
    const to = setup();
    const both = Buffer.concat([own.subarray(0, -1024), entry, own.subarray(-1024)]);
    expect(await to.restore(gzipSync(both))).toMatchObject({ files: 1, missingFiles: 0 });
    expect(to.stored()).toEqual([contentOf(pdf('other'))]);
  });
});

/** Puts one text in place of another of the same length. */
function swap(tar: Buffer, from: string, to: string): Buffer {
  const copy = Buffer.from(tar);
  copy.write(to, copy.indexOf(from), 'latin1');
  return copy;
}
/** Gives a file in the archive another name, with a checksum that fits. */
function renamed(tar: Buffer, from: string, to: string): Buffer {
  const copy = Buffer.from(tar);
  const at = copy.indexOf(from);
  copy.fill(0, at, at + 100);
  copy.write(to, at);
  copy.fill(' ', at + 148, at + 156);
  const sum = copy.subarray(at, at + 512).reduce((total, byte) => total + byte, 0);
  copy.write(`${sum.toString(8).padStart(6, '0')}\0 `, at + 148);
  return copy;
}

describe('cleaning up', () => {
  const day = 86_400_000;
  const age = (file: string, days: number) => {
    const time = (Date.now() - days * day) / 1000;
    utimesSync(file, time, time);
  };

  it('puts a file aside first, and deletes it thirty days later', async () => {
    const { db, path, attach, stored } = setup();
    await attach(png());
    const content = contentOf(png());
    // As old as it gets: what counts is since when nothing refers to it.
    age(join(`${path}.files`, content), 400);
    db.delete(attachments).run();
    cleanUp(db);
    expect(stored()).toEqual([`${content}.unused`]);
    age(join(`${path}.files`, `${content}.unused`), 29);
    cleanUp(db);
    expect(stored()).toHaveLength(1);
    age(join(`${path}.files`, `${content}.unused`), 31);
    cleanUp(db);
    expect(stored()).toEqual([]);
  });

  it('gives a file its name back when records need it again', async () => {
    const { db, attach, backup, restore, stored } = setup();
    await attach(png());
    const file = await backup();
    db.delete(attachments).run();
    cleanUp(db);
    expect(stored()).toEqual([`${contentOf(png())}.unused`]);
    await restore(file);
    expect(stored()).toEqual([contentOf(png())]);
  });

  it('touches nothing that replaced records need, or while those cannot be read', async () => {
    const { path, attach, backup, restore, live, stored } = setup();
    const empty = await backup();
    await attach(png());
    await restore(empty);
    await live.use(cleanUp);
    expect(stored()).toEqual([contentOf(png())]);
    const [name = ''] = readdirSync(`${path}.replaced`);
    writeFileSync(join(`${path}.replaced`, name), 'broken');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await live.use(cleanUp);
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
    expect(stored()).toEqual([contentOf(png())]);
  });

  it('deletes nothing while the folder of replaced records cannot be read', async () => {
    const { live, path, attach, backup, list, restore, stored, files } = setup();
    await attach(png('receipt'));
    await attach(png('put aside'));
    await restore(await backup());
    // Only the replaced records need this one, and it was put aside long ago.
    await live.use((db) =>
      db.delete(attachments).where(like(attachments.storageKey, `${contentOf(png('put aside'))}%`)),
    );
    const aside = `${contentOf(png('put aside'))}.unused`;
    renameSync(join(`${path}.files`, contentOf(png('put aside'))), join(`${path}.files`, aside));
    age(join(`${path}.files`, aside), 31);
    const before = stored();

    renameSync(`${path}.replaced`, `${path}.elsewhere`);
    writeFileSync(`${path}.replaced`, 'not a folder');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const [{ id }] = await list();
    expect((await files('DELETE', `/${id}`)).status).toBe(204);
    await live.use(cleanUp);
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
    expect(stored()).toEqual(before);

    rmSync(`${path}.replaced`);
    renameSync(`${path}.elsewhere`, `${path}.replaced`);
    await live.use(cleanUp);
    expect(stored()).toEqual([contentOf(png('receipt')), contentOf(png('put aside'))].sort());
  });

  it('leaves alone what is not one of its files', async () => {
    const { db, path, stored } = setup();
    mkdirSync(`${path}.files`);
    writeFileSync(join(`${path}.files`, 'notes.txt'), 'mine');
    cleanUp(db);
    expect(stored()).toEqual(['notes.txt']);
  });
});

it('deletes the files of transactions that go when an import is undone', async () => {
  const { app, db, transactionId, attach, stored } = setup();
  const batch = importOf(db, transactionId);
  await attach(png());
  const undo = requester(app, '/api/imports');
  const { body: plan } = await undo('GET', `/${batch}/undo`);
  const choice = { edited: 'remove', expect: plan.editedPlan };
  expect((await undo('POST', `/${batch}/undo`, choice)).status).toBe(200);
  expect(db.select().from(attachments).all()).toEqual([]);
  expect(stored()).toEqual([]);
});

function importOf(db: Database, transactionId: string): string {
  const changes: BatchChanges = {
    ...{ matched: [], restored: [], externalIds: [], given: [], unburied: [], balances: [] },
    ...{ reached: [], keys: [], profile: null, slowRuleIds: [] },
    created: { payees: [], categories: [], tags: [] },
  };
  const values = { source: 'csv', status: 'committed', fileName: 'a.csv', changes } as never;
  const { id } = db.insert(importBatches).values(values).returning().get();
  db.update(transactions)
    .set({ importBatchId: id })
    .where(eq(transactions.id, transactionId))
    .run();
  return id;
}

describe('names', () => {
  it.each([
    ['receipt.PNG', 'receipt.PNG'],
    ['receipt', 'receipt.png'],
    ['page.html', 'page.html.png'],
    ['..\\..\\evil.png', 'evil.png'],
    ['/etc/passwd', 'passwd.png'],
    ['.hidden.png', 'hidden.png'],
    ['a\u202egnp.exe', 'agnp.exe.png'],
    ['a\r\nb:c?.png', 'ab_c_.png'],
    ['', 'File.png'],
    ['.png', 'png.png'],
    [`${'é'.repeat(300)}.png`, `${'é'.repeat(100)}.png`],
  ])('%j becomes %j', (name, clean) => {
    expect(cleanName(name, 'image/png')).toBe(clean);
  });

  it('go into the header without a way out of it', () => {
    expect(savedAs('a"; x=\'(é).pdf')).toBe(
      `attachment; filename="a__ x__(_).pdf"; filename*=UTF-8''a%22%3B%20x%3D%27%28%C3%A9%29.pdf`,
    );
  });

  it.each([
    ['image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
    ['image/gif', Buffer.from('GIF89a')],
    ['image/webp', Buffer.from('RIFF\0\0\0\0WEBPVP8 ')],
    ['image/heic', Buffer.from('\0\0\0\x18ftypheic')],
    [null, Buffer.from('RIFF\0\0\0\0WAVE')],
    [null, Buffer.from(' %PDF-1.7')],
  ])('%s is told by its first bytes', (type, start) => {
    expect(typeOf(start)).toBe(type);
  });
});

it('keeps the files while the owner has another database file in place', async () => {
  const { live, path, attach, stored } = setup();
  await attach(png());
  live.close();
  renameSync(path, `${path}.mine`);
  const other = openDatabase(path);
  cleanUp(other);
  closeDatabase(other);
  expect(stored()).toEqual([`${contentOf(png())}.unused`]);
  renameSync(`${path}.mine`, path);
  const back = openDatabase(path);
  cleanUp(back);
  closeDatabase(back);
  expect(stored()).toEqual([contentOf(png())]);
});

it('counts the files of deleted transactions, and deletes them on request alone', async () => {
  const { db, attach, stored, files, list } = setup();
  const usage = async () => (await files('GET', '/usage')).body;
  expect(await usage()).toMatchObject({ files: 0, bytes: 0, ofDeleted: { files: 0, bytes: 0 } });
  const accountId = addAccount(db, { name: 'Savings' }).id;
  const gone = addTransaction(db, { accountId, amount: -700 }).id;
  await attach(png('kept'));
  await attach(png('both'));
  await attach(png('both'), 'same.png', { to: gone });
  await attach(png('gone'), 'other.png', { to: gone });
  db.update(transactions)
    .set({ deletedAt: '2026-03-11T00:00:00.000Z' })
    .where(eq(transactions.id, gone))
    .run();
  const size = png('kept').length;
  expect(await usage()).toEqual({
    ...{ files: 4, bytes: 4 * size, maxBytes: 2 * 1024 ** 3 },
    ofDeleted: { files: 2, bytes: 2 * size },
  });
  expect(stored()).toHaveLength(3);

  expect((await files('DELETE', '/of-deleted')).status).toBe(204);
  expect(await usage()).toMatchObject({ files: 2, ofDeleted: { files: 0 } });
  // One of them has the same contents as a file that is still needed.
  expect(stored()).toEqual([contentOf(png('kept')), contentOf(png('both'))].sort());
  expect(await list()).toHaveLength(2);
});

it('takes access to the files away from other accounts at the start', async () => {
  const { db, path, attach } = setup();
  await attach(png('photo'));
  const folder = `${path}.files`;
  const file = join(folder, contentOf(png('photo')));
  chmodSync(folder, 0o755);
  chmodSync(file, 0o644);
  cleanUp(db);
  expect([folder, file].map((name) => statSync(name).mode & 0o777)).toEqual([0o700, 0o600]);
});
