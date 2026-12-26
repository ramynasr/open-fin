import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  accounts,
  accountBalanceAnchors as anchors,
  categories,
  importBatches,
  payees,
  tags,
  transactionExternalIds,
  transactions,
} from '../../../db/schema/index.ts';
import { addDays, addMonths, today } from '../../../shared/dates.ts';
import type {
  ImportBatch,
  ImportPreview,
  ImportProfile,
  ImportRow,
} from '../../../shared/imports.ts';
import { named } from '../../../shared/names.ts';
import { saveAnchor, setOpeningBalance } from '../../lib/anchors.ts';
import { type HookEvents, registerListener } from '../../lib/hooks.ts';
import { accountBalance } from '../../lib/ledger.ts';
import { reassignPayee } from '../../lib/reassign.ts';
import { addAccount, addCategory, addPayee, testApp } from '../../lib/testing.ts';
import { createTransaction, setParts, updateTransactions } from '../../lib/transactions.ts';
import {
  bytes,
  fixture,
  importCalls,
  nothing,
  openIn,
  simpleMapping,
  statement,
} from './testing.ts';

let { app, db } = testApp();
let accountId: string;
beforeEach(() => {
  ({ app, db } = testApp());
  accountId = addAccount(db, { name: 'Everyday' }).id;
});

const {
  call,
  send,
  upload,
  rowsOf,
  planOf,
  commit,
  undo,
  confirm,
  importFile,
  refused,
  setUp,
  decide,
} = importCalls(() => ({ app, accountId }));

const all = () => db.select().from(transactions).orderBy(transactions.date).all();
const read = (id: string) =>
  db.select().from(transactions).where(eq(transactions.id, id)).get() ?? expect.fail('gone');
const add = (values: Partial<Parameters<typeof createTransaction>[1]>) =>
  createTransaction(db, { accountId, date: '2026-03-04', amount: -8417, ...values }, 'manual');
const header = 'Date,Description,Amount\n';

describe('a file with a header', () => {
  it('shows what will happen before anything is saved', async () => {
    const preview = await upload('signed.csv');
    expect(preview).toMatchObject({
      ...{ status: 'preview', fileName: 'signed.csv', accountIds: [accountId] },
      ...{ firstDate: '2026-03-02', lastDate: '2026-03-16', mappingFrom: 'detected' },
      ...{ importedBefore: null, newTags: [], linesLeftOut: 0, slowRuleIds: [] },
      // No balance says which way the oldest row went.
      blockers: [{ about: 'sign', reason: 'unproven', lines: [2], rows: 1, waitsFor: [] }],
      counts: { ...nothing, added: 7 },
      proposed: { new: 7, duplicate: 0, match: 0, deleted: 0, invalid: 0 },
      sums: [{ currency: 'CAD', moneyIn: 430_000, moneyOut: -22_127 }],
      balances: [{ accountId, date: '2026-03-16', balance: 507_873, kept: false }],
    });
    expect((await rowsOf(preview.id))[2]).toMatchObject({
      ...{ line: 4, date: '2026-03-05', amount: -475, description: 'TINY KETTLE CAFE #118' },
      ...{ payeeName: 'Tiny Kettle Cafe', proposal: 'new', action: 'add' },
      actions: ['add', 'skip'],
    });
    expect(all()).toEqual([]);
  });

  it('is saved as one import, with the balance of the file', async () => {
    setOpeningBalance(db, accountId, '2026-01-01', 12_345);
    const batch = await importFile('signed.csv');
    expect(batch).toMatchObject({ status: 'committed', counts: { ...nothing, added: 7 } });
    expect(all()).toHaveLength(7);
    expect(all()[1]).toMatchObject({
      ...{ amount: -8417, originalDescription: 'HOLLOW OAK GROCER 0042', status: 'cleared' },
      ...{ clearedAt: null, reviewed: false, manualFields: [], importBatchId: batch.id },
    });
    expect(accountBalance(db, accountId, '2026-03-16')).toBe(507_873);
    expect(db.select().from(anchors).where(eq(anchors.source, 'import')).get()).toMatchObject({
      includesPending: false,
    });
    expect(db.select().from(accounts).get()?.importedThrough).toBe('2026-03-16');
    // What was uploaded is not kept.
    expect(db.select().from(importBatches).get()?.preview).toBeNull();
  });

  it('adds nothing the second time, and only what is new from the next file', async () => {
    await importFile('signed.csv');
    const again = await upload('signed.csv');
    expect(again.counts).toEqual({ ...nothing, duplicate: 7 });
    expect(again.importedBefore).not.toBeNull();
    expect((await commit(again.id)).counts).toMatchObject({ added: 0 });
    expect(all()).toHaveLength(7);

    const later = await importFile('signed-later.csv');
    expect(later.counts).toEqual({ ...nothing, added: 3, duplicate: 2 });
    expect(accountBalance(db, accountId, '2026-03-23')).toBe(498_593);
    // Among them two equal ones of the same day.
    const same = all().filter(({ date, amount }) => date === '2026-03-05' && amount === -475);
    expect(same).toHaveLength(2);
  });

  it('does not bring back what the owner deleted, unless asked', async () => {
    await importFile('signed.csv');
    const cafe = all()[2]?.id ?? '';
    updateTransactions(db, [cafe], { deletedAt: '2026-04-01T00:00:00Z', notes: 'Mine' }, 'manual');
    const { id, proposed } = await upload('signed.csv');
    expect(proposed).toMatchObject({ duplicate: 6, deleted: 1 });
    const [row] = await rowsOf(id, '?proposal=deleted');
    expect(row).toMatchObject({ action: 'skip', actions: ['skip', 'add'], existing: { id: cafe } });

    await decide(id, { action: 'add', rows: { lines: [row?.line] } });
    expect((await commit(id)).counts).toMatchObject({ restored: 1, added: 0, duplicate: 6 });
    expect(read(cafe)).toMatchObject({ deletedAt: null, notes: 'Mine' });
    await undo(id);
    expect(read(cafe).deletedAt).toBe('2026-04-01T00:00:00Z');
  });

  it('keeps a balance the owner set for the same day', async () => {
    saveAnchor(db, { accountId, date: '2026-03-16', balance: 1, source: 'manual' });
    const { id, balances } = await upload('signed.csv');
    expect(balances).toMatchObject([{ kept: true }]);
    await commit(id);
    expect(accountBalance(db, accountId, '2026-03-16')).toBe(1);
  });
});

