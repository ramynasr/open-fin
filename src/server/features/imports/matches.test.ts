import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  accounts,
  importBatches,
  importTombstones,
  rules,
  tags,
  transactionExternalIds,
  transactions,
  transactionTags,
  transfers,
} from '../../../db/schema/index.ts';
import type { ImportPreview, ImportRow, SavedImport } from '../../../shared/imports.ts';
import type { RuleActions } from '../../../shared/rules.ts';
import { saveAnchor } from '../../lib/anchors.ts';
import { registerListener } from '../../lib/hooks.ts';
import { addAccount, addCategory, addTag, testApp } from '../../lib/testing.ts';
import { createTransaction, setParts, updateTransactions } from '../../lib/transactions.ts';
import { createRule } from '../rules/service.ts';
import { contentKey } from './dedupe.ts';
import { importCalls, statement } from './testing.ts';

let { app, db } = testApp();
let accountId: string;
let other: string;
beforeEach(() => {
  ({ app, db } = testApp());
  accountId = addAccount(db, { name: 'Everyday' }).id;
  other = addAccount(db, { name: 'Other' }).id;
});
const { call, upload, commit, undo, confirm, importFile, setUp, rowsOf, planOf, decide } =
  importCalls(() => ({ app, accountId }));

const read = (id: string) => ({
  ...(db.select().from(transactions).where(eq(transactions.id, id)).get() ?? expect.fail('gone')),
  tagIds: db
    .select()
    .from(transactionTags)
    .where(eq(transactionTags.transactionId, id))
    .all()
    .map(({ tagId }) => tagId),
});
const find = (text: string) =>
  db.select().from(transactions).where(eq(transactions.originalDescription, text)).get()?.id ??
  expect.fail(`no ${text}`);
const add = (values: Partial<Parameters<typeof createTransaction>[1]>) =>
  createTransaction(db, { accountId, date: '2026-03-03', amount: -1000, ...values }, 'manual').id;
const link = (outTransactionId: string, inTransactionId: string) =>
  db.insert(transfers).values({ outTransactionId, inTransactionId }).run();

describe('a match', () => {
  const posted = (day: string) => statement([['P1', day, '-10.00', 'ALPHA MART']]);

  it('moves the day to that of the bank, except where a transfer has the same one', async () => {
    const day = '2026-03-02';
    const [plain, whole, split] = [add({}), add({ amount: -1100 }), add({ amount: -1200 })];
    const [part] = [
      setParts(db, split, [{ amount: -200 }, { amount: -1000 }], 'manual'),
      db.select().from(transactions).where(eq(transactions.parentId, split)).all(),
    ][1] as { id: string; amount: number }[];
    link(whole, add({ accountId: other, amount: 1100 }));
    link(part?.id ?? '', add({ accountId: other, amount: -(part?.amount ?? 0) }));
    const rows = [1000, 1100, 1200].map(
      (cents, index) => [`P${index}`, day, `-${cents / 100}.00`, `SHOP ${index}`] as const,
    );
    const batch = await importFile(statement(rows.map((row) => [...row])));
    expect(batch.counts).toMatchObject({ matched: 3 });
    expect([plain, whole, split].map((id) => read(id).date)).toEqual([
      ...[day, '2026-03-03', '2026-03-03'],
    ]);
  });

  it('is not offered for a pending side of a transfer whose amount changed', async () => {
    const mine = add({ status: 'pending', originalDescription: 'ALPHA MART' });
    link(mine, add({ accountId: other, amount: 1000 }));
    const { id } = await upload(posted('2026-03-04').replace('-10.00', '-12.00'));
    expect(await rowsOf(id)).toMatchObject([
      { proposal: 'match', rowNotes: ['transfer'], action: 'skip', actions: ['skip', 'add'] },
    ]);
  });

  it('is part of what the owner agrees to, with all that it gives', async () => {
    const mine = add({ status: 'pending', originalDescription: 'ALPHA MART' });
    const { id } = await upload(posted('2026-03-04'));
    const plans = [await planOf(id)];
    const changed = async (change: () => unknown) => {
      change();
      plans.push(await planOf(id));
    };
    const preview = () =>
      db.select().from(importBatches).get()?.preview as { rows: { draft: object }[] };
    const redraft = (draft: object) => () => {
      const state = preview();
      state.rows = state.rows.map((row) => ({ ...row, draft: { ...row.draft, ...draft } }));
      db.update(importBatches).set({ preview: state }).run();
    };
    await changed(redraft({ payeeName: 'Somebody' }));
    await changed(redraft({ notes: 'A note' }));
    await changed(() =>
      db.update(transactions).set({ amount: -999 }).where(eq(transactions.id, mine)).run(),
    );
    await changed(() => db.update(accounts).set({ type: 'credit_card' }).run());
    await changed(() => db.update(accounts).set({ currency: 'USD' }).run());
    expect(new Set(plans).size).toBe(plans.length);
    expect(await planOf(id), 'the same as long as nothing changes').toBe(plans.at(-1));
  });
});

