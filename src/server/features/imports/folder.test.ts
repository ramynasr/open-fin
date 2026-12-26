import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../../db/client.ts';
import {
  accounts,
  accountBalanceAnchors as anchors,
  importBatches,
  settings,
  transactions,
} from '../../../db/schema/index.ts';
import { addDays, addMonths, today } from '../../../shared/dates.ts';
import type {
  ImportBatch,
  ImportBlocker,
  ImportFolder,
  ImportFolderStatus,
  ImportPreview,
} from '../../../shared/imports.ts';
import { maxFileBytes } from '../../../shared/imports.ts';
import { registerListener } from '../../lib/hooks.ts';
import { addAccount, addTransaction, testApp } from '../../lib/testing.ts';
import { isClear, maxFolderFiles, scanFolder, startFolderWatch } from './folder.ts';
import { routeKey } from './keys.ts';
import { leaveOutWaiting } from './leave-out.ts';
import { tooLargeText } from './service.ts';
import { fixture, importCalls, simpleMapping, statement } from './testing.ts';

let { app, db } = testApp();
let own: Record<string, string>;
let path: string;
/** The clock that the scans go by. */
let now: number;

beforeEach(() => {
  ({ app, db } = testApp());
  path = mkdtempSync(join(tmpdir(), 'openfin-folder-'));
  now = 1_800_000_000_000;
  const add = (name: string, values = {}) =>
    addAccount(db, { name, institution: 'RBC', ...values }).id;
  own = {
    '0001': add('Everyday'),
    '0002': add('Rainy days', { type: 'savings' }),
    '0003': add('Dollars', { type: 'savings', currency: 'USD' }),
    '4242': add('Card', { type: 'credit_card' }),
    '5151': add('Dollar card', { type: 'credit_card', currency: 'USD' }),
  };
});
afterEach(() => {
  rmSync(path, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const { call, upload, confirm, commit, refused, undo } = importCalls(() => ({
  app,
  accountId: own['0001'] ?? '',
}));

const watch = (values: Partial<ImportFolder> = {}, status = 200) =>
  call<ImportFolderStatus>(
    'PUT',
    '/folder',
    { path, autoSave: false, moveDone: false, ...values },
    status,
  );
const status = () => call<ImportFolderStatus>('GET', '/folder');
const drop = (name: string, content: string | Uint8Array) =>
  writeFileSync(join(path, name), content);
const dropFixture = (name: string, as = name) => drop(as, fixture(`ca/${name}`));
/** Looks at the folder some seconds later. */
async function look(seconds = 5) {
  now += seconds * 1000;
  await scanFolder(db, now);
}
/** Looks twice, which is what it takes to see that a file is whole. */
async function settle() {
  await look();
  await look();
}
const imports = async () => (await call<{ items: ImportBatch[] }>('GET', '')).items;
const saved = () => db.select().from(transactions).all().length;
const chosen = ({ routes }: ImportPreview) =>
  routes.map(({ key, currency }) => ({ key, currency, accountId: own[key.slice(0, 4)] ?? null }));
/** Has the owner choose the accounts and agree to all that is asked, and save it. */
async function agree(id: string) {
  await confirm(id, { routes: chosen(await call<ImportPreview>('GET', `/${id}`)) });
  return commit(id);
}
const month = (rows: Parameters<typeof statement>[0], account = '1234567-0001') =>
  statement(rows, { account });

describe('a file in the folder', () => {
  it('waits as a preview for the right accounts, and adds nothing when it comes again', async () => {
    await watch();
    dropFixture('rbc.csv');
    await settle();
    const [first] = await imports();
    expect(first).toMatchObject({ status: 'preview', source: 'folder', fileName: 'rbc.csv' });
    expect(saved()).toBe(0);
    await agree(first?.id ?? '');
    expect(saved()).toBe(16);

    // The same file under another name is known by what is in it.
    dropFixture('rbc.csv', 'rbc (1).csv');
    await settle();
    expect(await imports()).toHaveLength(1);
    expect((await status()).files).toEqual([
      { name: 'rbc (1).csv', state: 'copy', message: 'It is already imported.' },
    ]);
    utimesSync(join(path, 'rbc (1).csv'), 1_000_000, 1_000_000);
    await settle();
    expect((await status()).files).toMatchObject([{ state: 'copy' }]);

    // Another file of the same days has other bytes. Its accounts are known by now.
    dropFixture('rbc.qfx');
    await settle();
    const [again] = await imports();
    const preview = await call<ImportPreview>('GET', `/${again?.id}`);
    expect(new Set(preview.accountIds)).toEqual(new Set(Object.values(own)));
    // Some of its texts are cut off, which only makes them probable.
    expect(preview.counts).toMatchObject({ added: 0, duplicate: 12, matched: 4 });
    await agree(again?.id ?? '');
    expect(saved()).toBe(16);
    expect(readdirSync(path).sort()).toEqual(['rbc (1).csv', 'rbc.csv', 'rbc.qfx']);
  });

  it('is not read while it is still written', async () => {
    await watch();
    const text = readFileSync('fixtures/imports/ca/rbc.csv', 'utf8');
    drop('rbc.csv', text.slice(0, 300));
    await look();
    expect((await status()).files).toEqual([{ name: 'rbc.csv', state: 'new', message: null }]);
    drop('rbc.csv', text.slice(0, 600));
    await look();
    drop('rbc.csv', text);
    await look();
    expect(await imports()).toEqual([]);
    await look();
    const [batch] = await imports();
    expect((await call<ImportPreview>('GET', `/${batch?.id}`)).routes).toHaveLength(5);
  });

  it('is not read when it is empty, or looked at twice in a moment', async () => {
    await watch();
    drop('empty.csv', '');
    dropFixture('rbc.csv');
    await look();
    await look(0.1);
    expect(await imports()).toEqual([]);
    await look();
    expect(await imports()).toHaveLength(1);
    expect((await status()).files).toMatchObject([{ name: 'empty.csv', state: 'new' }]);
  });

  it('is read although the clock was put back', async () => {
    await watch();
    dropFixture('rbc.csv');
    await look();
    await look(-3600);
    expect(await imports()).toEqual([]);
    await look();
    expect(await imports()).toHaveLength(1);
  });

  it('is read once, also after a restart and when the drive was away for a while', async () => {
    await watch();
    dropFixture('rbc.csv');
    await settle();
    await settle();
    const away = `${path}-away`;
    renameSync(path, away);
    await settle();
    expect((await status()).error).toBe('There is no folder at this path.');
    renameSync(away, path);
    await settle();
    expect((await status()).error).toBeNull();
    expect(await imports()).toHaveLength(1);
  });

  it('is not read again after the drive was empty for a moment', async () => {
    await watch();
    dropFixture('rbc.csv');
    await settle();
    await call('DELETE', `/${(await imports())[0]?.id}`, undefined, 204);
    const away = `${path}-away`;
    renameSync(path, away);
    mkdirSync(path);
    await settle();
    rmSync(path, { recursive: true });
    renameSync(away, path);
    await settle();
    expect(await imports()).toEqual([]);
    // Another file with that name is new, and the next one leaves its preview alone.
    drop('rbc.csv', month([['a', '2026-03-02', '-4.75', 'TINY KETTLE']]));
    await settle();
    expect(await imports()).toHaveLength(1);
    rmSync(join(path, 'rbc.csv'));
    await look();
    drop('rbc.csv', month([['b', '2026-03-03', '-9.00', 'COPPER KITE']]));
    await settle();
    expect(await imports()).toHaveLength(2);
  });

  it('is one preview when it is there twice, or was uploaded too', async () => {
    await watch();
    dropFixture('rbc.csv', 'a.csv');
    dropFixture('rbc.csv', 'b.csv');
    await upload('ca/rbc.qfx', null);
    dropFixture('rbc.qfx');
    await settle();
    expect(await imports()).toHaveLength(2);
    expect((await status()).files).toEqual([
      { name: 'b.csv', state: 'copy', message: 'The same file is already waiting for you.' },
      { name: 'rbc.qfx', state: 'copy', message: 'The same file is already waiting for you.' },
    ]);
  });

  it('is read again when it is dropped again after its import was undone or thrown away', async () => {
    await watch();
    dropFixture('rbc.csv');
    await settle();
    const [first] = await imports();
    await agree(first?.id ?? '');
    await undo(first?.id ?? '');
    await settle();
    // Nobody dropped it again, so nobody wants it back.
    expect(await imports()).toHaveLength(1);

    rmSync(join(path, 'rbc.csv'));
    await look();
    dropFixture('rbc.csv');
    await settle();
    const [second] = await imports();
    expect(second).toMatchObject({ status: 'preview' });
    await call('DELETE', `/${second?.id}`, undefined, 204);
    await settle();
    expect(await imports()).toHaveLength(1);
  });

  it('takes the place of its own earlier preview when it changed, unless the owner was there', async () => {
    await watch();
    drop('march.ofx', month([['a', '2026-03-02', '-4.75', 'TINY KETTLE']]));
    await settle();
    const longer = [['b', '2026-03-03', '-9.00', 'COPPER KITE']] as const;
    drop('march.ofx', month([['a', '2026-03-02', '-4.75', 'TINY KETTLE'], [...longer[0]]]));
    await settle();
    const [only, ...others] = await imports();
    expect(others).toEqual([]);
    const { routes } = await call<ImportPreview>('GET', `/${only?.id}`);
    expect(routes).toMatchObject([{ rows: 2 }]);

    now = Date.now() + 60_000;
    vi.useFakeTimers({ now, toFake: ['Date'] });
    await confirm(only?.id ?? '', { routes: [{ ...pickKey(routes), accountId: own['0001'] }] });
    drop('march.ofx', month([['c', '2026-03-04', '-1.00', 'TINY KETTLE']]));
    await settle();
    expect(await imports()).toHaveLength(2);
  });

  it('still belongs to its preview when only its time has changed', async () => {
    await watch();
    drop('march.ofx', month([['a', '2026-03-02', '-4.75', 'TINY KETTLE']]));
    await settle();
    const before = await imports();
    utimesSync(join(path, 'march.ofx'), 1_000_000, 1_000_000);
    await settle();
    expect((await status()).files).toEqual([]);
    expect(await imports()).toEqual(before);
    drop('march.ofx', month([['b', '2026-03-03', '-9.00', 'COPPER KITE']]));
    await settle();
    expect(await imports()).toHaveLength(1);
  });

  it('gives up its own preview when it became the same as another file', async () => {
    await watch();
    const text = month([['a', '2026-03-02', '-4.75', 'TINY KETTLE']]);
    drop('a.ofx', text);
    drop('b.ofx', month([['b', '2026-03-03', '-9.00', 'COPPER KITE']]));
    await settle();
    drop('b.ofx', text);
    await settle();
    expect(await imports()).toMatchObject([{ fileName: 'a.ofx' }]);
    expect((await status()).files).toMatchObject([{ name: 'b.ofx', state: 'copy' }]);
  });

  it('is not read when it changes just then', async () => {
    await watch();
    drop('a.ofx', month([['a', '2026-03-02', '-4.75', 'TINY KETTLE']]));
    utimesSync(join(path, 'a.ofx'), 1_000_000, 1_000_000);
    dropFixture('rbc.csv');
    const longer = `${readFileSync('fixtures/imports/ca/rbc.csv', 'utf8')}\n`;
    // The scan has seen both by the time that it reads the first.
    const stop = registerListener('import.normalise', () => drop('rbc.csv', longer), {
      ...{ name: 'test', phase: 'normalise' },
    });
    await settle();
    stop();
    expect(await imports()).toMatchObject([{ fileName: 'a.ofx' }]);
    await settle();
    expect(await imports()).toHaveLength(2);
  });
  const pickKey = ([route]: ImportPreview['routes']) => ({
    key: route?.key,
    currency: route?.currency,
  });

  it('is only a statement in the folder itself', async () => {
    await watch();
    const outside = mkdtempSync(join(tmpdir(), 'openfin-outside-'));
    try {
      writeFileSync(join(outside, 'secret.csv'), fixture('ca/rbc.csv'));
      symlinkSync(join(outside, 'secret.csv'), join(path, 'link.csv'));
      mkdirSync(join(path, 'folder.csv'));
      mkdirSync(join(path, 'deeper'));
      dropFixture('rbc.csv', 'deeper/rbc.csv');
      dropFixture('rbc.csv', '.hidden.csv');
      dropFixture('rbc.csv', 'rbc.csv.part');
      dropFixture('rbc.csv', 'notes.txt');
      await settle();
      expect(await imports()).toEqual([]);
      expect((await status()).files).toEqual([]);
      dropFixture('rbc.csv', 'LOUD.CSV');
      await settle();
      expect(await imports()).toMatchObject([{ fileName: 'LOUD.CSV' }]);
    } finally {
      rmSync(outside, { recursive: true });
    }
  });

  it('that cannot be read says so once, and the others go on', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await watch();
    drop('a broken.ofx', 'not a statement');
    drop('b huge.csv', new Uint8Array(maxFileBytes + 1));
    dropFixture('rbc.csv');
    await settle();
    await settle();
    const { files } = await status();
    expect(files.map(({ name, state }) => [name, state])).toEqual([
      ['a broken.ofx', 'failed'],
      ['b huge.csv', 'failed'],
    ]);
    expect(files[1]?.message).toBe(tooLargeText);
    expect(await imports()).toHaveLength(1);
    expect(log).not.toHaveBeenCalled();

    // Once it is put right, it is read.
    drop('a broken.ofx', month([['a', '2026-03-02', '-4.75', 'TINY KETTLE']]));
    await settle();
    expect(await imports()).toHaveLength(2);
    expect((await status()).files).toMatchObject([{ name: 'b huge.csv' }]);
  });

  it.skipIf(process.getuid?.() === 0)('that may not be opened yet is tried again', async () => {
    await watch();
    dropFixture('rbc.csv');
    chmodSync(join(path, 'rbc.csv'), 0);
    await settle();
    expect((await status()).files).toMatchObject([{ name: 'rbc.csv', state: 'failed' }]);
    chmodSync(join(path, 'rbc.csv'), 0o600);
    await look();
    expect(await imports()).toHaveLength(1);
    expect((await status()).files).toEqual([]);
  });

  it('keeps no number of an account in what is stored about it', async () => {
    await watch();
    drop('1234567-0001.ofx', month([['a', '2026-03-02', '-4.75', 'TINY KETTLE']]));
    drop('4111222233334242.csv', new Uint8Array(maxFileBytes + 1));
    // These do not say whose they are.
    const signed = Buffer.from(fixture('signed.csv')).toString();
    drop("'9000222233334242'.csv", signed);
    drop('4111_2222_3333_4242.csv', `${signed}\n`);
    drop('4111.2222.3333.4242.csv', `${signed}\n\n`);
    await settle();
    const kept = JSON.stringify([
      db.select().from(settings).all(),
      db.select({ name: importBatches.fileName }).from(importBatches).all(),
      await status(),
    ]);
    expect(kept).not.toMatch(/1234567|41112222|90002222|2222.3333/);
    expect((await status()).files).toMatchObject([{ name: '4242.csv' }]);
  });
});

it('shows no whole number that a file from the folder has in quotes', async () => {
  const card = '9000005780879999';
  const statement = Buffer.from(fixture('ca/bmo-bank.csv')).toString();
  expect(statement).toContain("'0000000000009999'");
  await watch();
  drop('bmo.csv', statement.replaceAll('0000000000009999', card));
  await settle();
  const preview = await call<ImportPreview>('GET', `/${(await imports())[0]?.id}`);
  expect(preview.columns[0]?.samples).toEqual([routeKey(card)]);
  const routes = preview.routes.map((route) => ({
    ...{ key: route.key, currency: route.currency, accountId: own['0001'] ?? '' },
  }));
  await confirm(preview.id, { routes });
  const { items } = await call<{ items: unknown[] }>('GET', `/${preview.id}/rows`);
  expect(items).not.toEqual([]);
  expect(JSON.stringify([preview, items, await imports(), await status()])).not.toContain(card);
});

describe('saving by itself', () => {
  /** An account that a file with this number was imported into, and read in a way that has a name. */
  async function teach() {
    const { id, routes } = await upload(month([['a', '2026-03-02', '-4.75', 'TINY KETTLE']]), null);
    const [{ key, currency } = { key: '', currency: null }] = routes;
    await confirm(id, { routes: [{ key, currency, accountId: own['0001'] }] });
    return commit(id, { profileName: 'My bank' });
  }
  const next = month([['b', '2026-03-09', '-9.00', 'COPPER KITE']]);

  it('happens to a file read in a way that the owner agreed to, for accounts known by number', async () => {
    await watch({ autoSave: true });
    dropFixture('rbc.csv');
    await settle();
    const [first] = await imports();
    // Nobody has agreed to anything yet.
    expect(first).toMatchObject({ status: 'preview' });
    await agree(first?.id ?? '');

    const text = readFileSync('fixtures/imports/ca/rbc.csv', 'utf8').split('\n');
    const later = text[2]?.replace('3/3/2026', '4/7/2026');
    drop('april.csv', [text[0], later, ''].join('\n'));
    const { changedAt } = await status();
    await settle();
    expect((await imports())[0]).toMatchObject({
      ...{ fileName: 'april.csv', status: 'committed', counts: { added: 1 } },
    });
    expect((await status()).changedAt).not.toBe(changedAt);
    expect(saved()).toBe(17);
  });

  it('does not happen unless the owner wants it', async () => {
    await teach();
    await watch();
    drop('next.ofx', next);
    await settle();
    expect(await imports()).toMatchObject([{ status: 'preview' }, { status: 'committed' }]);
    // Nor to one that waits since before.
    await watch({ autoSave: true });
    await settle();
    expect(await imports()).toMatchObject([{ status: 'preview' }, { status: 'committed' }]);
  });

  it('happens to a file that a saved way reads', async () => {
    await teach();
    await watch({ autoSave: true });
    drop('next.ofx', next);
    await settle();
    expect(await imports()).toMatchObject([{ status: 'committed' }, { status: 'committed' }]);
  });

  it('waits for the owner where a saved way finds another balance than theirs', async () => {
    await teach();
    const accountId = own['0001'] ?? '';
    const values = { accountId, date: '2026-03-31', balance: 5000, source: 'manual' } as const;
    db.insert(anchors).values(values).run();
    await watch({ autoSave: true });
    const rows = (id: string): Parameters<typeof statement>[0] => [
      [id, '2026-03-09', '-9.00', `COPPER KITE ${id}`],
    ];
    drop('other.ofx', statement(rows('b'), { account: '1234567-0001', balance: '50.01' }));
    await settle();
    expect((await imports())[0]).toMatchObject({ fileName: 'other.ofx', status: 'preview' });
    drop('same.ofx', statement(rows('c'), { account: '1234567-0001', balance: '50.00' }));
    await settle();
    expect((await imports())[0]).toMatchObject({ fileName: 'same.ofx', status: 'committed' });
  });

  describe('once the owner has saved an OFX file of the account by hand, without a name', () => {
    // At a bank that Open Fin knows, the owner is asked about it, and the answer is a saved way.
    beforeEach(() => void db.update(accounts).set({ institution: null }).run());
    const file = (id: string, day: string, account?: string) =>
      month([[id, `2026-03-${day}`, '-9.00', `COPPER KITE ${id}`]], account);
    /** Uploads a file and saves it, for the account that its number ends in. */
    async function byHand(text = file('a', '02'), options = {}) {
      const { id, routes } = await upload(text, null);
      await confirm(id, {
        routes: routes.map(({ key, currency }) => ({
          ...{ key, currency, accountId: own[key.slice(0, 4)] },
        })),
      });
      return commit(id, options);
    }
    const profiles = async () =>
      (await call<{ items: { id: string }[] }>('GET', '/profiles')).items;
    /** What became of a file that came into the folder just now. */
    async function arrive(name: string, text: string) {
      drop(name, text);
      await settle();
      const [last] = await imports();
      expect(last?.fileName).toBe(name);
      return last?.status;
    }

    it('happens to the next ones', async () => {
      await byHand();
      expect(await profiles()).toEqual([]);
      await watch({ autoSave: true });
      expect(await arrive('second.ofx', file('b', '09'))).toBe('committed');
      expect(await arrive('third.qfx', file('c', '16'))).toBe('committed');
      expect(saved()).toBe(3);
    });

    it('happens also when that one came from the folder', async () => {
      await watch({ autoSave: true });
      expect(await arrive('first.ofx', file('a', '02'))).toBe('preview');
      await agree((await imports())[0]?.id ?? '');
      expect(await arrive('second.ofx', file('b', '09'))).toBe('committed');
    });

    it('does not happen to an account of which only another kind of file was saved', async () => {
      await byHand();
      const importKeys = [routeKey('1234567-0002')];
      db.update(accounts)
        .set({ importKeys })
        .where(eq(accounts.id, own['0002'] ?? ''))
        .run();
      await watch({ autoSave: true });
      expect(await arrive('savings.ofx', file('b', '09', '1234567-0002'))).toBe('preview');
    });

    it('does not happen when that one was undone, and those saved by themselves say nothing', async () => {
      const { id } = await byHand();
      await watch({ autoSave: true });
      expect(await arrive('second.ofx', file('b', '09'))).toBe('committed');
      await undo(id);
      expect(await arrive('third.ofx', file('c', '16'))).toBe('preview');
    });

    it('does not happen after the owner forgot the way that the last one was read in', async () => {
      await byHand();
      await byHand(file('b', '09'), { profileName: 'My bank' });
      for (const { id } of await profiles())
        await call('DELETE', `/profiles/${id}`, undefined, 204);
      await watch({ autoSave: true });
      expect(await arrive('third.ofx', file('c', '16'))).toBe('preview');
      // Saving that one is agreeing again.
      await agree((await imports())[0]?.id ?? '');
      expect(await arrive('fourth.ofx', file('d', '23'))).toBe('committed');
    });

    it('does not happen after a plain one, when the owner forgot the way that read it', async () => {
      await byHand(file('a', '02'), { profileName: 'My bank' });
      await byHand(file('b', '09'));
      for (const { id } of await profiles())
        await call('DELETE', `/profiles/${id}`, undefined, 204);
      await watch({ autoSave: true });
      expect(await arrive('third.ofx', file('c', '16'))).toBe('preview');
    });

    it('does not happen to a file of another bank that has the same number', async () => {
      const at = (bank: string, text: string) =>
        text.replace('<ACCTID>', `<BANKID>${bank}<ACCTID>`);
      await byHand(at('000000001', file('a', '02')));
      await watch({ autoSave: true });
      expect(await arrive('other.ofx', at('000000002', file('b', '09')))).toBe('preview');
      expect(await arrive('same.ofx', at('000000001', file('c', '16')))).toBe('committed');
    });

    it('happens to a file of two accounts only when the owner saved one of each', async () => {
      const importKeys = [routeKey('1234567-0002')];
      const isSavings = eq(accounts.id, own['0002'] ?? '');
      db.update(accounts).set({ importKeys }).where(isSavings).run();
      const both = (id: string, day: string) =>
        file(id, day).replace('</OFX>', '') +
        file(`${id}2`, day, '1234567-0002').replace('<OFX>', '');
      await byHand();
      await watch({ autoSave: true });
      expect(await arrive('both.ofx', both('b', '09'))).toBe('preview');
      await agree((await imports())[0]?.id ?? '');
      expect(await arrive('next.ofx', both('c', '16'))).toBe('committed');
    });

    it('does not happen when the owner has another balance for the day than the bank', async () => {
      const withBalance = (id: string, day: string, balance: string) =>
        file(id, day).replace(
          '</STMTRS>',
          `<LEDGERBAL><BALAMT>${balance}<DTASOF>202603${day}</LEDGERBAL></STMTRS>`,
        );
      await byHand();
      const accountId = own['0001'] ?? '';
      for (const date of ['2026-03-09', '2026-03-16']) {
        db.insert(anchors).values({ accountId, date, balance: 5000, source: 'manual' }).run();
      }
      await watch({ autoSave: true });
      expect(await arrive('other.ofx', withBalance('b', '09', '50.01'))).toBe('preview');
      expect(await arrive('same.ofx', withBalance('c', '16', '50.00'))).toBe('committed');
    });

    it('happens although the records come to something else, which the import then says', async () => {
      await byHand();
      await watch({ autoSave: true });
      const text = file('b', '09').replace(
        '</STMTRS>',
        '<LEDGERBAL><BALAMT>50.00<DTASOF>20260309</LEDGERBAL></STMTRS>',
      );
      expect(await arrive('lags.ofx', text)).toBe('committed');
      const [last] = await imports();
      expect(await call('GET', `/${last?.id}`)).toMatchObject({
        gaps: [{ accountId: own['0001'], balance: 5000, ledger: -1800 }],
      });
    });

    it('does not happen when a row is far ahead', async () => {
      await byHand();
      await watch({ autoSave: true });
      const far = addDays(addMonths(today(), 12), 1);
      const text = month([['b', far, '-9.00', 'COPPER KITE b']]);
      expect(await arrive('far.ofx', text)).toBe('preview');
      const [last] = await imports();
      expect(await call('GET', `/${last?.id}`)).toMatchObject({ rowsFarAhead: 1 });
    });

    it('happens only to a file that is read as that one was', async () => {
      await byHand();
      const clear = await upload(file('b', '09'), null);
      expect(isClear(db, clear)).toBe(true);
      const ofx = { format: 'ofx', negate: false, idsUnstable: false, memoAsPayee: false } as const;
      expect(clear.mapping).toEqual(ofx);
      for (const mapping of [{ ...ofx, memoAsPayee: true }, simpleMapping()]) {
        expect(isClear(db, { ...clear, mapping })).toBe(false);
      }
    });
  });

  // Many banks have files like these, so what the last one was says nothing about the next.
  it.each(['TD Canada Trust', 'Puffin Credit Union', null])(
    'never happens to a file without names and numbers, nor is it given an account (%s)',
    async (institution) => {
      const accountId = addAccount(db, { name: 'Puffin', institution }).id;
      await watch({ autoSave: true });
      drop('first.csv', '04/01/2026,TINY KETTLE,4.75,,95.25\n04/02/2026,PAY,,20.00,115.25\n');
      await settle();
      const [first] = await imports();
      const seen = await call<ImportPreview>('GET', `/${first?.id}`);
      const routes = seen.routes.map(({ key, currency }) => ({ key, currency, accountId }));
      await confirm(seen.id, { routes });
      await commit(seen.id, { profileName: 'Mine' });
      expect(saved()).toBe(2);

      // One of the same bank, and one of a bank that has money in where this one has money out.
      for (const [name, text] of [
        ['second.csv', '04/05/2026,CAFE,4.75,,95.25\n04/06/2026,PAY,,20.00,115.25\n'],
        ['other.csv', '04/05/2026,CAFE,,4.75,95.25\n04/06/2026,PAY,20.00,,115.25\n'],
      ] as const) {
        drop(name, text);
        await settle();
        const [last] = await imports();
        expect(last).toMatchObject({ fileName: name, status: 'preview' });
        const next = await call<ImportPreview>('GET', `/${last?.id}`);
        expect(next.routes[0], name).not.toHaveProperty('accountId');
        expect(next.blockers[0]).toMatchObject({ about: 'account', reason: 'missing' });
      }
      expect(saved()).toBe(2);
    },
  );

  it('looks at everything that the page of an import would point out', async () => {
    await teach();
    const clear = await upload(next, null);
    expect(isClear(db, clear)).toBe(true);
    const { proposed, mapping } = clear;
    const category = { path: 'Fun', rows: 1, categoryId: null, create: false, canCreate: true };
    const open: ImportBlocker = {
      ...{ about: 'sign', reason: 'unproven', lines: [], rows: 1, waitsFor: [] },
    };
    const remarks: Partial<ImportPreview>[] = [
      ...[
        { blockers: [open] },
        { linesLeftOut: 1 },
        { newTags: ['a'] },
        { reusedIds: 1 },
        { notedRows: 1 },
        { slowRuleIds: ['a'] },
      ],
      ...[{ hasInvestments: true }, { balanceDisagrees: true }, { categories: [category] }],
      { balancesLeftOut: [{ accountId: own['0001'] ?? '', reason: 'left' }] },
      ...[{ proposed: { ...proposed, invalid: 1 } }, { proposed: { ...proposed, match: 1 } }],
      ...[{ mappingFrom: 'detected' as const }, { mappingFrom: 'owner' as const }],
      { mapping: simpleMapping({ hasHeader: false }) },
      { routes: clear.routes.map((route) => ({ ...route, accountId: own['0002'] ?? '' })) },
      { routes: clear.routes.map((route) => ({ ...route, accountId: null })) },
      { routes: clear.routes.map((route) => ({ ...route, key: '' })) },
    ];
    for (const remark of remarks) {
      expect(isClear(db, { ...clear, ...remark }), JSON.stringify(remark)).toBe(false);
    }
    const detected = { ...clear, mappingFrom: 'detected' as const, mapping };
    expect(isClear(db, { ...detected, bank: { name: 'Teal', isVerified: false } })).toBe(false);
    // Somebody checked this bank with real files.
    expect(isClear(db, { ...detected, bank: { name: 'Teal', isVerified: true } })).toBe(true);
    const known = { ...category, categoryId: own['0001'] ?? '' };
    expect(isClear(db, { ...clear, categories: [known] })).toBe(true);
    expect(isClear(db, { ...clear, mapping: simpleMapping() })).toBe(true);
  });

  const held: [string, () => Promise<unknown> | unknown, string][] = [
    [
      'of an account that no file filled before',
      () => {},
      month([['b', '2026-03-09', '-9.00', 'COPPER KITE']], '1234567-0002'),
    ],
    ['that names no account', () => {}, month([['b', '2026-03-09', '-9.00', 'KITE']], '')],
    ['with a row that cannot be read', () => {}, next.replace('-9.00', 'nine')],
    ['with investments', () => {}, next.replace('</OFX>', '<INVSTMTRS></INVSTMTRS></OFX>')],
    [
      'with a row that is only probably here already',
      () =>
        addTransaction(
          db,
          { accountId: own['0001'] ?? '', date: '2026-03-08', amount: -900 },
          'manual',
        ),
      next,
    ],
    [
      'read in a way that nobody saved',
      async () => {
        const { items } = await call<{ items: { id: string }[] }>('GET', '/profiles');
        for (const { id } of items) await call('DELETE', `/profiles/${id}`, undefined, 204);
      },
      next,
    ],
  ];
  it.each(held)('leaves a file %s to the owner', async (_, before, file) => {
    await teach();
    await before();
    await watch({ autoSave: true });
    drop('next.ofx', file);
    await settle();
    expect(await imports()).toMatchObject([{ status: 'preview' }, { status: 'committed' }]);
  });

  it('does not happen to a file with an id on two rows, where the ids of the bank count', async () => {
    db.update(accounts).set({ institution: null }).run();
    await teach();
    await watch({ autoSave: true });
    const file = (second: string) =>
      month([
        ['b', '2026-03-09', '-9.00', 'COPPER KITE'],
        [second, '2026-03-10', '-3.00', 'HOLLOW OAK'],
      ]);
    drop('twice.ofx', file('b'));
    await settle();
    expect(await imports()).toMatchObject([{ status: 'preview' }, { status: 'committed' }]);
    drop('once.ofx', file('c'));
    await settle();
    expect((await imports())[0]).toMatchObject({ fileName: 'once.ofx', status: 'committed' });
  });

  it('does not happen to an export of this app, which waits also when it is large', async () => {
    await watch({ autoSave: true });
    const response = await app.request('/api/transactions/export');
    drop('export.csv', `${await response.text()}${' '.repeat(maxFileBytes)}`);
    await settle();
    expect(await imports()).toMatchObject([{ status: 'preview', fileName: 'export.csv' }]);
  });

  it('does not happen to what waited when the backup was made, which is read again', async () => {
    await teach();
    await watch();
    drop('next.ofx', next);
    await settle();
    await watch({ autoSave: true });
    const [before] = await imports();
    leaveOutWaiting(db.$client);
    expect(await imports()).toMatchObject([{ status: 'failed' }, { status: 'committed' }]);
    await settle();
    const [after, ...others] = await imports();
    expect(after).toMatchObject({ status: 'preview', fileName: 'next.ofx' });
    expect(after?.id).not.toBe(before?.id);
    expect(others).toMatchObject([{ status: 'committed' }]);
  });

  it('never does so again with what the owner undid', async () => {
    await teach();
    await watch({ autoSave: true });
    drop('next.ofx', next);
    await settle();
    await undo((await imports())[0]?.id ?? '');
    utimesSync(join(path, 'next.ofx'), 1_000_000, 1_000_000);
    await settle();
    expect(await imports()).toMatchObject([
      ...[{ status: 'preview' }, { status: 'undone' }, { status: 'committed' }],
    ]);
  });

  it('does not happen once the owner stops watching, also while the file is read', async () => {
    await teach();
    await watch({ autoSave: true });
    drop('next.ofx', next);
    const stop = registerListener(
      'import.normalise',
      async () => void (await watch({ path: null, autoSave: true })),
      { name: 'test', phase: 'normalise' },
    );
    await settle();
    stop();
    expect(await imports()).toMatchObject([{ status: 'preview' }, { status: 'committed' }]);
  });

  /** A file of an account with this number or name, of which the owner has agreed to one before. */
  async function lookAt(account: string, change: (text: string) => string) {
    const file = (day: number) =>
      `Account,Date,Description,Tags,Amount\n${account},2026-03-0${day},SHOP,Old,-10.00\n${account},2026-03-1${day},CAFE,Old,-840.17\n`;
    const { id, routes } = await upload(file(1), null);
    const [{ key, currency } = { key: '', currency: null }] = routes;
    await confirm(id, { routes: [{ key, currency, accountId: own['0001'] }] });
    await commit(id, { profileName: 'My bank' });
    await watch({ autoSave: true });
    drop('next.csv', change(file(5)));
    await settle();
    return (await imports())[0]?.status;
  }
  it.each([
    ['is as before', '1234567-0001', (text: string) => text, 'committed'],
    ['only names its account', 'Chequing', (text: string) => text, 'preview'],
    ['has a new tag', '1234567-0001', (text: string) => text.replace('Old', 'New'), 'preview'],
    // It would be saved with -840.00, and once more when all of it is there.
    ['stops in an amount', '1234567-0001', (text: string) => text.slice(0, -4), 'preview'],
  ])('looks at a CSV file that %s', async (_, account, change, status) => {
    expect(await lookAt(account, change)).toBe(status);
  });
});

describe('moving imported files', () => {
  it('happens once they are imported, and never over another file', async () => {
    await watch({ moveDone: true });
    mkdirSync(join(path, 'Imported'));
    drop('Imported/rbc.csv', 'an older one');
    dropFixture('rbc.csv');
    drop('broken.ofx', 'not a statement');
    await settle();
    expect(readdirSync(path).sort()).toEqual(['Imported', 'broken.ofx', 'rbc.csv']);
    const [first] = await imports();
    await agree(first?.id ?? '');
    await look();
    expect(readdirSync(path).sort()).toEqual(['Imported', 'broken.ofx']);
    expect(readdirSync(join(path, 'Imported')).sort()).toEqual(['rbc (2).csv', 'rbc.csv']);
    expect(readFileSync(join(path, 'Imported/rbc.csv'), 'utf8')).toBe('an older one');
    expect(readFileSync(join(path, 'Imported/rbc (2).csv'))).toEqual(
      Buffer.from(fixture('ca/rbc.csv')),
    );
    expect(await imports()).toHaveLength(1);
  });

  it('takes the copies of an imported file along', async () => {
    await watch({ moveDone: true });
    dropFixture('rbc.csv');
    dropFixture('rbc.csv', 'same.csv');
    await settle();
    await agree((await imports())[0]?.id ?? '');
    await look();
    expect(readdirSync(join(path, 'Imported')).sort()).toEqual(['rbc.csv', 'same.csv']);
  });

  it('leaves a file that changed since, and says when it cannot be done', async () => {
    await watch({ moveDone: true });
    dropFixture('rbc.csv');
    await settle();
    const [first] = await imports();
    await agree(first?.id ?? '');
    writeFileSync(join(path, 'Imported'), 'in the way');
    await look();
    expect((await status()).files).toEqual([
      { name: 'rbc.csv', state: 'stuck', message: 'It is imported, but could not be moved.' },
    ]);
    rmSync(join(path, 'Imported'));
    drop('rbc.csv', 'Something else');
    await look();
    expect(readdirSync(path)).toEqual(['rbc.csv']);
  });

  it('leaves a file that changed while its import was saved', async () => {
    const { id, routes } = await upload(month([['a', '2026-03-02', '-4.75', 'KETTLE']]), null);
    await confirm(id, {
      routes: routes.map(({ key, currency }) => ({ key, currency, accountId: own['0001'] })),
    });
    await commit(id, { profileName: 'My bank' });
    await watch({ autoSave: true, moveDone: true });
    drop('next.ofx', month([['b', '2026-03-09', '-9.00', 'COPPER KITE']]));
    const stop = registerListener(
      'transactions.changed',
      () => drop('next.ofx', 'something the owner has put there since'),
      { name: 'test', phase: 'notify' },
    );
    await settle();
    stop();
    expect(await imports()).toMatchObject([{ status: 'committed' }, { status: 'committed' }]);
    expect(readdirSync(path)).toEqual(['next.ofx']);
  });

  it('leaves a file that took the place of an imported one and cannot be read', async () => {
    await watch();
    dropFixture('rbc.csv');
    await settle();
    await agree((await imports())[0]?.id ?? '');
    await watch({ moveDone: true });
    drop('rbc.csv', new Uint8Array(maxFileBytes + 1));
    await settle();
    await look();
    expect(readdirSync(path)).toEqual(['rbc.csv']);
    expect((await status()).files).toMatchObject([{ name: 'rbc.csv', state: 'failed' }]);
  });

  it('does not follow a link out of the folder', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'openfin-outside-'));
    try {
      await watch({ moveDone: true });
      symlinkSync(outside, join(path, 'Imported'));
      dropFixture('rbc.csv');
      await settle();
      await agree((await imports())[0]?.id ?? '');
      await look();
      expect(readdirSync(outside)).toEqual([]);
      expect((await status()).files).toMatchObject([{ state: 'stuck' }]);
    } finally {
      rmSync(outside, { recursive: true });
    }
  });
});