describe('statements with ids', () => {
  it('are recognised by them', async () => {
    const batch = await importFile('bank-sgml.ofx');
    expect(batch.counts).toMatchObject({ added: 4 });
    expect(accountBalance(db, accountId, '2026-03-31')).toBe(284_050);
    expect(db.select().from(transactionExternalIds).all()).toHaveLength(4);
    expect(all()[3]).toMatchObject({ checkNumber: '17', date: '2026-03-14' });
    expect(db.select().from(accounts).get()?.importedThrough).toBe('2026-03-31');
    expect((await importFile('bank-sgml.ofx')).counts).toEqual({ ...nothing, duplicate: 4 });
    expect(all()).toHaveLength(4);
  });

  it('go to the account that had the number before', async () => {
    const card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
    const { id, routes } = await upload('card-xml.qfx', null);
    expect(routes).toEqual([{ key: '4242#NCL', name: null, currency: 'CAD', rows: 2 }]);
    expect((await refused('POST', `/${id}/commit`, { expect: await planOf(id) })).code).toBe(
      'no_account',
    );
    const [route] = routes;
    const chosen = { key: route?.key, currency: route?.currency, accountId: card };
    await setUp(id, { routes: [chosen] });
    await commit(id);
    expect(accountBalance(db, card, '2026-04-30')).toBe(-31_209);

    // Also when the owner started from another account.
    const again = await upload('card-xml.qfx', accountId);
    expect(again).toMatchObject({ routes: [{ accountId: card }], counts: { duplicate: 2 } });
  });

  it('match the same period from another kind of file', async () => {
    const { id, routes } = await upload('two-accounts.csv', null);
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
    const chosen = routes.map(({ key, currency }) => ({
      ...{ key, currency, accountId: currency === 'CAD' ? accountId : dollars },
    }));
    await confirm(id, { routes: chosen });
    await commit(id);
    expect(all()).toHaveLength(5);

    const { counts } = await importFile('bank-sgml.ofx');
    // One row reads the same in both files. The other has another text, but the same day and amount.
    expect(counts).toEqual({ ...nothing, added: 2, matched: 1, duplicate: 1 });
    expect((await importFile('bank-sgml.ofx')).counts).toEqual({ ...nothing, duplicate: 4 });
  });

  it('leave investments out', async () => {
    const response = await send(
      bytes('<OFX><INVSTMTMSGSRSV1><INVSTMTTRNRS><INVSTMTRS></INVSTMTRS></OFX>'),
      'fund.ofx',
      accountId,
    );
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      error: { code: 'unreadable_file', message: expect.stringContaining('investments') },
    });
  });
});

describe('several accounts in one file', () => {
  it('are kept apart, with their currencies', async () => {
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
    const { id, routes, counts } = await upload('two-accounts.csv', null);
    expect(routes).toEqual([
      { key: '0001#OBO', name: 'Chequing', currency: 'CAD', rows: 3 },
      { key: '0002#OOD', name: 'Savings', currency: 'USD', rows: 2 },
    ]);
    expect(counts, 'no account is chosen yet').toEqual(nothing);
    const choose = (first: string | null, second: string | null) => [
      { key: '0001#OBO', currency: 'CAD', accountId: first },
      { key: '0002#OOD', currency: 'USD', accountId: second },
    ];
    const wrong = await refused('PUT', `/${id}/setup`, { routes: choose(accountId, accountId) });
    expect(wrong.code).toBe('other_currency');
    const setup = await confirm(id, { routes: choose(accountId, dollars) });
    expect(setup.sums).toEqual([
      { currency: 'CAD', moneyIn: 215_000, moneyOut: -30_475 },
      { currency: 'USD', moneyIn: 52, moneyOut: -1840 },
    ]);
    expect((await commit(id)).accountIds.toSorted()).toEqual([accountId, dollars].toSorted());
    expect(accountBalance(db, dollars, '2026-03-31')).toBe(-1788);

    const next = await upload('two-accounts.csv', null);
    expect(next).toMatchObject({ counts: { duplicate: 5 }, routes: [{ accountId }, {}] });
  });

  it('can be left out', async () => {
    const { id, routes } = await upload('two-accounts.csv', null);
    const chosen = routes.map(({ key, currency }, index) => ({
      ...{ key, currency, accountId: index === 0 ? accountId : null },
    }));
    await confirm(id, { routes: chosen });
    expect((await commit(id)).counts).toEqual({ ...nothing, added: 3 });
  });
});