describe('a row for a transaction that is in another account by now', () => {
  const file = (day: string, amount: string) => statement([['P1', day, amount, 'CAFE']]);
  /** A sync or an earlier file had it as pending, and the owner moved it. */
  const pendingIn = (currency: 'CAD' | 'USD') => {
    const id = add({
      ...{ amount: -5000, status: 'pending', originalDescription: 'CAFE' },
      externalIds: [{ source: 'file', externalId: 'P1' }],
    });
    updateTransactions(
      db,
      [id],
      { accountId: addAccount(db, { name: 'Moved to', currency }).id },
      'manual',
    );
    return id;
  };
  const all = () => db.select().from(transactions).all();

  it('leaves one in another currency alone, and is shown for the owner to decide', async () => {
    const id = pendingIn('USD');
    const before = read(id);
    const { id: batchId, notedRows } = await upload(file('2026-03-04', '-60.00'));
    expect(notedRows).toBe(1);
    expect(await rowsOf(batchId)).toMatchObject([
      {
        ...{ accountId, amount: -6000, proposal: 'match', rowNotes: ['other_currency'] },
        ...{ action: 'skip', actions: ['skip', 'add'], existing: { id } },
      },
    ]);
    expect((await commit(batchId)).counts).toMatchObject({ added: 0, matched: 0, skipped: 1 });
    expect(read(id)).toEqual(before);
    const again = await upload(file('2026-03-04', '-60.00'));
    expect(await rowsOf(again.id)).toMatchObject([{ action: 'skip', existing: { id } }]);
    expect((await commit(again.id)).counts).toMatchObject({ added: 0, matched: 0, skipped: 1 });
    expect(read(id)).toEqual(before);
    expect(all()).toHaveLength(1);
  });

  it.each([
    ['another amount', '2026-03-04', '-60.00'],
    ['the same content', '2026-03-03', '-50.00'],
  ])('is known in the next file once it was added, with %s', async (_, day, amount) => {
    const id = pendingIn('USD');
    // A bank's row has its content, too.
    const key = contentKey({ accountId, date: '2026-03-03', amount: -5000, description: 'CAFE' });
    db.update(transactions)
      .set({ fingerprint: `${key}:0` })
      .run();
    const before = read(id);
    const { id: batchId } = await upload(file(day, amount));
    await decide(batchId, { action: 'add', rows: { lines: [1] } });
    expect((await commit(batchId)).counts).toMatchObject({ added: 1 });
    expect(await rowsOf((await upload(file(day, amount))).id)).toMatchObject([
      { proposal: 'duplicate', rowNotes: [], action: 'skip' },
    ]);
    expect((await importFile(file(day, amount))).counts).toMatchObject({ added: 0, duplicate: 1 });
    expect(read(id)).toEqual(before);
    expect(all()).toHaveLength(2);
  });

  it('says so of a correction too', async () => {
    const id = pendingIn('USD');
    updateTransactions(db, [id], { status: 'cleared' }, 'manual');
    const { id: batchId, reusedIds } = await upload(file('2026-03-03', '-60.00'));
    expect(reusedIds).toBe(1);
    expect(await rowsOf(batchId)).toMatchObject([
      { proposal: 'duplicate', rowNotes: ['other_currency'], action: 'skip', existing: { id } },
    ]);
  });

  it('asks also when the owner gave the amount there and the text is another one', async () => {
    const id = pendingIn('USD');
    updateTransactions(db, [id], { amount: -3600 }, 'manual');
    const { id: batchId } = await upload(file('2026-03-14', '-60.00').replace('CAFE', 'PIER 9'));
    expect(await rowsOf(batchId)).toMatchObject([
      { proposal: 'match', rowNotes: ['other_currency'], action: 'skip', existing: { id } },
    ]);
  });

  it.each(['CAD', 'USD'] as const)('of one deleted in %s adds or restores it', async (currency) => {
    const { id: batchId } = await importFile(file('2026-03-03', '-50.00'));
    const [{ id } = expect.fail()] = all();
    expect(batchId).toBeTruthy();
    const { id: to } = addAccount(db, { name: 'Moved to', currency });
    updateTransactions(db, [id], { accountId: to }, 'manual');
    updateTransactions(db, [id], { deletedAt: '2026-03-20T00:00:00.000Z' }, 'manual');
    const before = read(id);
    const again = await upload(file('2026-03-03', '-50.00'));
    expect(again.notedRows).toBe(0);
    expect(await rowsOf(again.id)).toMatchObject([
      { proposal: 'deleted', action: 'skip', existing: { inOtherCurrency: currency === 'USD' } },
    ]);
    await decide(again.id, { action: 'add', rows: { lines: [1] } });
    const { counts } = await commit(again.id);
    if (currency === 'CAD') {
      expect(counts).toMatchObject({ added: 0, restored: 1 });
      expect(read(id)).toMatchObject({ accountId: to, deletedAt: null });
      return;
    }
    expect(counts).toMatchObject({ added: 1, restored: 0 });
    expect(read(id)).toEqual(before);
    expect(all().filter((row) => row.id !== id)).toMatchObject([{ accountId, amount: -5000 }]);
    const next = await importFile(file('2026-03-03', '-50.00'));
    expect(next.counts).toMatchObject({ added: 0, duplicate: 1 });
  });

  it('posts one in the same currency as before', async () => {
    const id = pendingIn('CAD');
    expect((await importFile(file('2026-03-04', '-60.00'))).counts).toMatchObject({ matched: 1 });
    expect(read(id)).toMatchObject({ amount: -6000, status: 'cleared' });
    expect(all()).toHaveLength(1);
  });
});