describe('the folder', () => {
  it('is none at first, and can be turned off again', async () => {
    expect(await status()).toEqual({
      ...{ path: null, autoSave: false, moveDone: false, error: null, files: [], changedAt: null },
    });
    await look();
    await watch();
    expect((await status()).path).toBe(path);
    await watch({ path: null });
    dropFixture('rbc.csv');
    await settle();
    expect(await imports()).toEqual([]);
  });

  it('starts with both choices off again after the owner stopped watching', async () => {
    const off = { autoSave: false, moveDone: false };
    await watch({ autoSave: true, moveDone: true });
    // Another choice can come in with it, or after it.
    expect(await watch({ path: null, autoSave: true, moveDone: true })).toMatchObject(off);
    expect(await status()).toMatchObject({ path: null, ...off });
    // An earlier version kept them.
    const value = { path: null, autoSave: true, moveDone: true };
    db.update(settings).set({ value }).where(eq(settings.key, 'imports.folder')).run();
    expect(await status()).toMatchObject({ path: null, ...off });
  });

  it('has to be there, with its whole path', async () => {
    const values = { autoSave: false, moveDone: false };
    const refusal = (path: string) => refused('PUT', '/folder', { ...values, path });
    expect((await refusal(join(path, 'nowhere'))).message).toBe('There is no folder at this path.');
    drop('file.csv', 'x');
    expect((await refusal(join(path, 'file.csv'))).code).toBe('no_folder');
    expect((await refusal(relative('.', path))).message).toContain('whole path');
    expect((await status()).path).toBeNull();
    // The home folder has a short name that everyone uses.
    expect((await watch({ path: '~' })).path).toBe(homedir());
  });

  it('is not the one where Open Fin keeps its own data', async () => {
    const data = join(path, 'data');
    mkdirSync(join(data, 'statements'), { recursive: true });
    symlinkSync(data, join(path, 'link'));
    const stored = openDatabase(join(data, 'openfin.db'));
    ({ app, db } = testApp({ db: stored }));
    for (const own of [data, `${data}/`, join(path, 'link')]) {
      const values = { autoSave: false, moveDone: false, path: own };
      expect((await refused('PUT', '/folder', values)).message, own).toBe(
        'Open Fin keeps its own data in this folder. Use one that is only for statements.',
      );
    }
    // A folder in it can be the only one that a container shares.
    await watch({ path: join(data, 'statements') });
    stored.$client.close();
  });

  it('that is gone for now can still be set up', async () => {
    await watch();
    rmSync(path, { recursive: true });
    await look();
    expect(await watch({ moveDone: true })).toMatchObject({
      ...{ path, moveDone: true, error: 'There is no folder at this path.' },
    });
  });

  it('is not read when it has far too many files', async () => {
    await watch();
    for (let index = 0; index <= maxFolderFiles; index++) drop(`${index}.csv`, 'x');
    await settle();
    expect(await status()).toMatchObject({ files: [], error: expect.stringContaining('500') });
    expect(await imports()).toEqual([]);
  });

  it('starts afresh when another one is chosen', async () => {
    await watch();
    drop('broken.ofx', 'not a statement');
    await settle();
    const other = mkdtempSync(join(tmpdir(), 'openfin-other-'));
    try {
      expect(await watch({ path: other })).toMatchObject({ path: other, files: [] });
    } finally {
      rmSync(other, { recursive: true });
    }
  });

  it('is left alone when the owner turns it off while a file is read', async () => {
    await watch();
    dropFixture('rbc.csv');
    dropFixture('rbc.qfx');
    await look();
    const other = mkdtempSync(join(tmpdir(), 'openfin-other-'));
    try {
      const looking = look();
      await watch({ path: other });
      await looking;
      expect(await status()).toMatchObject({ path: other, files: [], error: null });
      // At most the file that was read just then.
      expect((await imports()).length).toBeLessThan(2);
    } finally {
      rmSync(other, { recursive: true });
    }
  });

  it('stores nothing while nothing changes', async () => {
    await watch();
    dropFixture('rbc.csv');
    await settle();
    const before = db.select().from(settings).all();
    const total = () => db.get(sql`select total_changes()`);
    const changes = total();
    await settle();
    expect(total()).toEqual(changes);
    expect(db.select().from(settings).all()).toEqual(before);
  });

  it('reads files in the order they were made', async () => {
    await watch();
    drop('a.ofx', month([['a', '2026-03-02', '-4.75', 'TINY KETTLE']]));
    drop('b.ofx', month([['b', '2026-03-03', '-4.75', 'TINY KETTLE']]));
    utimesSync(join(path, 'a.ofx'), 2_000_000, 2_000_000);
    utimesSync(join(path, 'b.ofx'), 1_000_000, 1_000_000);
    await settle();
    expect((await imports()).map(({ fileName }) => fileName)).toEqual(['a.ofx', 'b.ofx']);
  });

  it('is looked at again and again, and after a failure too, until it is stopped', async () => {
    await watch();
    vi.useFakeTimers();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const looked = vi.fn(async () => {
      throw new Error('Broken');
    });
    const stop = startFolderWatch(async (work) => work(db), {
      look: looked,
      reach: async () => {},
    });
    await vi.advanceTimersByTimeAsync(16_000);
    expect(looked.mock.calls.length).toBeGreaterThanOrEqual(3);
    // The same failure is only worth one line.
    expect(log).toHaveBeenCalledTimes(1);
    stop();
    const { length } = looked.mock.calls;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(looked).toHaveBeenCalledTimes(length);
  });

  it('is never looked at twice at once', async () => {
    await watch();
    vi.useFakeTimers();
    let release = () => {};
    const looked = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
    const stop = startFolderWatch(async (work) => work(db), {
      look: looked,
      reach: async () => {},
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(looked).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(6000);
    expect(looked).toHaveBeenCalledTimes(2);
    stop();
  });

  it('takes the database that is in place at that moment, and not while it waits for a drive', async () => {
    await watch();
    vi.useFakeTimers();
    let answer = () => {};
    let inUse = 0;
    let current = db;
    const looked: unknown[] = [];
    const stop = startFolderWatch(
      async (work) => {
        inUse++;
        try {
          return await work(current);
        } finally {
          inUse--;
        }
      },
      {
        look: async (own) => void looked.push(own),
        reach: () => new Promise<void>((resolve) => (answer = resolve)),
      },
    );
    await vi.advanceTimersByTimeAsync(20_000);
    expect([inUse, looked.length]).toEqual([0, 0]);
    current = testApp().db;
    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(looked.length).toBe(1);
    expect(looked[0] === current).toBe(true);
    stop();
  });
});

it('knows an import by what it stored', async () => {
  await watch();
  dropFixture('rbc.csv');
  await settle();
  const [batch] = await imports();
  const row = db
    .select()
    .from(importBatches)
    .where(eq(importBatches.id, batch?.id ?? ''))
    .get();
  expect(row?.fileHash).toMatch(/^[0-9a-f]{64}$/);
});