describe('rows entered by hand', () => {
  it('are offered as a match, get the details of the bank and keep what the owner chose', async () => {
    const [food, payee] = [addCategory(db, 'Food').id, addPayee(db, 'Grocer').id];
    const mine = add({ categoryId: food, payeeId: payee, notes: 'For Friday', status: 'pending' });
    const { id, counts } = await upload('signed.csv');
    expect(counts).toEqual({ ...nothing, added: 6, matched: 1 });
    const [row] = await rowsOf(id, '?proposal=match');
    expect(row).toMatchObject({
      ...{ action: 'match', actions: ['match', 'add', 'skip'], rowNotes: [] },
      existing: { id: mine.id, date: '2026-03-04', payeeName: 'Grocer', byHand: true },
    });
    await commit(id);
    expect(all()).toHaveLength(7);
    const after = read(mine.id);
    expect(after).toMatchObject({
      // The bank had it a day before the owner's date, so it cannot be later than that.
      ...{ date: '2026-03-03', clearedAt: '2026-03-03', status: 'cleared' },
      ...{ categoryId: food, payeeId: payee, notes: 'For Friday', importBatchId: null },
      originalDescription: 'HOLLOW OAK GROCER 0042',
    });
    expect((await upload('signed.csv')).counts).toEqual({ ...nothing, duplicate: 7 });

    await undo(id);
    expect(all()).toHaveLength(1);
    expect(read(mine.id)).toEqual({ ...mine, updatedAt: expect.any(String) });
    expect((await upload('signed.csv')).counts).toMatchObject({ matched: 1, added: 6 });
  });

  it('count in the balance of the bank from the day it posted them', async () => {
    // Entered as cleared on the 15th; the bank only has it on the 19th.
    add({ date: '2026-03-15', amount: -6105 });
    await importFile('signed.csv');
    expect(accountBalance(db, accountId, '2026-03-16')).toBe(507_873);
    await importFile('signed-later.csv');
    expect(accountBalance(db, accountId, '2026-03-16'), 'still out on the 16th').toBe(501_768);
    expect(accountBalance(db, accountId, '2026-03-23')).toBe(498_593);
  });

  it('can be told apart from the row, or the row skipped', async () => {
    add({});
    const { id } = await upload('signed.csv');
    const proposal = { proposal: 'match', except: [] };
    const skip = await decide(id, {
      action: 'skip',
      rows: proposal,
    });
    expect(skip.counts).toEqual({ ...nothing, added: 6, skipped: 1 });
    await decide(id, { action: 'add', rows: proposal });
    const refusal = await refused('PATCH', `/${id}/rows`, {
      action: 'match',
      rows: { lines: [2] },
    });
    expect(refusal.code).toBe('not_possible');
    await commit(id);
    expect(all()).toHaveLength(8);
  });
});

describe('pending rows', () => {
  it('post later under another amount', async () => {
    await importFile('pending.csv');
    const [, meal, film] = all();
    expect(meal).toMatchObject({ status: 'pending', amount: -6000, clearedAt: null });
    const { id } = await upload('pending-posted.csv');
    const matches = await rowsOf(id, '?proposal=match');
    expect(matches.map(({ rowNotes }) => rowNotes)).toEqual([['amount_changed'], []]);
    expect((await commit(id)).counts).toEqual({ ...nothing, matched: 2, duplicate: 1 });
    expect(all()).toHaveLength(3);
    const posted = {
      status: 'cleared',
      date: '2026-05-05',
      clearedAt: '2026-05-07',
      amount: -7150,
    };
    expect(read(meal?.id ?? '')).toMatchObject(posted);
    for (const file of ['pending.csv', 'pending-posted.csv']) {
      expect((await upload(file)).counts, file).toEqual({ ...nothing, duplicate: 3 });
    }

    await undo(id);
    expect(read(meal?.id ?? '')).toEqual({ ...meal, updatedAt: expect.any(String) });
    expect(read(film?.id ?? '').status).toBe('pending');
  });

  it('are left to the owner when they are split', async () => {
    await importFile('pending.csv');
    const meal = all()[1]?.id ?? '';
    setParts(db, meal, [{ amount: -5000 }, { amount: -1000 }], 'manual');
    const { id } = await upload('pending-posted.csv');
    const [row] = await rowsOf(id, '?proposal=match');
    expect(row).toMatchObject({ rowNotes: ['split'], action: 'skip', actions: ['skip', 'add'] });
    await commit(id);
    expect(read(meal)).toMatchObject({ amount: -6000, status: 'pending' });
  });
});