describe('what the owner agrees to', () => {
  it('is another plan with another reading, account or action', async () => {
    add({ status: 'pending', originalDescription: 'ALPHA MART' });
    const { id, mapping, routes } = await upload(
      statement([['P1', '2026-03-04', '-10.00', 'ALPHA MART']]),
    );
    const plans = [await planOf(id)];
    const [row] = await rowsOf(id);
    expect(row).toMatchObject({ action: 'match', actions: expect.arrayContaining(['add']) });
    const { plan } = await decide(id, { action: 'add', rows: { lines: [row?.line ?? 0] } });
    plans.push(plan);
    // The rows stay the same, but what is remembered for the next file does not.
    plans.push((await setUp(id, { mapping: { ...mapping, idsUnstable: true } })).plan);
    plans.push((await setUp(id, { mapping: { ...mapping, memoAsPayee: true } })).plan);
    const [route] = routes;
    const left = [{ key: route?.key, currency: route?.currency, accountId: null }];
    plans.push((await setUp(id, { routes: left })).plan);
    expect(new Set(plans).size).toBe(plans.length);
  });

  it('is another plan when they have given a balance for that day since', async () => {
    const rows: Parameters<typeof statement>[0] = [['P1', '2026-03-04', '-10.00', 'ALPHA MART']];
    const { id, balances, plan } = await upload(statement(rows, { balance: '90.00' }));
    expect(balances).toMatchObject([{ kept: false }]);
    saveAnchor(db, { accountId, date: balances[0]?.date ?? '', balance: 1, source: 'manual' });
    await call('POST', `/${id}/commit`, { expect: plan }, 409);
    expect((await call<ImportPreview>('GET', `/${id}`)).balances).toMatchObject([{ kept: true }]);
  });

  it('adds no tag for a match whose tags they chose', async () => {
    const mine = add({});
    updateTransactions(db, [mine], { addTagIds: [addTag(db, 'Trip').id] }, 'manual');
    const file =
      'Date,Description,Amount,Tags,Balance\n' +
      '2026-03-03,ALPHA MART,-10.00,Fresh,90.00\n2026-03-04,BETA CAFE,-4.00,,86.00\n';
    const { id, newTags } = await upload(file);
    expect(newTags).toEqual([]);
    expect((await commit(id)).counts).toMatchObject({ matched: 1, added: 1 });
    expect(db.select().from(tags).all()).toMatchObject([{ name: 'Trip' }]);
  });
});

