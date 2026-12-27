import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  accountBalanceAnchors,
  accounts,
  categories,
  importBatches,
  payees,
  transactionExternalIds,
  transactions,
} from '../../../db/schema/index.ts';
import type { ImportBatch, ImportPreview, ImportProfile } from '../../../shared/imports.ts';
import { saveAnchor } from '../../lib/anchors.ts';
import { registerListener } from '../../lib/hooks.ts';
import { accountBalance } from '../../lib/ledger.ts';
import { quick } from '../../lib/test-mode.ts';
import { addAccount, addCategory, addPayee, addTag, testApp } from '../../lib/testing.ts';
import { createTransaction, setParts, updateTransactions } from '../../lib/transactions.ts';
import { deleteAccount } from '../accounts/service.ts';
import { commitBatch } from './commit.ts';
import type { ParsedRow } from './parsed.ts';
import { createFromSource } from './service.ts';
import { bytes, importCalls, nothing, openIn, statement } from './testing.ts';

let { app, db } = testApp();
let accountId: string;
beforeEach(() => {
  ({ app, db } = testApp());
  accountId = addAccount(db, { name: 'Everyday' }).id;
});
const { call, upload, rowsOf, planOf, setUp, commit, undo, confirm, importFile, refused, decide } =
  importCalls(() => ({ app, accountId }));

const all = () => db.select().from(transactions).orderBy(transactions.date).all();
const read = (id: string) =>
  db.select().from(transactions).where(eq(transactions.id, id)).get() ?? expect.fail('gone');
const add = (values: Partial<Parameters<typeof createTransaction>[1]>) =>
  createTransaction(db, { accountId, date: '2026-03-04', amount: -8417, ...values }, 'manual');
const remove = (id: string) =>
  updateTransactions(db, [id], { deletedAt: '2026-04-01T00:00:00Z' }, 'manual');

/** A rule that keeps a change waiting until it is released. */
function slowRule() {
  const [started, done] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const run = () => {
    started.resolve();
    return done.promise;
  };
  const stop = registerListener('import.normalise', run, { name: 'slow', phase: 'rules' });
  const release = () => {
    stop();
    done.resolve();
  };
  return { isWaiting: started.promise, release };
}