describe('categories, tags and payees', () => {
  it('finds, chooses or adds the categories of a file', async () => {
    const food = addCategory(db, 'Food and drink').id;
    const groceries = addCategory(db, 'Groceries', { parentId: food }).id;
    const { id, categories: paths } = await upload('decimal-comma.csv');
    const found = { path: 'Food and drink > Groceries', categoryId: groceries, create: false };
    const missing = { path: 'Sorties > Cafés', categoryId: null, create: false, canCreate: true };
    expect(paths).toEqual([
      { ...found, rows: 1, canCreate: true },
      { ...missing, rows: 1 },
    ]);
    const choice = { path: missing.path, categoryId: null, create: true };
    await setUp(id, { categories: [choice] });
    expect((await rowsOf(id))[2]).toMatchObject({ newCategory: 'Sorties > Cafés' });
    await commit(id);
    const cafes = db.select().from(categories).where(eq(categories.name, 'Cafés')).get();
    const parent = db.select().from(categories).where(eq(categories.name, 'Sorties')).get();
    expect(cafes).toMatchObject({ kind: 'expense', parentId: parent?.id });
    expect(all().map((row) => row.categoryId)).toEqual([null, groceries, cafes?.id]);
    expect(all()[2]?.categorySource).toBe('import');
    await undo(id);
    expect(db.select().from(categories).all()).toHaveLength(2);
  });

  it('uses the usual category of a payee, and the payee an old one was merged into', async () => {
    const food = addCategory(db, 'Food').id;
    const grocer = db
      .insert(payees)
      .values({ ...named('Grocer'), defaultCategoryId: food })
      .returning()
      .get().id;
    const old = addPayee(db, 'Hollow Oak Grocer').id;
    reassignPayee(db, old, grocer);
    db.delete(payees).where(eq(payees.id, old)).run();
    await importFile('signed.csv');
    expect(all()[1]).toMatchObject({ payeeId: grocer, categoryId: food, categorySource: 'import' });
  });

  it('adds the tags of a file once', async () => {
    const file =
      'Date,Name,Tags,Amount\n2026-01-02,A,"Trip, Work",-1.00\n2026-01-03,B,trip,-2.00\n';
    const { id, newTags } = await upload(file);
    expect(newTags).toEqual(['Trip', 'Work']);
    await confirm(id);
    expect((await rowsOf(id))[1]?.tags).toEqual(['trip']);
    await commit(id);
    const tags = await db.query.tags.findMany();
    expect(tags.map(({ name }) => name)).toEqual(['Trip', 'Work']);
    await undo(id);
    expect(await db.query.tags.findMany()).toEqual([]);
  });

  it('finds names whatever the space between their words, also as they were stored before', async () => {
    const old = { name: 'Night  Out', nameKey: 'night  out' };
    db.insert(tags).values(old).run();
    db.insert(categories)
      .values({ ...old, kind: 'expense' })
      .run();
    const file =
      'Date,Name,Category,Tags,Amount\n2026-01-02,Big  Shop,Night Out,Night  out,-1.00\n2026-01-03,Big Shop,Night  Out,Night Out,-2.00\n';
    const { id, newTags, categories: paths } = await upload(file);
    expect(newTags).toEqual([]);
    expect(paths.map(({ categoryId }) => categoryId)).not.toContain(null);
    await confirm(id);
    await commit(id);
    const names = db.select({ name: payees.name }).from(payees).all();
    expect(names).toEqual([{ name: 'Big Shop' }]);
    expect(db.select().from(tags).all()).toHaveLength(1);
    expect(db.select().from(categories).all()).toHaveLength(1);
    expect(all().every(({ categoryId }) => categoryId)).toBe(true);
  });

  it('lets other features fill rows in, and tells them what was saved', async () => {
    const events: HookEvents['transactions.changed'][] = [];
    const food = addCategory(db, 'Food').id;
    const stops = [
      registerListener(
        'import.normalise',
        ({ drafts }) => {
          for (const draft of drafts) {
            if (!draft.originalDescription?.startsWith('TINY')) continue;
            Object.assign(draft, { payeeName: 'Kettle', categoryId: food, reviewed: true });
            draft.categorySource = 'rule';
          }
        },
        { name: 'test', phase: 'rules' },
      ),
      registerListener('transactions.changed', (event) => void events.push(event), {
        ...{ name: 'test', phase: 'notify' },
      }),
    ];
    const { id } = await importFile('signed.csv');
    const ids = all().map((row) => row.id);
    await undo(id);
    for (const stop of stops) stop();
    expect(events.map(({ source, transactionIds }) => [source, transactionIds.toSorted()])).toEqual(
      [
        ['import', ids.toSorted()],
        ['import', ids.toSorted()],
      ],
    );
  });
});