describe('rules', () => {
  const rule = (word: string, actions: RuleActions) =>
    createRule(db, {
      ...{ name: word, enabled: true, stopProcessing: false, applyToManual: false, place: 'last' },
      conditions: { payee: { field: 'original', match: 'contains', groups: [[word]] } },
      actions,
    }).id;
  const file =
    'Date,Description,Amount,Category,Tags,Balance\n' +
    '2026-03-03,ALPHA MART,-10.00,New,Fresh,90.00\n2026-03-04,BETA CAFE,-4.00,,,86.00\n';

  it('decide on new rows and on matched ones, and are counted once for each', async () => {
    const [food, trip] = [addCategory(db, 'Food').id, addTag(db, 'Trip').id];
    const counted = [
      rule('alpha', { categoryId: food, addTagIds: [trip], reviewed: true }),
      rule('beta', { categoryId: food, excludeFromPlan: true }),
    ];
    const [empty, mine] = [add({}), add({ amount: -400, date: '2026-03-04' })];
    updateTransactions(db, [mine], { notes: 'Mine' }, 'manual');
    const before = [read(empty), read(mine)];
    const { id, categories: paths, newTags } = await upload(file);
    expect(newTags).toEqual(['Fresh']);
    await setUp(id, {
      categories: paths.map(({ path }) => ({ path, categoryId: null, create: true })),
    });
    const [first] = await rowsOf(id);
    expect(first, 'the rule comes before the file').toMatchObject({
      ...{ categoryId: food, newCategory: null, tags: ['Fresh', 'Trip'] },
    });
    expect((await commit(id)).counts).toMatchObject({ matched: 2, added: 0 });
    const fresh = db.select().from(tags).where(eq(tags.name, 'Fresh')).get()?.id ?? '';
    expect(read(empty)).toMatchObject({
      ...{ categoryId: food, categorySource: 'rule', reviewed: true, manualFields: [] },
      tagIds: expect.arrayContaining([trip, fresh]),
    });
    expect(read(mine)).toMatchObject({ categoryId: food, excludeFromPlan: true, notes: 'Mine' });
    const count = (of: string) => db.select().from(rules).where(eq(rules.id, of)).get()?.matchCount;
    expect(counted.map(count)).toEqual([1, 1]);

    await undo(id);
    expect([read(empty), read(mine)]).toEqual(
      before.map((row) => ({ ...row, updatedAt: expect.any(String) })),
    );
    expect(db.select().from(tags).all()).toHaveLength(1);

    // The same rules for rows that are new.
    updateTransactions(db, [empty, mine], { deletedAt: '2026-03-30T00:00:00Z' }, 'manual');
    accountId = other;
    await importFile(file);
    expect(read(find('ALPHA MART'))).toMatchObject({ categoryId: food, categorySource: 'rule' });
    expect(counted.map(count)).toEqual([2, 2]);
  });

  it('leave what the owner did since when the import is undone', async () => {
    const [food, trip] = [addCategory(db, 'Food').id, addTag(db, 'Trip').id];
    rule('alpha', { categoryId: food, addTagIds: [trip], reviewed: true, excludeFromPlan: true });
    const mine = add({});
    const { id } = await importFile(file);
    const by = { tagIds: [trip], reviewed: true, excludeFromPlan: true };
    // Off and on again: what was given is there, and now it is the owner's.
    updateTransactions(
      db,
      [mine],
      { tagIds: [], reviewed: false, excludeFromPlan: false },
      'manual',
    );
    updateTransactions(db, [mine], by, 'manual');
    await undo(id);
    expect(read(mine)).toMatchObject({ categoryId: null, ...by });
  });

  it('put back the exclusions of a category that was there before', async () => {
    rule('alpha', { excludeFromPlan: false });
    const moves = addCategory(db, 'Moves', { kind: 'transfer' }).id;
    const mine = add({ categoryId: moves });
    const before = read(mine);
    expect(before.derivedExclusions).toEqual(['excludeFromPlan', 'excludeFromReports']);
    const { id } = await importFile(file);
    expect(read(mine)).toMatchObject({ excludeFromPlan: false, excludeFromReports: true });
    await undo(id);
    expect(read(mine)).toEqual({ ...before, updatedAt: expect.any(String) });
  });

  it('change nothing any more when it is saved, not even those for entries by hand', async () => {
    const { id } = await upload(file);
    await confirm(id);
    const late = { name: 'late', enabled: true, stopProcessing: false, applyToManual: true };
    const conditions = {
      payee: { field: 'original' as const, match: 'contains' as const, groups: [['alpha']] },
    };
    const actions = { addTagIds: [addTag(db, 'Trip').id], addNote: 'From a rule' };
    createRule(db, { ...late, place: 'last', conditions, actions });
    await commit(id);
    const { notes, tagIds } = read(find('ALPHA MART'));
    expect({ notes, tags: tagIds.length }, 'what the preview showed').toEqual({
      notes: null,
      tags: 1,
    });
  });

  it('that take too long are named, in the preview and once it is saved', async () => {
    const stop = registerListener(
      'import.normalise',
      ({ slowRuleIds }) => void slowRuleIds?.push('slow-one'),
      { name: 'slow', phase: 'rules' },
    );
    const { id, slowRuleIds } = await upload(file);
    expect(slowRuleIds).toEqual(['slow-one']);
    const saved = (await commit(id)) as SavedImport;
    stop();
    expect(saved.slowRuleIds).toEqual(['slow-one']);
    expect(await call('GET', `/${id}`)).toMatchObject({ slowRuleIds: ['slow-one'] });
  });
});