describe('a preview that waited while the records changed', () => {
  /** Tries to save what the owner saw, and gives the preview that comes back instead. */
  const refusedPreview = async ({ id, plan }: ImportPreview) => {
    const before = all();
    const { code, details } = await refused('POST', `/${id}/commit`, { expect: plan }, 409);
    expect(code).toBe('preview_changed');
    expect(all()).toEqual(before);
    const fresh = await call<ImportPreview>('GET', `/${id}`);
    expect(details).toEqual(fresh);
    expect(fresh.plan).not.toBe(plan);
    return fresh;
  };

  it('does not add rows that another import has added, even when told to add them', async () => {
    const [one, two] = [await upload('signed.csv'), await upload('signed.csv')];
    const rows = { proposal: 'new', except: [] };
    const seen = await decide(two.id, { action: 'add', rows });
    await commit(one.id);
    expect((await refusedPreview(seen)).counts).toEqual({ ...nothing, duplicate: 7 });
    expect((await commit(two.id)).counts).toMatchObject({ added: 0 });
    expect(all()).toHaveLength(7);
  });

  it('does not take over a transaction the owner was never shown', async () => {
    const shown = add({ date: '2026-03-03', notes: 'Shown' }).id;
    const preview = await upload('signed.csv');
    remove(shown);
    const other = add({ date: '2026-03-06', notes: 'Another purchase' }).id;
    const { counts } = await refusedPreview(preview);
    expect(counts, 'the counts alone would not tell').toEqual(preview.counts);
    expect(read(other)).toMatchObject({ originalDescription: null, fingerprint: null });
  });

  it('forgets a decision about another transaction, and keeps the others', async () => {
    const [grocer, books] = [add({ date: '2026-03-03' }), add({ date: '2026-03-10', amount: -1 })];
    const { id } = await upload('signed.csv');
    const lines = (await rowsOf(id)).map(({ line }) => line);
    const [first, match] = lines;
    const skip = (line = 0) => decide(id, { action: 'skip', rows: { lines: [line] } });
    await skip(first);
    await skip(match);
    remove(grocer.id);
    const other = add({ date: '2026-03-05' }).id;
    const [stays, changed] = await rowsOf(id);
    expect(stays).toMatchObject({ proposal: 'new', action: 'skip' });
    expect(changed).toMatchObject({ action: 'match', existing: { id: other } });
    expect(read(books.id).fingerprint).toBeNull();
  });

  it('forgets a decision to add a row that was deleted in the meantime', async () => {
    const [one, two] = [await upload('signed.csv'), await upload('signed.csv')];
    const rows = { proposal: 'new', except: [] };
    await decide(two.id, { action: 'add', rows });
    await commit(one.id);
    for (const { id } of all()) remove(id);
    await undo(one.id);
    expect(await call('GET', `/${two.id}`)).toMatchObject({
      ...{ counts: { ...nothing, deleted: 7 }, lapsed: 7 },
    });
  });

  it('asks again when the way the file is read changed', async () => {
    const preview = await upload('signed.csv');
    await confirm(preview.id, { mapping: { ...preview.mapping, negate: true } });
    const { counts, sums } = await refusedPreview(preview);
    expect(counts).toEqual(preview.counts);
    expect(sums).not.toEqual(preview.sums);
  });

  it('asks for another account when one was deleted', async () => {
    const other = addAccount(db, { name: 'Other' }).id;
    const file =
      'Date,Account,Description,Amount\n2026-03-02,AA-1,ALPHA,-1.00\n2026-03-03,BB-2,BETA,-2.00\n';
    const { id, routes } = await upload(file, null);
    const chosen = routes.map(({ key, currency }, index) => ({
      ...{ key, currency, accountId: index ? other : accountId },
    }));
    const { plan } = await confirm(id, { routes: chosen });
    deleteAccount(db, other, 'Other');
    expect((await refused('POST', `/${id}/commit`, { expect: plan }, 409)).code).toBe(
      'preview_changed',
    );
    expect(await refused('POST', `/${id}/commit`, { expect: await planOf(id) })).toMatchObject({
      ...{ code: 'no_account', details: [{ about: 'account', reason: 'missing', rows: 1 }] },
    });
    const now = await call<ImportPreview>('GET', `/${id}`);
    expect(now).toMatchObject({ counts: { added: 1 }, accountIds: [accountId] });
    expect(openIn(now)).toEqual(['account missing']);
    expect(now.routes[1]).not.toHaveProperty('accountId');
    const gone = { routes: chosen.map((route) => ({ ...route, currency: null })) };
    await refused('PUT', `/${id}/setup`, gone, 404);
    await setUp(id, { routes: chosen.map((r) => ({ ...r, accountId })) });
    expect((await commit(id)).counts).toMatchObject({ added: 2 });
  });

  it('asks again when a category or a tag was deleted', async () => {
    const [food, trip] = [addCategory(db, 'Food').id, addTag(db, 'Trip').id];
    const stop = registerListener(
      'import.normalise',
      ({ drafts }) => {
        for (const draft of drafts) draft.tagIds = [trip];
      },
      { name: 'tags', phase: 'rules' },
    );
    const preview = await upload(
      'Date,Description,Amount,Category,Balance\n2026-03-02,A,-1.00,Food,9.00\n2026-03-03,B,-2.00,,7.00\n',
    );
    stop();
    expect((await rowsOf(preview.id))[0]).toMatchObject({ categoryId: food, tags: ['Trip'] });
    for (const path of [`/api/categories/${food}`, `/api/tags/${trip}`]) {
      const response = await app.request(path, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(response.status, await response.text()).toBeLessThan(300);
    }
    await refusedPreview(preview);
    await commit(preview.id);
    expect(all().map(({ categoryId }) => categoryId)).toEqual([null, null]);
  });

  it('cannot be changed or saved once it is saved', async () => {
    const { plan, id } = await confirm((await upload('signed.csv')).id);
    const { isWaiting, release } = slowRule();
    const late = refused('PUT', `/${id}/setup`, { categories: [] });
    await isWaiting;
    await call('POST', `/${id}/commit`, { expect: plan });
    release();
    expect((await late).code).toBe('not_waiting');
    expect(db.select().from(importBatches).get()).toMatchObject({
      ...{ status: 'committed', preview: null },
    });
    expect((await refused('POST', `/${id}/commit`, { expect: plan })).code).toBe('not_waiting');
    await expect(commitBatch(db, id)).rejects.toThrow('no longer waiting');
    expect(all()).toHaveLength(7);
  });

  it('keeps what was decided while a slow change was on its way', async () => {
    const { id } = await upload('signed.csv');
    const { isWaiting, release } = slowRule();
    const late = refused('PUT', `/${id}/setup`, { categories: [] }, 409);
    await isWaiting;
    await decide(id, { action: 'skip', rows: { except: [] } });
    release();
    expect(await late).toMatchObject({
      ...{ code: 'preview_changed', details: { counts: { skipped: 7 } } },
    });
  });
});

describe('a commit', () => {
  it('has to say what the owner saw', async () => {
    const { id } = await upload('signed.csv');
    await refused('POST', `/${id}/commit`, {}, 400);
    expect((await refused('POST', `/${id}/commit`, { expect: 'x' }, 409)).code).toBe(
      'preview_changed',
    );
    expect(all()).toEqual([]);
  });

  it('is refused when what it says does not come as JSON', async () => {
    const { id } = await upload('signed.csv');
    const response = await app.request(`/api/imports/${id}/commit`, {
      method: 'POST',
      body: JSON.stringify({ expect: 'x' }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { message: expect.stringMatching(/json/i) },
    });
    expect(all()).toEqual([]);
  });

  it('takes a file that has a row both as pending and as posted', async () => {
    const header = 'Date,Description,Amount,Status,Reference\n';
    const rest = '2026-05-01,OTHER,-2.00,Posted,P0\n2026-05-01,THIRD,-3.00,Posted,P8\n';
    const pending = '2026-05-04,CORNER BISTRO,-60.00,Pending,P1\n';
    const posted = '2026-05-06,CORNER BISTRO,-60.00,Posted,Q7\n';
    await importFile(header + pending + rest);
    expect((await importFile(header + posted + rest)).counts).toMatchObject({ matched: 1 });
    const { counts } = await importFile(header + pending + posted + rest);
    expect(counts, 'both are the same purchase').toEqual({ ...nothing, duplicate: 4 });
    expect(all()).toHaveLength(3);
  });

  it('gives an id to one transaction only', async () => {
    await importFile(statement([['A1', '2026-03-03', '-5.00', 'SHOP']]));
    const { id } = await upload(statement([['A1', '2026-03-03', '-5.00', 'SHOP']]));
    await decide(id, { action: 'add', rows: { except: [] } });
    expect((await commit(id)).counts).toMatchObject({ added: 1 });
    expect(all()).toHaveLength(2);
    expect(db.select().from(transactionExternalIds).all()).toHaveLength(1);
  });

  it('numbers equal rows on from all that are stored', async () => {
    const one = '2026-03-03,CAFE,-5.00,8.00\n';
    const header = 'Date,Description,Amount,Balance\n';
    await importFile(header + one.replace('8.00', '13.00') + one);
    const { id } = await upload(header + one);
    await decide(id, { action: 'add', rows: { except: [] } });
    await commit(id);
    const numbers = all().map(({ fingerprint }) => fingerprint?.split(':')[1]);
    expect(numbers.toSorted()).toEqual(['0', '1', '2']);
  });

  it('takes characters that are none', async () => {
    const batch = await importFile(
      statement([
        ['B&#xD800;1', '2026-03-03', '-5.00', 'SH&#xD800;OP'],
        ['T2', '2026-03-04', '-6.00', 'SH&#xD801;OP'],
      ]),
    );
    expect(batch.counts).toMatchObject({ added: 2 });
    expect(db.select().from(payees).all()).toHaveLength(1);
  });

  it('adds no category for a row that has one, or whose owner wants none', async () => {
    const food = addCategory(db, 'Food').id;
    add({ date: '2026-03-02', amount: -100, categoryId: food });
    const none = add({ date: '2026-03-03', amount: -200, categoryId: food }).id;
    updateTransactions(db, [none], { categoryId: null }, 'manual');
    const { id, categories: paths } = await upload(
      'Date,Description,Amount,Category,Balance\n2026-03-02,A,-1.00,New,9.00\n2026-03-03,B,-2.00,Newer,7.00\n',
    );
    const create = paths.map(({ path }) => ({ path, categoryId: null, create: true }));
    await setUp(id, { categories: create });
    expect((await commit(id)).counts).toMatchObject({ matched: 2 });
    expect(db.select().from(categories).all()).toHaveLength(1);
    expect(read(none).categoryId).toBeNull();
  });

  it('adds no category for a split, which cannot have one', async () => {
    const mine = add({ date: '2026-03-02', amount: -100 }).id;
    setParts(db, mine, [{ amount: -60 }, { amount: -40 }], 'manual');
    const { id } = await upload(
      'Date,Description,Amount,Category,Balance\n2026-03-02,A,-1.00,New,9.00\n2026-03-03,B,-2.00,,7.00\n',
    );
    const categories = [{ path: 'New', categoryId: null, create: true }];
    await setUp(id, { categories });
    expect((await commit(id)).counts).toMatchObject({ matched: 1, added: 1 });
    expect(await db.query.categories.findMany()).toEqual([]);
  });

  it('fills what is empty in a matched row and replaces nothing', async () => {
    const [food, travel] = [addCategory(db, 'Food').id, addCategory(db, 'Travel').id];
    const payeeId = addPayee(db, 'Mine').id;
    const full = add({
      date: '2026-03-02',
      amount: -100,
      categoryId: food,
      payeeId,
      notes: 'Mine',
    });
    const empty = add({ date: '2026-03-03', amount: -200 });
    await importFile(
      'Date,Description,Amount,Category,Notes,Balance\n2026-03-02,A,-1.00,Travel,Bank,9.00\n2026-03-03,B,-2.00,Travel,Bank,7.00\n',
    );
    expect(read(full.id)).toMatchObject({ categoryId: food, payeeId, notes: 'Mine' });
    expect(read(empty.id)).toMatchObject({
      ...{ categoryId: travel, categorySource: 'import', notes: 'Bank' },
      payeeId: expect.any(String),
    });
  });
});

describe('rows from a sync', () => {
  const row = (line: number, date: string, amount: number, clearedAt?: string): ParsedRow => ({
    ...{ line, accountKey: 'K', currency: 'CAD', date, amount, pending: false },
    ...{ description: `R${line}`, name: `R${line}`, externalId: `S${line}`, checkNumber: null },
    ...{ category: null, tags: [], notes: null, ...(clearedAt && { clearedAt }) },
  });

  it('count from the day they posted', async () => {
    const parsed = {
      rows: [row(1, '2026-03-10', -1000, '2026-03-12'), row(2, '2026-03-10', -1, '2026-03-10')],
      balances: [{ accountKey: 'K', currency: 'CAD', date: '2026-03-11', balance: 5000 }],
      ...{ periods: [], linesLeftOut: 0, hasInvestments: false, balanceDisagrees: false },
    };
    const routes = [{ key: 'K', name: null, currency: 'CAD', rows: 0, accountId }];
    const id = await createFromSource(db, parsed, { source: 'sync', idSource: 'demo', routes });
    await commitBatch(db, id);
    expect(all().map(({ clearedAt }) => clearedAt)).toEqual(['2026-03-12', null]);
    // The bank did not have it on the 11th, so its balance of 5000 is without it.
    expect(accountBalance(db, accountId, '2026-03-12')).toBe(4000);
    expect(await call('GET', `/${id}/undo`)).toMatchObject({ removed: 2, edited: 0 });
    await undo(id);
    expect(all()).toEqual([]);
  });

  it('are taken off an earlier balance by that day too, and not by their own', async () => {
    // The bank's balance of the 5th has the first row, which is not here yet.
    saveAnchor(db, { accountId, date: '2026-03-05', balance: 10_000, source: 'sync' });
    const rows = [
      row(1, '2026-03-05', -4000),
      row(2, '2026-03-05', -1000, '2026-03-07'),
      // The balance of the 8th does not have it yet.
      row(3, '2026-03-05', -300, '2026-03-09'),
    ];
    const parsed = {
      rows,
      balances: [{ accountKey: 'K', currency: 'CAD', date: '2026-03-08', balance: 9000 }],
      ...{ periods: [], linesLeftOut: 0, hasInvestments: false, balanceDisagrees: false },
    };
    const routes = [{ key: 'K', name: null, currency: 'CAD', rows: 0, accountId }];
    const id = await createFromSource(db, parsed, { source: 'sync', idSource: 'demo', routes });
    const { balances } = await call<ImportPreview>('GET', `/${id}`);
    expect(balances).toMatchObject([{ balance: 9000, ledger: 9000 }]);
  });
});

describe('what another feature saves alongside an import', () => {
  it('gets the rows as they are saved, and comes before the import changes anything', async () => {
    const mine = add({ date: '2026-03-03' });
    const { id, counts } = await confirm((await upload('signed.csv')).id);
    const order: string[] = [];
    let actions: string[] = [];
    const saved = await commitBatch(db, id, {
      check: () => void order.push('check'),
      alongside: (tx, rows) => {
        order.push('alongside');
        actions = rows.map(({ action }) => action);
        expect(tx.select().from(transactions).all()).toHaveLength(1);
        updateTransactions(tx, [mine.id], { notes: 'From the bank' }, 'import');
      },
    });
    expect(order).toEqual(['check', 'alongside']);
    expect(saved).toEqual(counts);
    expect(actions.filter((action) => action === 'add')).toHaveLength(saved.added);
    expect(actions.filter((action) => action === 'match')).toHaveLength(1);
    expect(read(mine.id)).toMatchObject({
      notes: 'From the bank',
      fingerprint: expect.any(String),
    });
    // Undoing takes back what the import did, and nothing else.
    await undo(id);
    expect(all()).toMatchObject([{ id: mine.id, notes: 'From the bank', fingerprint: null }]);
  });

  it('is saved with the import or not at all', async () => {
    const mine = add({ date: '2026-01-03', amount: -1 });
    const { id } = await confirm((await upload('signed.csv')).id);
    const isUntouched = () => {
      expect(all()).toMatchObject([{ id: mine.id, notes: null }]);
      expect(db.select().from(importBatches).get()).toMatchObject({ status: 'preview' });
    };
    const alongside: NonNullable<Parameters<typeof commitBatch>[2]>['alongside'] = (tx) =>
      void updateTransactions(tx, [mine.id], { notes: 'From the bank' }, 'import');
    const refuse = () => {
      throw new Error('outdated');
    };
    const late = commitBatch(db, id, {
      alongside: (tx, rows) => {
        alongside(tx, rows);
        refuse();
      },
    });
    await expect(late).rejects.toThrow('outdated');
    isUntouched();
    // The last step of the import fails.
    db.$client.exec(`create trigger broken before update of status on import_batches
      begin select raise(abort, 'no room'); end`);
    await expect(commitBatch(db, id, { alongside })).rejects.toThrow();
    isUntouched();
    db.$client.exec('drop trigger broken');
    const check = refuse;
    await expect(commitBatch(db, id, { check, alongside })).rejects.toThrow('outdated');
    isUntouched();
  });

  it('can refuse before the import looks at what is still open', async () => {
    const { id, blockers } = await upload('signed.csv');
    expect(blockers).not.toEqual([]);
    const alongside = () => {
      throw new Error('outdated');
    };
    // A sync reads the bank again after its own refusal, and not after one about open questions.
    await expect(commitBatch(db, id, { alongside })).rejects.toThrow('outdated');
    await expect(commitBatch(db, id)).rejects.toMatchObject({ code: 'open_questions' });
  });
});

describe('questions about a file', () => {
  const header = 'Date,Description,Note,Amount\n';
  const file = `${header}01/02/2026,SHOP,a,12.00\n03/04/2026,CAFE,b,3.00\n`;

  const order = { about: 'dateOrder', reason: 'unproven' };
  const account = { accountKey: '', currency: null };
  const sign = { about: 'sign', reason: 'unproven', account };

  it('stay open until each has its own answer', async () => {
    const { id, blockers, mapping } = await upload(file);
    expect(blockers).toEqual([
      { ...order, lines: [2, 3], rows: 2, waitsFor: [] },
      { ...sign, lines: [2], rows: 2, waitsFor: ['dateOrder'] },
    ]);
    const other = { ...mapping, payee: [2] };
    expect(openIn(await setUp(id, { mapping: other }))).toHaveLength(2);
    const ordered = { ...other, dateOrder: 'DMY' };
    const next = await setUp(id, { mapping: ordered, answers: [order] });
    expect(openIn(next)).toEqual(['sign unproven']);
    expect((await refused('POST', `/${id}/commit`, { expect: next.plan })).code).toBe(
      'open_questions',
    );
    expect((await setUp(id, { answers: [sign] })).blockers).toEqual([]);
  });

  it('are each settled for their own reason, and only when they are asked', async () => {
    const { id } = await upload(
      'Date,Description,Debit,Credit\n2026-01-02,A,5.00,\n2026-01-03,B,6.00,\n2026-01-04,C,-6.00,\n',
    );
    const reversal = { about: 'sign', reason: 'reversal', account };
    const contradicted = { about: 'sign', reason: 'contradicted', account };
    expect(openIn(await setUp(id, { answers: [sign, contradicted] }))).toEqual(['sign reversal']);
    expect(openIn(await setUp(id, { answers: [reversal] }))).toEqual([]);
  });

  it('are not settled by an answer from before they were asked', async () => {
    const { id, mapping } = await upload(
      'Date,Description,Amount,Balance\n2026-01-02,A,5.00,3.00\n2026-01-03,B,6.00,90.00\n2026-01-04,C,7.00,97.00\n',
    );
    const contradicted = { about: 'sign', reason: 'contradicted', account };
    const without = { ...mapping, balance: null };
    const early = await setUp(id, { mapping: without, answers: [sign, contradicted] });
    expect(openIn(early)).toEqual([]);
    const checked = await setUp(id, { mapping: { ...mapping, balance: 3 } });
    expect(openIn(checked)).toEqual(['sign contradicted']);
  });

  it('open again when what they were about changes, and only then', async () => {
    const { id, mapping } = await upload(file);
    expect(openIn(await setUp(id, { answers: [order, sign] }))).toEqual([]);
    const openWith = async (changes: object) =>
      openIn(await setUp(id, { mapping: { ...mapping, ...changes } }));
    expect(await openWith({ payee: [2] })).toEqual([]);
    expect(await openWith({ negate: true })).toEqual(['sign unproven']);
    const { dateOrder } = mapping?.format === 'csv' ? mapping : expect.fail('no CSV');
    const another = dateOrder === 'DMY' ? 'MDY' : 'DMY';
    expect(await openWith({ dateOrder: another })).toEqual([
      ...['dateOrder unproven', 'sign unproven'],
    ]);
    expect(await openWith({ amount: null })).toEqual(['amount missing']);
    expect(await openWith({ date: null })).toEqual(['date missing']);
    expect(await openWith({}), 'as it was answered').toEqual([]);
  });

  it('open again for another account, and when the kind of the account changes', async () => {
    const { id } = await upload(file);
    await setUp(id, { answers: [order, sign] });
    const to = (account: string) =>
      setUp(id, { routes: [{ key: '', currency: null, accountId: account }] });
    const other = addAccount(db, { name: 'Other' }).id;
    expect(openIn(await to(other))).toEqual(['sign unproven']);
    const { plan, blockers } = await to(accountId);
    expect(blockers).toEqual([]);
    db.update(accounts).set({ type: 'credit_card' }).where(eq(accounts.id, accountId)).run();
    const now = await call<ImportPreview>('GET', `/${id}`);
    expect(now.blockers).toEqual([{ ...sign, lines: [2, 3], rows: 2, waitsFor: [] }]);
    const late = await refused('POST', `/${id}/commit`, { expect: plan }, 409);
    expect(late.code, 'it was agreed to for a bank account').toBe('preview_changed');
    const early = await refused('POST', `/${id}/commit`, { expect: now.plan });
    expect(early.code).toBe('open_questions');
    expect((await setUp(id, { answers: [sign] })).blockers).toEqual([]);
    await commit(id);
  });

  it('come up for an amount that the owner had to choose', async () => {
    const { id, mapping, ...preview } = await upload(
      'When,What,Size\n2026-01-02,A,much\n2026-01-04,B,1\n2026-01-05,C,more\n',
    );
    expect(openIn(preview)).toContain('amount missing');
    const missing = { about: 'amount', reason: 'missing' };
    expect(openIn(await setUp(id, { answers: [missing] }))).toContain('amount missing');
    const amount = { kind: 'signed', column: 2 };
    // Two of its rows have a word there, and are left out if nobody says otherwise. A name that says
    // nothing leaves open whether it is the right column.
    const now = await setUp(id, { mapping: { ...mapping, amount } });
    expect(openIn(now)).toEqual(['rows unread', 'amount several', 'sign unproven']);
  });

  it('are asked about words that nobody placed', async () => {
    const words = ['Debit', 'Debit', 'Debit', 'Debit', 'Credit', 'Bill'];
    const rows = words.map((word, i) => `2026-01-0${i + 1},A,${word},5.00\n`);
    const { id, mapping, ...preview } = await upload(
      `Date,Description,Type,Amount\n${rows.join('')}`,
    );
    expect(preview.blockers).toEqual([
      { about: 'words', reason: 'unproven', lines: [7], rows: 1, waitsFor: [] },
      { ...sign, lines: [2, 6], rows: 5, waitsFor: ['words'] },
    ]);
    expect(preview.columns[2]?.words).toEqual(['Debit', 'Credit', 'Bill']);
    const amount = { kind: 'typed', column: 3, type: 2, out: ['Debit', 'Bill'], in: ['Credit'] };
    expect(await setUp(id, { mapping: { ...mapping, amount }, answers: [sign] })).toMatchObject({
      ...{ blockers: [], counts: { added: 6, invalid: 0 } },
    });
    // Or its rows are left out, knowingly.
    const left = { about: 'words', reason: 'unproven' };
    expect(await setUp(id, { mapping, answers: [left, sign] })).toMatchObject({
      ...{ blockers: [], counts: { added: 5, invalid: 1 } },
    });
  });

  it('follow a first line that turns out to be a row, and a line to skip', async () => {
    const text = 'Date,Description,Amount\n2026-01-02,A,-5.00\n2026-01-03,B,-6.00\n';
    const { id, mapping } = await upload(text);
    const without = await setUp(id, { mapping: { ...mapping, hasHeader: false, skipRows: 1 } });
    expect(without.columns[1]).toMatchObject({ name: null, samples: ['A', 'B'] });
    expect(without.counts).toMatchObject({ added: 2 });
    const later = await setUp(id, { mapping: { ...mapping, skipRows: 1 } });
    expect(later.columns[1]).toMatchObject({ name: 'A', samples: ['B'] });
    expect(later.counts).toMatchObject({ added: 1 });
    const none = await refused('PUT', `/${id}/setup`, { mapping: { ...mapping, skipRows: 9 } });
    expect(none.code).toBe('too_many_skipped');
    const one = await refused('PUT', `/${id}/setup`, { mapping: { ...mapping, delimiter: ';' } });
    expect(one.code).toBe('no_such_column');
    const nothingLeft = await setUp(id, { mapping: { ...mapping, skipRows: 2 } });
    expect(openIn(nothingLeft)).toEqual(['rows unread', 'rows missing']);
    const blocked = await refused('POST', `/${id}/commit`, { expect: await planOf(id) });
    expect(blocked.code).toBe('open_questions');
    const empty = await setUp(id, { answers: [{ about: 'rows', reason: 'unread' }] });
    expect(openIn(empty)).toEqual(['rows missing']);
    const nothing = await refused('POST', `/${id}/commit`, { expect: empty.plan });
    expect(nothing.code).toBe('no_rows');
  });
});

it('keeps decisions on rows that stay what they were, and says how many it dropped', async () => {
  const { id, mapping } = await upload('signed.csv');
  await decide(id, { action: 'skip', rows: { lines: [2, 3] } });
  const change = (changes: object) => setUp(id, { mapping: { ...mapping, ...changes } });
  expect(await change({ idsUnstable: true })).toMatchObject({ lapsed: 0, counts: { skipped: 2 } });
  expect(await change({ negate: true })).toMatchObject({ lapsed: 2, counts: { skipped: 0 } });
});

describe('a balance in the file that is not kept', () => {
  const names = 'Date,Description,Amount,Available Balance,Balance';
  const both = `${names}\n2026-01-02,PAY,90.00,1485.00,985.00\n2026-01-03,SHOP,-20.00,1465.00,965.00\n`;
  const alone = both.replace(',Balance', '').replaceAll(/,\d+\.00$/gm, '');

  it('is named, with the reason, when it can be what a card has left', async () => {
    const card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
    const text = (last: string) =>
      `Date,Description,Amount,Balance\n2026-01-02,SHOP,-20.00,20.00\n2026-01-03,CAFE,-30.00,${last}\n`;
    const left = text('4950.00').replace(',20.00', ',4980.00');
    const { id, ...preview } = await upload(left, card);
    const reason = [{ accountId: card, reason: 'left' }];
    expect(preview).toMatchObject({ balances: [], balancesLeftOut: reason });
    expect((await confirm(id)).balancesLeftOut).toEqual(reason);
    const owed = await upload(text('50.00'), card);
    expect(owed).toMatchObject({ balances: [{ balance: -5000 }], balancesLeftOut: [] });
    // The same file for an account that holds money.
    const held = await upload(left);
    expect(held).toMatchObject({ balances: [{ balance: 495_000 }], balancesLeftOut: [] });
  });

  it('is none of an OFX file, which says what it is', async () => {
    const card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
    const text = statement([['1', '2026-03-02', '30.00', 'REFUND']], { balance: '25.00' });
    expect(await upload(text, card)).toMatchObject({
      ...{ balances: [{ balance: 2500 }], balancesLeftOut: [] },
    });
  });

  it('is named when an OFX file only says what is available', async () => {
    const own = statement([['1', '2026-03-02', '30.00', 'REFUND']], { balance: '25.00' });
    const other = '<AVAILBAL><BALAMT>75.00<DTASOF>20260331</AVAILBAL>';
    const both = own.replace('</LEDGERBAL>', `</LEDGERBAL>${other}`);
    expect(await upload(both)).toMatchObject({
      ...{ balances: [{ balance: 2500 }], balancesLeftOut: [] },
    });
    const { id, ...preview } = await upload(own.replace(/<LEDGERBAL>.*<\/LEDGERBAL>/, other));
    expect(preview).toMatchObject({
      ...{ balances: [], balancesLeftOut: [{ accountId, reason: 'available' }] },
    });
    await commit(id);
    expect(db.select().from(accountBalanceAnchors).all()).toEqual([]);
  });

  it('is named when the only one is what is available, and still checks the amounts', async () => {
    expect(await upload(both)).toMatchObject({
      ...{ balances: [{ date: '2026-01-03', balance: 96_500 }], balancesLeftOut: [] },
    });
    const { id, ...preview } = await upload(alone);
    expect(preview).toMatchObject({
      ...{ balances: [], balancesLeftOut: [{ accountId, reason: 'available' }] },
      blockers: [{ about: 'sign', lines: [2], rows: 1 }],
    });
    await commit(id);
    expect(db.select().from(accountBalanceAnchors).all()).toEqual([]);
  });

  it('goes with its account when that is deleted', async () => {
    const other = addAccount(db, { name: 'Other' }).id;
    const rows = ['AA-1', 'BB-2'].flatMap((key) => [
      `${key},2026-01-02,PAY,90.00,1485.00`,
      `${key},2026-01-03,SHOP,-20.00,1465.00`,
    ]);
    const text = ['Account,Date,Description,Amount,Available Balance', ...rows, ''].join('\n');
    const { id, routes } = await upload(text, null);
    const chosen = routes.map(({ key, currency }, index) => ({
      ...{ key, currency, accountId: index ? other : accountId },
    }));
    const { balancesLeftOut } = await confirm(id, { routes: chosen });
    expect(balancesLeftOut.map((left) => left.accountId)).toEqual([accountId, other]);
    deleteAccount(db, other, 'Other');
    expect(await call('GET', `/${id}`)).toMatchObject({
      ...{ balances: [], balancesLeftOut: [{ accountId, reason: 'available' }] },
    });
  });
});

describe('what the owner said about a file', () => {
  const file = (month: string) =>
    `Date,Description,Amount\n2026-0${month}-02,SHOP,12.00\n2026-0${month}-09,CAFE,3.00\n`;
  const saved = async () => (await call<{ items: ImportProfile[] }>('GET', '/profiles')).items;

  it('is asked once for files of the same bank and account', async () => {
    const card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
    const { id, mapping, plan, ...preview } = await upload(file('1'), card);
    expect(openIn(preview)).toEqual(['sign unproven']);
    expect((await refused('POST', `/${id}/commit`, { expect: plan })).code).toBe('open_questions');
    await confirm(id, { mapping: { ...mapping, negate: true } });
    await commit(id);
    expect((await saved()).map(({ name }) => name)).toEqual(['Card']);
    expect(await upload(file('2'), card)).toMatchObject({
      ...{ blockers: [], mappingFrom: 'profile', sums: [{ moneyIn: 0, moneyOut: -1500 }] },
    });
    // Another account may be the other way round.
    const other = addAccount(db, { name: 'Other card', type: 'credit_card' }).id;
    expect(openIn(await upload(file('2'), other))).toEqual(['sign unproven']);
  });

  const balanced = (rows: string) => `Date,Description,Amount,Balance\n${rows}`;

  it('is the way of a file that proved it too, when it is saved under a name', async () => {
    const { id } = await upload(
      balanced('2026-01-02,PAY,90.00,100.00\n2026-01-03,SHOP,-20.00,80.00\n'),
    );
    await commit(id, { profileName: 'Mine' });
    const single = balanced('2026-02-02,SHOP,-5.00,\n');
    expect(await upload(single)).toMatchObject({ mappingFrom: 'profile', blockers: [] });
    await call('DELETE', `/profiles/${(await saved())[0]?.id}`, undefined, 204);
    expect(openIn(await upload(single))).toEqual(['sign unproven']);
  });

  it('does not outweigh a file that proves the opposite', async () => {
    await importFile(balanced('2026-01-02,SHOP,5.00,\n2026-01-03,CAFE,-6.00,\n'));
    const opposite = balanced(
      '2026-02-02,PAY,-90.00,100.00\n2026-02-03,SHOP,20.00,80.00\n2026-02-04,CAFE,30.00,50.00\n',
    );
    const next = await upload(opposite);
    expect([next.mappingFrom, openIn(next)]).toEqual(['profile', ['sign contradicted']]);
    const dates = (day: string) => `Date,Description,Amount\n${day}/2026,SHOP,-5.00\n`;
    await importFile(dates('02/03'));
    expect(openIn(await upload(dates('02/04')))).toEqual([]);
    expect(openIn(await upload(dates('02/28')))).toContain('dateOrder contradicted');
    expect(openIn(await upload(dates('28/02')))).toEqual([]);
  });

  it('is asked again each time a file proves the opposite, whatever was said before', async () => {
    const dates = (month: string) =>
      `Date,Description,Amount\n03/0${month}/2026,A,-5.00\n28/0${month}/2026,B,-6.00\n04/0${month}/2026,C,-7.00\n`;
    const { id, mapping } = await upload(dates('2'));
    await confirm(id, { mapping: { ...mapping, dateOrder: 'MDY' } });
    await commit(id);
    // Read that way, the row of the 28th has no day.
    expect(openIn(await upload(dates('3')))).toEqual(['dateOrder contradicted', 'rows unread']);

    const columns = (rows: string) => `Date,Description,Debit,Credit,Balance\n${rows}`;
    const unclear = '2026-01-02,A,5.00,,3.00\n2026-01-03,B,,7.00,90.00\n2026-01-04,C,1.00,,89.00\n';
    await importFile(columns(unclear));
    // A balance that does not follow is a question in each file that has one.
    const again = await upload(columns(unclear.replaceAll('-01-', '-02-')));
    expect(openIn(again)).toEqual(['sign contradicted']);
    const opposite = '2026-03-05,PAY,50.00,,150.00\n2026-03-16,SHOP,,12.00,138.00\n';
    expect(openIn(await upload(columns(opposite)))).toEqual(['sign contradicted']);
  });

  it('is asked again for a word that is new', async () => {
    const typed = (word: string) =>
      `Date,Description,Type,Amount\n2026-01-02,A,Debit,5.00\n2026-01-03,B,Credit,6.00\n2026-01-04,C,${word},7.00\n`;
    await importFile(typed('Info'));
    expect((await upload(typed('Info'))).blockers, 'its rows were left out').toEqual([]);
    expect(openIn(await upload(typed('Fee')))).toEqual(['words unproven']);
  });

  it('is not written again when nothing new was said', async () => {
    const card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
    await importFile(file('1'), card);
    const [first] = await saved();
    const { id } = await importFile(file('2'), card);
    expect(await saved()).toEqual([first]);
    await undo(id);
    expect(await saved()).toEqual([first]);
  });

  it('is found by the number of the account, and only counts for that account', async () => {
    const [card, other] = ['Card', 'Other card'].map(
      (name) => addAccount(db, { name, type: 'credit_card' }).id,
    );
    const numbered = (key: string) =>
      `Account Number,Date,Description,Amount\n${key},2026-03-01,SHOP,12.00\n${key},2026-03-02,CAFE,3.00\n`;
    for (const [key, id, negate] of [
      ['11-1', card, true],
      ['22-2', other, false],
    ] as const) {
      const preview = await upload(numbered(key), id);
      await confirm(preview.id, { mapping: { ...preview.mapping, negate } });
      await commit(preview.id);
    }
    const next = await upload(numbered('11-1'), null);
    expect(next).toMatchObject({ blockers: [], mapping: { negate: true }, accountIds: [card] });
    // Started from the wrong account: the number decides.
    expect(await upload(numbered('22-2'), card)).toMatchObject({
      ...{ mapping: { negate: false }, accountIds: [other] },
    });
  });

  it('does not count for an account chosen afterwards', async () => {
    const card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
    const { id, mapping } = await upload(file('1'), card);
    await confirm(id, { mapping: { ...mapping, negate: true } });
    await commit(id);
    const next = await upload(file('2'), null);
    expect(next).toMatchObject({ mappingFrom: 'profile', routes: [{ suggestedId: card }] });
    const [route] = next.routes;
    const moved = { key: route?.key, currency: route?.currency, accountId };
    const setup = await setUp(next.id, { routes: [moved] });
    expect([setup.mappingFrom, openIn(setup)]).toEqual(['detected', ['sign unproven']]);
    const back = { ...moved, accountId: card };
    expect(await setUp(next.id, { routes: [back] })).toMatchObject({
      ...{ mappingFrom: 'profile', blockers: [] },
    });
  });
});

it('refuses a column for a currency there is none of', async () => {
  const { id, mapping } = await upload('signed.csv');
  const own = JSON.stringify({ mapping: { ...mapping, amount: null } });
  for (const name of ['__proto__', 'constructor', 'EUR']) {
    const amount = `{"kind":"perCurrency","columns":{"${name}":2}}`;
    const response = await app.request(`/api/imports/${id}/setup`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: own.replace('"amount":null', `"amount":${amount}`),
    });
    expect(response.status, name).toBe(400);
  }
});

it('says which rows are skipped for an id that the bank can have used again', async () => {
  const first = statement([['1', '2026-03-02', '-5.00', 'TINY KETTLE']]);
  const later = statement([['1', '2026-03-20', '-5.00', 'TINY KETTLE']]);
  await importFile(first);
  expect(await upload(first)).toMatchObject({ counts: { duplicate: 1 }, reusedIds: 0 });
  const next = await upload(later);
  expect(next).toMatchObject({ counts: { duplicate: 1 }, reusedIds: 1 });
  expect(await rowsOf(next.id)).toMatchObject([{ proposal: 'duplicate', rowNotes: ['id_reused'] }]);
  // Nothing is skipped for it once the owner adds the row.
  expect(await decide(next.id, { action: 'add', rows: { lines: [1] } })).toMatchObject({
    ...{ counts: { added: 1 }, reusedIds: 0 },
  });
  for (const { id } of all()) remove(id);
  expect(await upload(later)).toMatchObject({ counts: { deleted: 1 }, reusedIds: 1 });
});

it('refuses a file of a byte too many', async () => {
  const { send } = importCalls(() => ({ app, accountId }));
  const large = await send(new Uint8Array(10 * 1024 * 1024 + 1).fill(65), 'big.csv', accountId);
  expect(large.status).toBe(413);
  const allowed = await send(new Uint8Array(10 * 1024 * 1024).fill(65), 'big.csv', accountId);
  expect(allowed.status).toBe(422);
});

it('takes 50,000 rows and not one more', { timeout: 180_000, skip: quick }, async () => {
  const { send } = importCalls(() => ({ app, accountId }));
  const text = (count: number) =>
    `Date,Description,Amount\n${Array.from({ length: count }, (_, i) => `2026-01-02,ROW ${i} X,-1.00\n`).join('')}`;
  const over = await send(bytes(text(50_001)), 'own.csv', accountId);
  expect(over.status).toBe(422);
  expect(await over.text()).toContain('more than 50,000 lines');
  expect(await call('GET', '')).toMatchObject({ items: [] });
  expect(await upload(text(50_000))).toMatchObject({ counts: { added: 50_000 } });
});

it('throws the text of a file away with its import', async () => {
  const { id } = await upload('signed.csv');
  await call('DELETE', `/${id}`, undefined, 204);
  expect(db.select().from(importBatches).get()).toMatchObject({
    ...{ status: 'discarded', preview: null },
  });
});

it('lists imports without reading their rows', async () => {
  const { id } = await upload('signed.csv');
  // What is not JSON would fail to be read.
  db.run(`update import_batches set preview = 'not json'`);
  const { items } = await call<{ items: ImportBatch[] }>('GET', '');
  expect(items).toMatchObject([{ id, accountIds: [accountId] }]);
});