describe('the mapping', () => {
  it('can be corrected, and has to be when something is only a guess', async () => {
    const file = `${header}01/02/2026,A,-1.00\n03/04/2026,B,-2.00\n`;
    const preview = await upload(file);
    expect(openIn(preview)).toEqual(['dateOrder unproven', 'sign unproven']);
    expect(
      (await refused('POST', `/${preview.id}/commit`, { expect: await planOf(preview.id) })).code,
    ).toBe('open_questions');
    const mapping = simpleMapping({ dateOrder: 'DMY', negate: true });
    const next = await confirm(preview.id, { mapping });
    expect(next).toMatchObject({ blockers: [], mappingFrom: 'owner', firstDate: '2026-02-01' });
    await commit(preview.id);
    expect(all().map(({ date, amount }) => [date, amount])).toEqual([
      ['2026-02-01', 100],
      ['2026-04-03', 200],
    ]);
  });

  it('is remembered for files like it', async () => {
    const mapping = simpleMapping({ balance: 3, memoAsPayee: true, memo: [1], payee: [] });
    const { id } = await upload('signed.csv');
    await setUp(id, { mapping });
    await commit(id, { profileName: 'My bank' });
    // The account is suggested, as the file does not name it.
    const { id: later, routes } = await upload('signed-later.csv', null);
    expect(routes).toMatchObject([{ suggestedId: accountId }]);
    const next = await setUp(later, { routes: [{ key: '', currency: null, accountId }] });
    expect(next).toMatchObject({
      ...{ mappingFrom: 'profile', profileName: 'My bank', mapping },
      ...{ accountIds: [accountId], counts: { added: 3, duplicate: 2 } },
    });
    await commit(next.id, { profileName: 'Everyday file' });
    const { items } = await call<{ items: ImportProfile[] }>('GET', '/profiles');
    expect(items).toMatchObject([{ name: 'Everyday file', accountId, mapping }]);
    await call('DELETE', `/profiles/${items[0]?.id}`, undefined, 204);
    expect((await upload('signed-later.csv')).mappingFrom).toBe('detected');
  });

  it('belongs to an account, so another one with the same header keeps its own', async () => {
    const card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
    const file = `${header}2026-01-02,A,1.00\n2026-01-03,B,2.00\n`;
    const { id, mapping } = await upload(file, card);
    expect(mapping).toMatchObject({ negate: true });
    await confirm(id);
    await commit(id, { profileName: 'Card' });
    expect(await upload(file, card)).toMatchObject({ mappingFrom: 'profile', blockers: [] });
    const other = await upload(file);
    expect([other.mappingFrom, openIn(other)]).toEqual(['detected', ['sign unproven']]);
  });

  it('is only saved for an account that the owner was asked about', async () => {
    const card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
    const profiles = async () =>
      (await call<{ items: ImportProfile[] }>('GET', '/profiles')).items.map(({ name }) => name);
    // The balance proves it in an account that holds money, and not on a card.
    const file = [
      ...['Date,Name,Debit,Credit,Balance', '2026-01-02,A,5.00,,95.00'],
      ...['2026-01-03,B,,7.00,102.00', '2026-01-04,C,1.00,,101.00', ''],
    ].join('\n');
    await importFile(file, card);
    expect(await profiles()).toEqual(['Card']);
    const { id, blockers } = await upload(file);
    expect(blockers).toEqual([]);
    await commit(id);
    expect(await profiles()).toEqual(['Card']);
  });

  it('for several accounts stays apart from the one of a single account', async () => {
    const other = addAccount(db, { name: 'Other' }).id;
    const file = (...keys: string[]) =>
      ['Account Number,Date,What,Kind,Amount', ...keys.map((key) => `${key},2026-01-13,A,B,-1.00`)]
        .join('\n')
        .concat('\n');
    const first = await upload(file('00-1', '00-2'), null);
    const routes = first.routes.map(({ key, currency }, index) => ({
      ...{ key, currency, accountId: index === 0 ? accountId : other },
    }));
    const mapping = { ...first.mapping, payee: [3] };
    await confirm(first.id, { routes, mapping });
    await commit(first.id);
    for (const key of ['00-1', '00-2']) {
      const { id, mapping } = await upload(file(key), null);
      await confirm(id, { mapping: { ...mapping, payee: [2] } });
      await commit(id);
    }
    expect(await upload(file('00-1', '00-2'), null)).toMatchObject({ mapping, blockers: [] });
    expect(await upload(file('00-2'), null)).toMatchObject({ mapping: { payee: [2] } });
  });

  it('shows rows that cannot be read and leaves them out', async () => {
    const { id, counts } = await upload(
      `${header}2026-01-02,A,-1.00\n2026-01-03,B,oops\n2026-01-04,C,-1.00\n`,
    );
    expect(counts).toEqual({ ...nothing, added: 2, invalid: 1 });
    expect(await rowsOf(id, '?proposal=invalid')).toMatchObject([
      { line: 3, description: 'B', problem: 'amount', actions: ['skip'], action: 'skip' },
    ]);
  });

  it('must fit the file', async () => {
    const { id } = await upload('signed.csv');
    const mapping = simpleMapping({ date: 9 });
    expect((await refused('PUT', `/${id}/setup`, { mapping })).code).toBe('no_such_column');
    const ofx = { format: 'ofx', negate: true, idsUnstable: false, memoAsPayee: false };
    expect((await refused('PUT', `/${id}/setup`, { mapping: ofx })).code).toBe('other_format');
  });
});

describe('the list and the pages', () => {
  it('lists imports, latest first, without those thrown away', async () => {
    const first = await importFile('signed.csv');
    const waiting = await upload('signed-later.csv');
    const gone = await upload('pending.csv');
    await call('DELETE', `/${gone.id}`, undefined, 204);
    const { items, nextCursor } = await call<{ items: ImportBatch[]; nextCursor: string }>(
      'GET',
      '?limit=1',
    );
    expect(items).toMatchObject([{ id: waiting.id, status: 'preview', accountIds: [accountId] }]);
    const rest = await call<{ items: ImportBatch[] }>('GET', `?limit=5&cursor=${nextCursor}`);
    expect(rest).toMatchObject({ items: [{ id: first.id }], nextCursor: null });
    expect((await refused('DELETE', `/${first.id}`)).code).toBe('not_waiting');
    await call('GET', `/${gone.id}`, undefined, 404);
  });

  it('gives the rows page by page', async () => {
    const { id } = await upload('signed.csv');
    const page = (query: string) =>
      call<{ items: ImportRow[]; nextCursor: number | null }>('GET', `/${id}/rows${query}`);
    const first = await page('?limit=5');
    expect(first.items.map(({ line }) => line)).toEqual([2, 3, 4, 5, 6]);
    const last = await page(`?limit=5&cursor=${first.nextCursor}`);
    expect(last).toMatchObject({ items: [{ line: 7 }, { line: 8 }], nextCursor: null });
  });

  it('names the plan that a page of rows is of, whichever rows it has', async () => {
    const { id, plan } = await upload('signed.csv');
    const planFor = async (query: string) =>
      (await call<{ plan: string }>('GET', `/${id}/rows${query}`)).plan;
    expect([await planFor(''), await planFor('?proposal=match&limit=1')]).toEqual([plan, plan]);
    const { plan: next } = await decide(id, { action: 'skip', rows: { lines: [2] } });
    expect(next).not.toBe(plan);
    expect(await planFor('?cursor=3')).toBe(next);
  });

  it('saves all or nothing', async () => {
    const { id } = await upload('signed.csv');
    await confirm(id);
    const silent = vi.spyOn(console, 'error').mockImplementation(() => {});
    db.run(
      "create trigger stop before insert on transactions when new.amount = -9640 begin select raise(abort, 'no'); end",
    );
    await call('POST', `/${id}/commit`, { expect: await planOf(id) }, 500);
    silent.mockRestore();
    expect(all()).toEqual([]);
    expect(db.select().from(payees).all()).toEqual([]);
    expect(await call<ImportPreview>('GET', `/${id}`)).toMatchObject({ status: 'preview' });
  });

  it('refuses files that are too large, empty or not a file', async () => {
    const large = await send(new Uint8Array(10 * 1024 * 1024 + 200_000), 'big.csv', accountId);
    expect(large.status).toBe(413);
    expect(await large.json()).toMatchObject({ error: { code: 'file_too_large' } });
    expect((await send(bytes(''), 'empty.csv', accountId)).status).toBe(422);
    const response = await app.request('/api/imports', { method: 'POST', body: new FormData() });
    expect(response.status).toBe(400);
    expect((await send(fixture('signed.csv'), 'a.csv', crypto.randomUUID())).status).toBe(404);
    const named = await send(fixture('signed.csv'), '../../etc/\u0007pass.csv', accountId);
    expect(await named.json()).toMatchObject({ fileName: 'pass.csv' });
  });
});