describe('a category that was deleted while the preview waited', () => {
  it('is none in the preview, and not left out', async () => {
    const food = addCategory(db, 'Food').id;
    const { id } = await upload('Date,Description,Amount,Category\n2026-03-02,A,-1.00,Food\n');
    const response = await app.request(`/api/categories/${food}`, {
      ...{ method: 'DELETE', headers: { 'content-type': 'application/json' }, body: '{}' },
    });
    expect(response.ok).toBe(true);
    const { categories } = await call<ImportPreview>('GET', `/${id}`);
    expect(categories).toEqual([
      { path: 'Food', rows: 1, canCreate: true, create: false, categoryId: null },
    ]);
    expect((await rowsOf(id))[0]).toMatchObject({ categoryId: null } satisfies Partial<ImportRow>);
  });
});

describe('a transaction that is gone', () => {
  it('hides one purchase, however many ids and texts it was known by', async () => {
    // Pending under one id and text, and posted under another.
    await importFile(
      statement([['T1', '2026-03-03', '-5.00', 'CAFE']]).replace('<NAME>', '<NAME>PENDING '),
    );
    const [row] = db.select().from(transactions).all();
    const known = { transactionId: row?.id ?? '', accountId };
    db.insert(transactionExternalIds)
      .values([{ ...known, source: 'file', externalId: 'T2' }])
      .run();
    const { id } = db.select().from(importBatches).get() ?? expect.fail('no import');
    updateTransactions(db, [row?.id ?? ''], { deletedAt: '2026-03-30T00:00:00Z' }, 'manual');
    await undo(id);
    const facts = db.select().from(importTombstones).all();
    expect(facts.map(({ externalId }) => externalId).toSorted()).toEqual(['T1', 'T2']);
    expect(new Set(facts.map(({ rowId }) => rowId))).toEqual(new Set([row?.id]));

    // The first is the one that was deleted. The other is a purchase of its own.
    const both = statement([
      ['T1', '2026-03-03', '-5.00', 'PENDING CAFE'],
      ['T3', '2026-03-03', '-5.00', 'PENDING CAFE'],
    ]);
    const next = await upload(both);
    expect(next.proposed).toMatchObject({ deleted: 1, new: 1 });
    await confirm(next.id);
    expect((await commit(next.id)).counts).toMatchObject({ added: 1, deleted: 1 });
  });
});