describe('what the page says before the import', () => {
  const balanceOf = async (id: string) =>
    (await call<ImportPreview>('GET', `/${id}`)).balances.map(({ balance, ledger }) => [
      balance,
      ledger,
    ]);

  it('has what the records come to with the new rows, next to the balance of the file', async () => {
    const first = await upload('signed.csv');
    // Nothing is known of the account yet, so there is nothing to compare with.
    expect(await balanceOf(first.id)).toEqual([[507_873, null]]);
    await commit(first.id);
    const next = await upload('signed-later.csv');
    expect(await balanceOf(next.id)).toEqual([[498_593, 498_593]]);
    // A row that is left out is missing in the records then.
    await decide(next.id, { action: 'skip', rows: { lines: [6] } });
    expect(await balanceOf(next.id)).toEqual([[498_593, 501_293]]);

    const other = await upload('debit-credit-day-first.csv');
    expect(await balanceOf(other.id)).toEqual([[151_185, 507_873 + 101_185]]);
  });

  it('compares with what was posted, also of a match that the bank changes', async () => {
    setOpeningBalance(db, accountId, '2026-03-01', 10_000);
    add({ date: '2026-03-02', amount: -1000, status: 'pending' });
    const file = `Date,Description,Amount,Balance\n2026-03-01,ALPHA MART,-5.00,95.00\n2026-03-05,BETA CAFE,-10.00,85.00\n`;
    const { id, proposed } = await upload(file);
    expect(proposed).toMatchObject({ new: 1, match: 1 });
    expect(await balanceOf(id)).toEqual([[8500, 8500]]);
    // As another purchase, the pending one is still not posted.
    await decide(id, { action: 'add', rows: { lines: [3] } });
    expect(await balanceOf(id)).toEqual([[8500, 8500]]);
    await commit(id);
    expect(accountBalance(db, accountId, '2026-03-05')).toBe(7500);
  });

  it('finds a row that was left out before in the same balance of the bank', async () => {
    const file = `Date,Description,Amount,Balance\n2026-03-04,ALPHA MART,-5.00,140.00\n2026-03-05,BETA CAFE,-40.00,100.00\n`;
    const { id } = await upload(file);
    await decide(id, { action: 'skip', rows: { lines: [3] } });
    await commit(id);
    const { id: later, proposed } = await upload(file);
    expect(proposed).toMatchObject({ duplicate: 1, new: 1 });
    expect(await balanceOf(later)).toEqual([[10_000, 10_000]]);
    expect(await commit(later)).toMatchObject({ gaps: [] });
    expect(accountBalance(db, accountId, '2026-03-05')).toBe(10_000);
  });

  describe('when a row was left out before, and the next file goes on after its day', () => {
    const lines = (...rows: string[]) =>
      ['Date,Description,Amount,Balance', ...rows, ''].join('\n');
    const first = ['2026-03-04,ALPHA MART,-5.00,140.00', '2026-03-05,BETA CAFE,-40.00,100.00'];
    beforeEach(async () => {
      const { id } = await upload(lines(...first));
      await decide(id, { action: 'skip', rows: { lines: [3] } });
      await commit(id);
    });

    it('finds the row in the balance of the bank for that day', async () => {
      const { id, proposed } = await upload(lines(...first, '2026-03-07,GAMMA GYM,-10.00,90.00'));
      expect(proposed).toMatchObject({ duplicate: 1, new: 2 });
      expect(await balanceOf(id)).toEqual([[9000, 9000]]);
      expect(await commit(id)).toMatchObject({ gaps: [] });
      expect(accountBalance(db, accountId, '2026-03-05')).toBe(10_000);
      expect(accountBalance(db, accountId, '2026-03-07')).toBe(9000);
    });

    it('does so in a file that only has the last balance', async () => {
      const rows: Parameters<typeof statement>[0] = [
        ['K1', '2026-03-05', '-40.00', 'BETA CAFE'],
        ['K2', '2026-03-07', '-10.00', 'GAMMA GYM'],
      ];
      const { id } = await upload(statement(rows, { balance: '90.00' }));
      expect(await balanceOf(id)).toEqual([[9000, 9000]]);
    });

    it('still shows what is missing after that day', async () => {
      const further = lines(
        ...first,
        '2026-03-07,GAMMA GYM,-10.00,90.00',
        '2026-03-08,DELTA DELI,-3.00,87.00',
      );
      const { id } = await upload(further);
      await decide(id, { action: 'skip', rows: { lines: [4] } });
      expect(await balanceOf(id)).toEqual([[8700, 9700]]);
    });

    it('still counts the row on top of a balance from before it posted', async () => {
      const rows: Parameters<typeof statement>[0] = [
        ['K1', '2026-03-05', '-40.00', 'BETA CAFE'],
        ['K2', '2026-03-07', '-10.00', 'GAMMA GYM'],
      ];
      const { id } = await upload(statement(rows, { balance: '50.00' }));
      expect(await balanceOf(id)).toEqual([[5000, 5000]]);
      // Neither balance explains this one.
      const { id: other } = await upload(statement(rows, { balance: '45.00' }));
      expect(await balanceOf(other)).toEqual([[4500, 5000]]);
    });

    it('leaves out the rows of another account in the same file', async () => {
      const other = addAccount(db, { name: 'Other' }).id;
      const mine: Parameters<typeof statement>[0] = [
        ['K1', '2026-03-05', '-40.00', 'BETA CAFE'],
        ['K2', '2026-03-07', '-10.00', 'GAMMA GYM'],
      ];
      const theirs = statement([['K3', '2026-03-07', '-3.00', 'DELTA DELI']], { account: '00-2' });
      const both = `${statement(mine, { balance: '90.00' })}${theirs}`.replace('</OFX><OFX>', '');
      const { id, routes } = await upload(both, null);
      const chosen = routes.map(({ key, currency }, index) => ({
        ...{ key, currency, accountId: index === 0 ? accountId : other },
      }));
      await setUp(id, { routes: chosen });
      expect(await balanceOf(id)).toEqual([[9000, 9000]]);
    });

    it('leaves out a row that is still pending', async () => {
      const rows = [...first, '2026-03-07,GAMMA GYM,-10.00,90.00'].map((row) => `${row},Posted`);
      const pending = '2026-03-07,DELTA DELI,-3.00,,Pending';
      const names = 'Date,Description,Amount,Balance,Status';
      const { id } = await upload([names, ...rows, pending, ''].join('\n'));
      expect((await rowsOf(id)).map(({ pending }) => pending)).toEqual([false, false, false, true]);
      expect(await balanceOf(id)).toEqual([[9000, 9000]]);
    });
  });

  describe('when a balance of the bank is known for the last day', () => {
    const lines = (...rows: string[]) =>
      ['Date,Description,Amount,Balance', ...rows, ''].join('\n');
    const alpha = '2026-03-05,ALPHA MART,-5.00,100.00';
    const later = lines(alpha, '2026-03-05,BETA CAFE,-40.00,60.00');
    const before = '2026-03-02,DELTA DELI,-1.00,105.00';
    beforeEach(async () => void (await importFile(lines(before, alpha))));

    it('counts the new rows of that day on top of it', async () => {
      const { id } = await upload(later);
      expect(await balanceOf(id)).toEqual([[6000, 6000]]);
      await decide(id, { action: 'skip', rows: { lines: [3] } });
      expect(await balanceOf(id)).toEqual([[6000, 10_000]]);
      const further = later.replace(/\n$/, '\n2026-03-07,GAMMA GYM,-10.00,50.00\n');
      expect(await balanceOf((await upload(further)).id)).toEqual([[5000, 5000]]);
    });

    it('counts one that was pending then, whatever its day is', async () => {
      add({ date: '2026-03-03', amount: -1000, status: 'pending' });
      const posted = lines('2026-03-04,BETA CAFE,-10.00,95.00', alpha.replace('100.00', '90.00'));
      const { id, proposed } = await upload(posted);
      expect(proposed).toMatchObject({ match: 1, duplicate: 1 });
      expect(await balanceOf(id)).toEqual([[9000, 9000]]);
    });

    it('counts one that the owner had entered and the bank has only now', async () => {
      add({ date: '2026-03-05', amount: -4000 });
      const { id, proposed } = await upload(later);
      expect(proposed).toMatchObject({ match: 1, duplicate: 1 });
      expect(await balanceOf(id)).toEqual([[6000, 6000]]);
    });

    it('does not count one again that is brought back, as the bank had it', async () => {
      updateTransactions(db, [all()[1]?.id ?? ''], { deletedAt: '2026-04-01T00:00:00Z' }, 'manual');
      const { id } = await upload(later);
      await decide(id, { action: 'add', rows: { lines: [2] } });
      expect((await call<ImportPreview>('GET', `/${id}`)).counts).toMatchObject({ restored: 1 });
      expect(await balanceOf(id)).toEqual([[6000, 6000]]);
    });

    it('leaves one that the owner entered as it is', async () => {
      saveAnchor(db, { accountId, date: '2026-03-05', balance: 10_000, source: 'manual' });
      expect(await balanceOf((await upload(later)).id)).toEqual([[6000, 10_000]]);
    });

    it('keeps the difference to show it after the import too', async () => {
      const { id } = await upload(
        lines('2026-03-07,BETA CAFE,-40.00,50.00', '2026-03-08,GAMMA GYM,-10.00,40.00'),
      );
      const gap = { accountId, date: '2026-03-08', balance: 4000, ledger: 5000 };
      expect(await commit(id)).toMatchObject({ gaps: [gap] });
      expect(await call('GET', `/${id}`)).toMatchObject({ gaps: [gap] });
      const { id: next } = await upload(
        lines('2026-03-09,DELTA DELI,-1.00,39.00', '2026-03-10,ALPHA MART,-1.00,38.00'),
      );
      expect(await commit(next)).toMatchObject({ gaps: [] });
      expect(await undo(id).then(() => call('GET', `/${id}`))).toMatchObject({ gaps: [] });
    });
  });

  it('says how many lines the file has, and refuses to skip them all', async () => {
    const { id, fileLines, mapping } = await upload('signed.csv');
    expect(fileLines).toBe(8);
    expect(await refused('PUT', `/${id}/setup`, { mapping: { ...mapping, skipRows: 8 } })).toEqual({
      code: 'too_many_skipped',
      message: 'The file has only 8 lines, so not all of these can be skipped',
    });
    await setUp(id, { mapping: { ...mapping, skipRows: 7 } });
    const { fileLines: none } = await upload('bank-sgml.ofx');
    expect(none).toBeNull();
  });

  it('speaks of a line once: as left out, or in a question', async () => {
    const { id, mapping } = await upload('signed.csv');
    const skipped = await setUp(id, { mapping: { ...mapping, skipRows: 2 } });
    const about = { about: 'rows', reason: 'unread' } as const;
    expect(skipped.blockers).toContainEqual({ ...about, lines: [2, 3], rows: 2, waitsFor: [] });
    expect(skipped.linesLeftOut).toBe(0);
    const settled = await setUp(id, { answers: [about] });
    expect(openIn(settled)).not.toContain('rows unread');
    expect(settled.linesLeftOut).toBe(2);

    // The question is about the first of these, and nothing else tells of the total.
    const both = `${header}2026-03-02,ALPHA MART,-5.00\nsoon 5,BETA CAFE,-6.00\n,Total,-11.00\n2026-03-04,GAMMA GYM,-7.00\n`;
    const mixed = await upload(both);
    expect(mixed.blockers).toContainEqual({ ...about, lines: [3], rows: 1, waitsFor: [] });
    expect(mixed.linesLeftOut).toBe(1);

    const undated = await setUp(id, { mapping: { ...mapping, date: null } });
    expect(openIn(undated)).toContain('date missing');
    expect(undated.linesLeftOut).toBe(0);
  });

  it('names the account it was started from, while that is there', async () => {
    // One account alone would take the import along.
    const { id, startAccountId } = await upload('two-accounts.csv');
    expect(startAccountId).toBe(accountId);
    db.delete(accounts).run();
    expect(await call<ImportPreview>('GET', `/${id}`)).toMatchObject({ startAccountId: null });
  });
});

describe('a day far ahead', () => {
  const near = addDays(today(), -3);
  const far = addDays(addMonths(today(), 12), 1);
  const file = `${header}${near},ALPHA MART,-5.00\n${addMonths(today(), 12)},BETA CAFE,-6.00\n${far},GAMMA GYM,-7.00\n`;

  it('gets a remark, as it is probably a mistake', async () => {
    const { id, rowsFarAhead, notedRows } = await upload(file);
    expect([rowsFarAhead, notedRows]).toEqual([1, 1]);
    expect((await rowsOf(id)).map(({ rowNotes }) => rowNotes)).toEqual([[], [], ['far_ahead']]);
    const { rowsFarAhead: left } = await decide(id, { action: 'skip', rows: { lines: [4] } });
    expect(left).toBe(0);
    await decide(id, { action: 'add', rows: { lines: [4] } });
    await commit(id);
    // It is here now, and the owner has seen it.
    expect(await upload(file)).toMatchObject({ rowsFarAhead: 0, notedRows: 0 });
  });

  it('does not count in the days of an import that leaves it out', async () => {
    const { id } = await upload(`${header}${near},ALPHA MART,-5.00\n${far},GAMMA GYM,-7.00\n`);
    await decide(id, { action: 'skip', rows: { lines: [3] } });
    expect(await commit(id)).toMatchObject({ firstDate: near, lastDate: near });
    expect(db.select().from(accounts).get()?.importedThrough).toBe(near);
  });

  it('is not needed for an import that adds nothing to have its days', async () => {
    await importFile('signed.csv');
    const again = await importFile('signed.csv');
    expect(again).toMatchObject({ firstDate: '2026-03-02', lastDate: '2026-03-16' });
    expect(await importFile('signed-later.csv')).toMatchObject({ firstDate: '2026-03-19' });
  });
});

it('says what tells a saved way apart that the owner gave no name', async () => {
  const ways = async () =>
    (await call<{ items: ImportProfile[] }>('GET', '/profiles')).items.map(({ name, unnamed }) => [
      name,
      unnamed?.fileName,
    ]);
  await importFile('signed.csv');
  await importFile('pending.csv');
  expect((await ways()).sort()).toEqual([
    ['Everyday', 'pending.csv'],
    ['Everyday', 'signed.csv'],
  ]);
  const { items } = await call<{ items: ImportProfile[] }>('GET', '/profiles');
  expect(Date.parse(items[0]?.unnamed?.savedAt ?? '')).not.toBeNaN();
  const { id } = await upload('signed-later.csv');
  await commit(id, { profileName: 'Everyday download' });
  expect((await ways()).sort()).toEqual([
    ['Everyday download', undefined],
    ['Everyday', 'pending.csv'],
  ]);
});
