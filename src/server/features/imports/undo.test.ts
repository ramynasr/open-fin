import { eq, getTableName, type Table } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  accounts,
  accountBalanceAnchors as anchors,
  attachments,
  categories,
  expectedRefunds,
  goalEntries,
  goals,
  importProfiles,
  importTombstones,
  payeeAliases,
  payees,
  recurringOccurrences,
  rules,
  tags,
  transactionExternalIds,
  transactions,
  transactionTags,
  transfers,
} from '../../../db/schema/index.ts';
import type { AccountDetail } from '../../../shared/accounts.ts';
import type { GoalDetail } from '../../../shared/goals.ts';
import type { ImportProfile, UndoPlan } from '../../../shared/imports.ts';
import { saveAnchor, setOpeningBalance } from '../../lib/anchors.ts';
import { goalsInPlan } from '../../lib/goals.ts';
import { accountBalance } from '../../lib/ledger.ts';
import { quick } from '../../lib/test-mode.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  requester,
  testApp,
} from '../../lib/testing.ts';
import {
  createTransaction,
  setParts,
  updateEach,
  updateTransactions,
} from '../../lib/transactions.ts';
import { deleteAccount } from '../accounts/service.ts';
import { importCalls, negates, nothing, statement } from './testing.ts';

let { app, db } = testApp();
let accountId: string;
beforeEach(() => {
  ({ app, db } = testApp());
  accountId = addAccount(db, { name: 'Everyday' }).id;
});
const { call, upload, commit, undo, confirm, importFile, refused, setUp, decide } = importCalls(
  () => ({
    app,
    accountId,
  }),
);

const all = () => db.select().from(transactions).orderBy(transactions.date).all();
const read = (id = '') =>
  db.select().from(transactions).where(eq(transactions.id, id)).get() ?? expect.fail('gone');
const add = (values: Partial<Parameters<typeof createTransaction>[1]>) =>
  createTransaction(db, { accountId, date: '2026-03-04', amount: -8417, ...values }, 'manual');
const change = (id = '', changes = {}) => updateTransactions(db, [id], changes, 'manual');
const remove = (id = '') => change(id, { deletedAt: '2026-04-01T00:00:00Z' });
const account = (id = accountId) => db.select().from(accounts).where(eq(accounts.id, id)).get();
const balances = () =>
  db
    .select()
    .from(anchors)
    .orderBy(anchors.date)
    .all()
    .map(({ date, balance }) => [date, balance]);
/** The balances that the page of the account lists as corrections. */
const corrections = async () => {
  const { body } = await requester(app, '/api/accounts')('GET', `/${accountId}`);
  return (body as AccountDetail).corrections.map(({ date, balance, source }) => [
    ...[date, balance, source],
  ]);
};

/** How many balances the question before an undo says will go. */
const balancesToGo = async (id: string) => (await call<UndoPlan>('GET', `/${id}/undo`)).balances;

/** Everything an import can touch. */
const tables: Table[] = [
  ...[transactions, transactionExternalIds, transactionTags, transfers, importTombstones],
  ...[anchors, accounts, payees, payeeAliases, categories, tags, importProfiles],
];
const dump = () =>
  Object.fromEntries(
    tables.map((table) => [
      getTableName(table),
      db
        .select()
        .from(table)
        .all()
        .map(({ updatedAt: _, ...row }) => row)
        .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)),
    ]),
  );

describe('undoing', () => {
  it('takes away everything the import added', async () => {
    saveAnchor(db, { accountId, date: '2026-03-16', balance: 1, source: 'import' });
    addPayee(db, 'Copper Kite Cinema');
    const before = db.select().from(payees).all();
    const { id } = await importFile('signed.csv');
    expect(await call<UndoPlan>('GET', `/${id}/undo`)).toEqual({
      ...{
        editedPlan: expect.any(String),
        removed: 7,
        edited: 0,
        goalEntries: { withdrawals: 0, contributions: 0 },
        refunds: 0,
        payments: 0,
        restored: 0,
        deletedAgain: 0,
        balances: 1,
        way: { name: null, isForgotten: true, nameBefore: null, losesName: false },
        blockedBy: [],
      },
    });
    expect(await undo(id)).toMatchObject({ status: 'undone' });
    expect(all()).toEqual([]);
    expect(db.select().from(payees).all()).toEqual(before);
    expect(db.select().from(anchors).all()).toMatchObject([{ balance: 1 }]);
    expect(db.select().from(accounts).get()?.importedThrough).toBeNull();
    expect((await refused('POST', `/${id}/undo`)).code).toBe('not_committed');
    expect((await upload('signed.csv')).counts).toMatchObject({ added: 7 });
  });

  it('asks about what the owner has worked on since', async () => {
    const { id } = await importFile('signed.csv');
    const [pay, grocer, cafe, , books, hydro] = all().map((row) => row.id) as string[];
    change(pay, { reviewed: true });
    change(grocer, { notes: 'Mine' });
    change(cafe, { amount: -500 });
    setParts(db, books ?? '', [{ amount: -3000 }, { amount: -120 }], 'manual');
    const other = add({ accountId: addAccount(db, { name: 'Other' }).id, amount: 9640 }).id;
    db.insert(transfers)
      .values({ outTransactionId: hydro ?? '', inTransactionId: other })
      .run();
    expect(await call('GET', `/${id}/undo`)).toMatchObject({ removed: 3, edited: 4 });
    expect((await refused('POST', `/${id}/undo`, {}, 409)).code).toBe('edited_since');
    await undo(id, 'keep');
    const kept = all().filter((row) => row.accountId === accountId && !row.parentId);
    expect(kept.map((row) => row.id).toSorted()).toEqual([grocer, cafe, books, hydro].toSorted());
    expect((await upload('signed.csv')).counts).toMatchObject({ duplicate: 4, added: 3 });
  });

  it('removes edited ones too when told to', async () => {
    const { id } = await importFile('signed.csv');
    updateTransactions(db, [all()[1]?.id ?? ''], { notes: 'Mine' }, 'manual');
    await undo(id, 'remove');
    expect(all()).toEqual([]);
  });

  it('leaves what the owner changed on a matched row', async () => {
    const mine = add({ date: '2026-03-03' });
    const { id } = await importFile('signed.csv');
    const payeeId = addPayee(db, 'Corner Shop').id;
    updateTransactions(db, [mine.id], { payeeId, notes: 'Mine' }, 'manual');
    await undo(id);
    expect(read(mine.id)).toMatchObject({ payeeId, notes: 'Mine', originalDescription: null });
  });

  it('leaves the amount of a matched row that was split or linked since', async () => {
    await importFile('pending.csv');
    const { id } = await importFile('pending-posted.csv');
    const [, meal] = all();
    setParts(db, meal?.id ?? '', [{ amount: -7000 }, { amount: -150 }], 'manual');
    await undo(id);
    expect(read(meal?.id ?? ''), 'its parts add up to it').toMatchObject({ amount: -7150 });
  });

  it('keeps payees, categories and tags that are in use by now', async () => {
    const { id, categories: paths } = await upload('decimal-comma.csv');
    const create = paths.map(({ path }) => ({ path, categoryId: null, create: true }));
    await setUp(id, { categories: create });
    await commit(id);
    const [payee, other] = db.select().from(payees).all();
    const category = db.select().from(categories).all().at(-1);
    if (!payee || !other || !category) throw new Error('Nothing was added');
    add({ payeeId: payee.id });
    const actions = { categoryId: category.id };
    db.insert(rules).values({ name: 'Mine', conditions: {}, actions }).run();
    await undo(id);
    expect(db.select().from(payees).all()).toEqual([payee]);
    const kept = db.select().from(categories).all();
    expect(kept.map((row) => row.id)).toContain(category.id);
    expect(kept).toHaveLength(category.parentId ? 2 : 1);
  });

  it('remembers what the owner had deleted', async () => {
    const { id } = await importFile('bank-sgml.ofx');
    updateTransactions(db, [all()[0]?.id ?? ''], { deletedAt: '2026-04-01T00:00:00Z' }, 'manual');
    await undo(id);
    expect(all()).toEqual([]);
    const next = await upload('bank-sgml.ofx');
    expect(next.counts).toEqual({ ...nothing, added: 3, deleted: 1 });
    await decide(next.id, {
      action: 'add',
      rows: { proposal: 'deleted', except: [] },
    });
    expect((await commit(next.id)).counts).toMatchObject({ added: 4 });
    await undo(next.id);
    expect((await upload('bank-sgml.ofx')).counts).toMatchObject({ added: 3, deleted: 1 });
  });

  it('starts with the latest import that builds on this one', async () => {
    const first = await importFile('pending.csv');
    const second = await importFile('pending-posted.csv');
    const plan = await call<UndoPlan>('GET', `/${first.id}/undo`);
    expect(plan.blockedBy).toMatchObject([{ id: second.id, fileName: 'pending-posted.csv' }]);
    expect((await refused('POST', `/${first.id}/undo`, {}, 409)).code).toBe('later_import');
    await undo(second.id);
    await undo(first.id);
    expect(all()).toEqual([]);
  });
});

describe('an entry of a goal that names an imported transaction', () => {
  let goalId: string;
  beforeEach(() => {
    ({ id: goalId } = db
      .insert(goals)
      .values({ name: 'Books', targetAmount: 50_000, startDate: '2026-02-01', accountId })
      .returning()
      .get());
    enter({ date: '2026-02-01', amount: 20_000, kind: 'contribute' });
  });
  const enter = (values: Pick<typeof goalEntries.$inferInsert, 'date' | 'amount' | 'kind'>) =>
    db
      .insert(goalEntries)
      .values({ ...values, goalId, accountId })
      .returning()
      .get();
  /** Names a purchase of the import in a withdrawal for the goal. */
  function buy({ id, date, amount } = all().find((row) => row.amount < 0) ?? expect.fail('none')) {
    const entry = enter({ date, amount: -amount, kind: 'withdraw_spent' });
    link(entry.id, id);
    return { entryId: entry.id, transactionId: id, amount: -amount };
  }
  const link = (entryId: string, transactionId: string) =>
    db.update(goalEntries).set({ transactionId }).where(eq(goalEntries.id, entryId)).run();
  const entries = () => db.select().from(goalEntries).orderBy(goalEntries.id).all();
  const planOf = (id: string) => call<UndoPlan>('GET', `/${id}/undo`);
  /** The goal as its page shows it, without what the balance of the account changes. */
  async function figures() {
    const response = await app.request(`/api/goals/${goalId}`);
    const { accounts: _, ...goal } = ((await response.json()) as GoalDetail).goal;
    return goal;
  }

  it('is asked about, and stays without the link when the transaction goes', async () => {
    const { id } = await importFile('signed.csv');
    const { entryId, transactionId, amount } = buy();
    expect(await planOf(id)).toMatchObject({
      ...{ removed: 6, edited: 1, goalEntries: { withdrawals: 1, contributions: 0 } },
    });
    expect((await refused('POST', `/${id}/undo`, {}, 409)).code).toBe('edited_since');
    const bought = () => goalsInPlan(db, '2026-03', '2026-03-31').flatMap((goal) => goal.purchases);
    expect(bought()).toEqual([{ transactionId, amount }]);

    const [before, goal] = [entries(), await figures()];
    await undo(id, 'remove');
    expect(all()).toEqual([]);
    expect(entries()).toEqual(
      before.map((entry) => (entry.id === entryId ? { ...entry, transactionId: null } : entry)),
    );
    expect(await figures()).toEqual(goal);
    expect(bought()).toEqual([]);

    // The same purchase comes again, but only the owner knows that the entry is about it.
    expect((await importFile('signed.csv')).counts).toMatchObject({ added: 7 });
    expect(entries().map((entry) => entry.transactionId)).toEqual([null, null]);
    expect(bought()).toEqual([]);
  });

  it('keeps the link when the transaction stays, also when it is imported again', async () => {
    const { id } = await importFile('signed.csv');
    const { transactionId } = buy();
    await undo(id, 'keep');
    expect(all().map((row) => row.id)).toEqual([transactionId]);
    expect((await importFile('signed.csv')).counts).toMatchObject({ duplicate: 1, added: 6 });
    expect(entries().map((entry) => entry.transactionId)).toEqual([null, transactionId]);
  });

  it('is asked about again when it was made after the question', async () => {
    const { id } = await importFile('signed.csv');
    change(all()[0]?.id, { notes: 'Mine' });
    const { editedPlan } = await planOf(id);
    const [first] = entries();
    link(first?.id ?? '', all()[0]?.id ?? '');
    expect(await planOf(id)).toMatchObject({ goalEntries: { withdrawals: 0, contributions: 1 } });
    const choice = { edited: 'remove', expect: editedPlan };
    expect((await refused('POST', `/${id}/undo`, choice, 409)).code).toBe('edited_since');
    expect(all()).toHaveLength(7);
  });

  it('is asked about for a row that the import brought back, and is no news if it was there', async () => {
    const first = await importFile('bank-sgml.ofx');
    const { entryId, transactionId } = buy();
    remove(transactionId);
    const bringBack = async () => {
      const { id } = await upload('bank-sgml.ofx');
      await decide(id, { action: 'add', rows: { proposal: 'deleted', except: [] } });
      expect((await commit(id)).counts).toMatchObject({ restored: 1 });
      return id;
    };
    const second = await bringBack();
    expect(await planOf(second)).toMatchObject({ edited: 0, deletedAgain: 1 });
    await undo(second);
    expect(read(transactionId).deletedAt).not.toBeNull();
    expect(entries().find((entry) => entry.id === entryId)?.transactionId).toBe(transactionId);

    db.update(goalEntries).set({ transactionId: null }).run();
    const third = await bringBack();
    link(entryId, transactionId);
    expect(await planOf(third)).toMatchObject({ edited: 1, deletedAgain: 0 });
    expect(first.id).not.toBe(third);
  });

  it('is asked about for a row that was deleted, which can still be restored', async () => {
    const { id } = await importFile('bank-sgml.ofx');
    const { entryId, transactionId } = buy();
    remove(transactionId);
    const linkOf = () => entries().find((entry) => entry.id === entryId)?.transactionId;
    expect(await planOf(id)).toMatchObject({ edited: 1, goalEntries: { withdrawals: 1 } });
    await undo(id, 'keep');
    expect(all().map((row) => row.id)).toEqual([transactionId]);
    expect(read(transactionId).deletedAt).not.toBeNull();
    expect(linkOf()).toBe(transactionId);
    const again = await importFile('bank-sgml.ofx');
    expect(again.counts).toMatchObject({ added: 3, deleted: 1 });
  });

  it('is not needed to remember what was deleted, when it goes after all', async () => {
    const { id } = await importFile('bank-sgml.ofx');
    remove(buy().transactionId);
    await undo(id, 'remove');
    expect(all()).toEqual([]);
    expect(entries().map((entry) => entry.transactionId)).toEqual([null, null]);
    expect((await upload('bank-sgml.ofx')).counts).toMatchObject({ added: 3, deleted: 1 });
  });

  it('goes with a pending purchase that a later import posts', async () => {
    await importFile('pending.csv');
    const { transactionId } = buy(all()[1]);
    const { id } = await importFile('pending-posted.csv');
    expect(read(transactionId).status).toBe('cleared');
    expect(await planOf(id)).toMatchObject({ edited: 0, restored: expect.any(Number) });
    await undo(id);
    expect(entries().map((entry) => entry.transactionId)).toEqual([null, transactionId]);
  });
});

it('takes the balance off the page of the account, which shows it when an older row changes', async () => {
  const [first, later] = [
    ['2026-03-16', 507_873, 'import'],
    ['2026-03-23', 498_593, 'import'],
  ];
  const around = () =>
    ['2026-03-15', '2026-03-16'].map((day) => accountBalance(db, accountId, day));
  // Without a balance from before, the days before that of the file are worked out from it.
  setOpeningBalance(db, accountId, '2026-03-01', 100_000);
  expect(await corrections()).toEqual([]);
  const one = await importFile('signed.csv');
  expect(await corrections()).toEqual([first]);
  expect(around()).toEqual([292_873, 507_873]);

  change(all()[1]?.id, { amount: -10_000 });
  expect(around(), 'the balance of the bank stays').toEqual([291_290, 507_873]);
  expect(await corrections()).toEqual([first]);

  const two = await importFile('signed-later.csv');
  expect(await corrections()).toEqual([later, first]);
  await undo(two.id);
  expect(await corrections()).toEqual([first]);
  await undo(one.id, 'keep');
  expect(await corrections()).toEqual([]);
});

describe('several imports of one account', () => {
  beforeEach(() => {
    saveAnchor(db, { accountId, date: '2026-02-28', balance: 10_000, source: 'manual' });
  });
  const first = statement([['A1', '2026-03-03', '-5.00', 'SHOP']], { balance: '95.00' });
  const second = statement(
    [
      ['A1', '2026-03-03', '-5.00', 'SHOP'],
      ['A2', '2026-03-31', '-20.00', 'LATE'],
    ],
    { balance: '75.00' },
  );

  it('leave nothing behind when the latest goes first', async () => {
    const before = dump();
    const one = await importFile(first);
    const between = dump();
    const two = await importFile(second);
    expect(accountBalance(db, accountId, '2026-03-31')).toBe(7500);
    await undo(two.id);
    expect(dump()).toEqual(between);
    await undo(one.id);
    expect(dump()).toEqual(before);
    expect(accountBalance(db, accountId, '2026-03-31')).toBe(10_000);
  });

  it('leave one balance for a day on the page of the account, that of the latest', async () => {
    const own = ['2026-02-28', 10_000, 'manual'];
    await importFile(first);
    expect(await corrections()).toEqual([['2026-03-31', 9500, 'import'], own]);
    const two = await importFile(second);
    expect(await corrections()).toEqual([['2026-03-31', 7500, 'import'], own]);
    await undo(two.id);
    expect(await corrections()).toEqual([['2026-03-31', 9500, 'import'], own]);
  });

  it('go in that order when both gave the balance of one day', async () => {
    const one = await importFile(first);
    const two = await importFile(second);
    const before = dump();
    const refusal = await refused('POST', `/${one.id}/undo`, {}, 409);
    expect(refusal).toMatchObject({ code: 'later_import', details: [{ id: two.id }] });
    expect(dump()).toEqual(before);
  });

  it('keep a balance that a later one gave as well', async () => {
    const one = await importFile(first);
    const two = await importFile(first);
    expect((await refused('POST', `/${one.id}/undo`, {}, 409)).code).toBe('later_import');
    await undo(two.id);
    expect(balances()).toEqual([
      ['2026-02-28', 10_000],
      ['2026-03-31', 9500],
    ]);
    await undo(one.id);
    expect(balances()).toEqual([['2026-02-28', 10_000]]);
  });

  it('put back the balance of a sync that came between them, which then stays', async () => {
    const synced = { accountId, date: '2026-03-31', balance: 9500, source: 'sync' } as const;
    const one = await importFile(first);
    saveAnchor(db, synced);
    const two = await importFile(first);
    const now = () => db.select().from(anchors).where(eq(anchors.date, synced.date)).all();
    expect(now()).toMatchObject([{ source: 'import' }]);
    expect(await balancesToGo(two.id)).toBe(1);
    await undo(two.id);
    expect(now()).toMatchObject([synced]);
    expect(await balancesToGo(one.id)).toBe(0);
    await undo(one.id);
    expect(now()).toMatchObject([synced]);
  });

  it('can go in any order when none builds on another', async () => {
    const before = dump();
    const header = 'Date,Description,Amount,Tags,Balance\n';
    const months = ['01', '02', '03'].map(
      (month) => `${header}2026-${month}-10,A,-1.00,trip,9.00\n2026-${month}-20,B,-2.00,,7.00\n`,
    );
    const ids: string[] = [];
    for (const file of months) ids.push((await importFile(file)).id);
    expect(account()?.importedThrough).toBe('2026-03-20');
    const [january = '', february = '', march = ''] = ids;
    await undo(january);
    expect(account()?.importedThrough).toBe('2026-03-20');
    await undo(march);
    expect(account()?.importedThrough, 'as far as February goes').toBe('2026-02-20');
    await undo(february);
    expect(dump()).toEqual(before);
  });

  it('overlap: the days of the one that stays still count', async () => {
    const header = 'Date,Description,Amount\n';
    const rows = ['2026-03-10,A,-1.00\n', '2026-03-20,B,-2.00\n', '2026-03-25,C,-3.00\n'];
    const before = dump();
    const one = await importFile(header + rows.join(''));
    const two = await importFile(header + rows.slice(0, 2).join(''));
    expect(two.counts).toMatchObject({ added: 0, duplicate: 2 });
    await undo(one.id);
    expect(account()?.importedThrough).toBe('2026-03-20');
    await undo(two.id);
    const { import_profiles: profiles, ...rest } = dump();
    expect({ ...rest, import_profiles: [] }).toEqual(before);
    expect(profiles).toHaveLength(0);
  });
});

describe('undoing brings everything back', () => {
  const file = [
    'Date,Description,Amount,Category,Tags,Notes,Balance',
    '2026-03-02,ALPHA MART,-10.00,New > Sub,trip,From the bank,90.00',
    '2026-03-03,BETA CAFE,-4.75,,trip,,85.25',
    '2026-03-03,BETA CAFE,-4.75,,,,80.50',
    '2026-03-05,GAMMA PAY,100.00,New > Pay,,,180.50\n',
  ].join('\n');
  const importIt = async () => {
    const { id, categories: paths } = await upload(file);
    const create = paths.map(({ path }) => ({ path, categoryId: null, create: true }));
    await setUp(id, { categories: create });
    expect((await commit(id)).counts).toMatchObject({ matched: 1, added: 3 });
    return id;
  };
  let mine: string;
  beforeEach(() => {
    mine = add({ date: '2026-03-04', amount: -1000, status: 'pending' }).id;
    saveAnchor(db, { accountId, date: '2026-03-05', balance: 5, source: 'import' });
  });

  it('to the last field', async () => {
    const before = dump();
    const id = await importIt();
    expect(read(mine)).toMatchObject({ status: 'cleared', notes: 'From the bank' });
    await undo(id);
    expect(dump()).toEqual(before);
  });

  it('but what the owner edited since', async () => {
    const before = dump();
    const id = await importIt();
    change(mine, { notes: 'Mine' });
    change(all().find(({ amount }) => amount === 10_000)?.id, { notes: 'Pay' });
    await undo(id, 'remove');
    const after = dump();
    const [row] = after.transactions ?? [];
    expect(row).toMatchObject({ id: mine, notes: 'Mine', manualFields: ['notes'] });
    Object.assign(row ?? {}, { notes: null, manualFields: [] });
    expect(after).toEqual(before);
  });

  it('but what the owner deleted since, which it remembers', async () => {
    const before = dump();
    const id = await importIt();
    remove(mine);
    remove(all().find(({ originalDescription }) => originalDescription === 'BETA CAFE')?.id);
    await undo(id);
    const { transactions: rows, import_tombstones: tombstones, ...rest } = dump();
    const { transactions: old, import_tombstones: none, ...others } = before;
    expect(rest).toEqual(others);
    expect(rows).toEqual([{ ...old?.[0], deletedAt: expect.any(String) }]);
    expect([none?.length, tombstones?.length]).toEqual([0, 2]);
    expect((await upload(file)).proposed).toMatchObject({ deleted: 2, new: 2 });
  });

  it('but a transfer the owner made of it since', async () => {
    const id = await importIt();
    const transfer = addCategory(db, 'Transfer', { kind: 'transfer' }).id;
    change(mine, { categoryId: transfer });
    const chosen = read(mine);
    expect(chosen).toMatchObject({ excludeFromPlan: true, excludeFromReports: true });
    await undo(id);
    expect(read(mine)).toMatchObject({
      ...{
        categoryId: transfer,
        categorySource: 'manual',
        derivedExclusions: chosen.derivedExclusions,
      },
      ...{ excludeFromPlan: true, excludeFromReports: true, status: 'pending' },
    });
  });

  it('but the amount of what was split since', async () => {
    const id = await importIt();
    setParts(db, mine, [{ amount: -600 }, { amount: -400 }], 'manual');
    await undo(id);
    expect(read(mine)).toMatchObject({ amount: -1000, status: 'pending', categoryId: null });
    expect(all().filter(({ parentId }) => parentId === mine)).toHaveLength(2);
  });
});

describe('undoing a transfer category that came with the file', () => {
  const file =
    'Date,Description,Amount,Category,Balance\n2026-03-02,A,-10.00,Move,90.00\n2026-03-05,G,1.00,,91.00\n';
  let mine: string;
  let id: string;
  let transfer: string;
  beforeEach(async () => {
    transfer = addCategory(db, 'Move', { kind: 'transfer' }).id;
    mine = add({ date: '2026-03-02', amount: -1000 }).id;
    ({ id } = await importFile(file));
    expect(read(mine)).toMatchObject({ categoryId: transfer, excludeFromReports: true });
  });
  const free = { excludeFromPlan: false, excludeFromReports: false, derivedExclusions: [] };

  it('takes its exclusions along', async () => {
    await undo(id);
    expect(read(mine)).toMatchObject({ categoryId: null, categorySource: null, ...free });
  });

  it('leaves the category when the owner came back to it', async () => {
    const other = addCategory(db, 'Food').id;
    change(mine, { categoryId: other });
    change(mine, { categoryId: transfer });
    await undo(id);
    expect(read(mine)).toMatchObject({ categoryId: transfer, categorySource: 'manual' });
  });

  it('leaves those of another transfer the owner chose since', async () => {
    const other = addCategory(db, 'Savings', { kind: 'transfer' }).id;
    change(mine, { categoryId: other });
    const chosen = read(mine);
    await undo(id);
    const { categoryId, categorySource, excludeFromPlan, excludeFromReports, derivedExclusions } =
      chosen;
    expect(read(mine)).toMatchObject({
      ...{ categoryId, categorySource, excludeFromPlan, excludeFromReports, derivedExclusions },
    });
    expect(chosen).toMatchObject({ categoryId: other, excludeFromPlan: true });
  });

  it('leaves none that belongs to no category when the owner changed one since', async () => {
    change(mine, { excludeFromPlan: false });
    await undo(id);
    expect(read(mine)).toMatchObject({ categoryId: null, ...free });
    expect(read(mine).manualFields).toEqual(['excludeFromPlan']);
  });
});

it('leaves the exclusions that a rule set since on a matched row', async () => {
  addCategory(db, 'Move', { kind: 'transfer' });
  const mine = add({ date: '2026-03-02', amount: -1000 }).id;
  const byRule = (exclusions: { excludeFromPlan: boolean }) =>
    updateEach(db, [{ id: mine, changes: {}, exclusions }], 'rule');
  byRule({ excludeFromPlan: true });
  const { id } = await importFile(
    'Date,Description,Amount,Category,Balance\n2026-03-02,A,-10.00,Move,90.00\n2026-03-05,G,1.00,,91.00\n',
  );
  expect(read(mine)).toMatchObject({
    ...{ excludeFromPlan: true, excludeFromReports: true },
    derivedExclusions: ['excludeFromReports'],
  });
  byRule({ excludeFromPlan: false });
  await undo(id);
  const { categoryId, excludeFromPlan, excludeFromReports, derivedExclusions } = read(mine);
  expect([categoryId, excludeFromPlan, excludeFromReports, derivedExclusions]).toEqual([
    ...[null, false, false, []],
  ]);
});

describe('undoing notices', () => {
  it.each([
    ['the plan section', { planSection: 'bill' }],
    ['the status', { status: 'pending' }],
    ['the cheque number', { checkNumber: '9' }],
    ['a flag', { flag: 'red' }],
  ])('%s', async (_, changes) => {
    const { id } = await importFile('signed.csv');
    change(all()[1]?.id, changes);
    expect(await call('GET', `/${id}/undo`)).toMatchObject({ removed: 6, edited: 1 });
    expect((await refused('POST', `/${id}/undo`, {}, 409)).code).toBe('edited_since');
  });

  it('a receipt', async () => {
    const { id } = await importFile('signed.csv');
    const file = { fileName: 'a.pdf', mimeType: 'application/pdf', size: 1, storageKey: 'a' };
    db.insert(attachments)
      .values({ transactionId: all()[1]?.id ?? '', ...file })
      .run();
    expect(await call('GET', `/${id}/undo`)).toMatchObject({ removed: 6, edited: 1 });
  });

  it('nothing in rows as the bank gave them', async () => {
    for (const file of ['bank-sgml.ofx', 'pending.csv']) {
      const { id } = await importFile(file);
      expect(await call('GET', `/${id}/undo`), file).toMatchObject({ edited: 0 });
      await undo(id);
    }
  });

  it('a transfer linked since, and keeps its day on both sides', async () => {
    const mine = add({ date: '2026-03-06', amount: -8417 }).id;
    const { id } = await importFile('signed.csv');
    expect(read(mine).date).toBe('2026-03-03');
    const other = addAccount(db, { name: 'Other' }).id;
    const inTransactionId = add({ accountId: other, date: '2026-03-03', amount: 8417 }).id;
    db.insert(transfers).values({ outTransactionId: mine, inTransactionId }).run();
    await undo(id);
    expect(read(mine)).toMatchObject({ date: '2026-03-03', originalDescription: null });
  });
});

describe('a side of a transfer that was deleted', () => {
  let mine: string;
  let other: string;
  beforeEach(async () => {
    await importFile('signed.csv');
    const row = all().find(({ amount }) => amount === -9640) ?? expect.fail('no such row');
    mine = row.id;
    const account = addAccount(db, { name: 'Other' }).id;
    other = add({ accountId: account, date: row.date, amount: 9640 }).id;
    db.insert(transfers).values({ outTransactionId: mine, inTransactionId: other }).run();
    const response = await app.request(`/api/transactions/${mine}`, { method: 'DELETE' });
    expect(response.ok, await response.text()).toBe(true);
  });
  const addBack = async () => {
    const { id } = await upload('signed.csv');
    const rows = { proposal: 'deleted', except: [] };
    await decide(id, { action: 'add', rows });
    expect((await commit(id)).counts).toMatchObject({ restored: 1 });
    return id;
  };
  const links = () => db.select().from(transfers).all();

  it('is linked again when an import brings it back, and remembers it when that is undone', async () => {
    const id = await addBack();
    expect(links()).toMatchObject([{ outTransactionId: mine, outAmount: null, inAmount: null }]);
    await undo(id);
    expect(read(mine).deletedAt).not.toBeNull();
    expect(links()).toMatchObject([{ outAmount: -9640, inAmount: 9640 }]);
  });

  it('is not linked again when the other side has another amount by now', async () => {
    change(other, { amount: 9000 });
    await addBack();
    expect(links()).toEqual([]);
  });
});

describe('rows of the import that are in the bin', () => {
  const planOf = (id: string) => call<UndoPlan>('GET', `/${id}/undo`);
  const files = () => db.select().from(attachments).all();
  const attach = (transactionId = '') =>
    db
      .insert(attachments)
      .values({
        ...{ transactionId, fileName: 'a.pdf', mimeType: 'application/pdf', size: 1 },
        storageKey: 'a',
      })
      .run();

  it('count among those that go when nobody worked on them', async () => {
    const { id } = await importFile('signed.csv');
    remove(all()[1]?.id);
    expect(await planOf(id)).toMatchObject({ removed: 7, edited: 0 });
    await undo(id);
    expect(all()).toEqual([]);
  });

  it('are asked about when the owner worked on them, and stay with their receipt', async () => {
    const { id } = await importFile('signed.csv');
    const [, grocer, cafe, , books, hydro] = all().map((row) => row.id) as string[];
    const worked = [grocer, cafe, books, hydro] as string[];
    attach(grocer);
    change(cafe, { notes: 'Mine' });
    setParts(db, books ?? '', [{ amount: -3000 }, { amount: -120 }], 'manual');
    change(hydro, { flag: 'red' });
    for (const one of worked) remove(one);
    expect(await planOf(id)).toMatchObject({ removed: 3, edited: 4 });
    expect((await refused('POST', `/${id}/undo`, {}, 409)).code).toBe('edited_since');
    expect(all().filter((row) => !row.parentId)).toHaveLength(7);

    expect(await undo(id, 'keep')).toMatchObject({ kept: 4 });
    const kept = all().filter((row) => !row.parentId);
    expect(kept.map((row) => row.id).toSorted()).toEqual(worked.toSorted());
    expect(kept.every((row) => row.deletedAt !== null)).toBe(true);
    expect(files()).toMatchObject([{ transactionId: grocer }]);
    // They stay deleted for the next file too.
    expect((await upload('signed.csv')).counts).toMatchObject({ added: 3, deleted: 4 });
  });

  it('go for good when the owner says so, and are remembered', async () => {
    const { id } = await importFile('signed.csv');
    const grocer = all()[1]?.id;
    attach(grocer);
    remove(grocer);
    await undo(id, 'remove');
    expect([all(), files()]).toEqual([[], []]);
    expect((await upload('signed.csv')).counts).toMatchObject({ added: 6, deleted: 1 });
  });

  it('are asked about again when they went there after the question', async () => {
    const { id } = await importFile('signed.csv');
    const grocer = all()[1]?.id;
    change(grocer, { notes: 'Mine' });
    const { editedPlan } = await planOf(id);
    remove(grocer);
    const choice = { edited: 'remove', expect: editedPlan };
    expect((await refused('POST', `/${id}/undo`, choice, 409)).code).toBe('edited_since');
  });

  it('are asked about for a transfer that comes back with them, also when both sides are there', async () => {
    const { id } = await importFile('signed.csv');
    const row = all().find(({ amount }) => amount === -9640) ?? expect.fail('no such row');
    const account = addAccount(db, { name: 'Other' }).id;
    const other = add({ accountId: account, date: row.date, amount: 9640 }).id;
    db.insert(transfers).values({ outTransactionId: row.id, inTransactionId: other }).run();
    const send = requester(app, '/api/transactions');
    await send('DELETE', `/${row.id}`);
    expect(await planOf(id)).toMatchObject({ removed: 6, edited: 1 });
    await send('DELETE', `/${other}`);
    expect(await planOf(id)).toMatchObject({ removed: 6, edited: 1 });
  });
});

it('keeps a transfer of two rows of one import, of which one is in the bin', async () => {
  const other = addAccount(db, { name: 'Other' }).id;
  const { id, routes } = await upload(
    'Date,Account,Description,Amount\n2026-03-02,CC-1,TO,-1.00\n2026-03-02,DD-2,FROM,1.00\n',
    null,
  );
  await confirm(id, {
    routes: routes.map(({ key, currency }, index) => ({
      ...{ key, currency, accountId: index ? other : accountId },
    })),
  });
  await commit(id);
  const [out, into] = [-100, 100].map(
    (sum) => all().find(({ amount }) => amount === sum)?.id ?? '',
  );
  db.insert(transfers)
    .values({ outTransactionId: out as string, inTransactionId: into as string })
    .run();
  await requester(app, '/api/transactions')('DELETE', `/${out}`);
  expect(await call('GET', `/${id}/undo`)).toMatchObject({ removed: 0, edited: 2 });
  await undo(id, 'keep');
  expect(db.select().from(transfers).all()).toHaveLength(1);
});

describe('deleted rows', () => {
  const twice: Parameters<typeof statement>[0] = [
    ['K1', '2026-03-03', '-5.00', 'CAFE'],
    ['K2', '2026-03-03', '-5.00', 'CAFE'],
  ];

  it('are remembered once each, so an equal purchase still comes back', async () => {
    const { id } = await importFile(statement(twice));
    remove(all()[0]?.id);
    await undo(id);
    expect(db.select().from(importTombstones).all()).toMatchObject([
      { source: 'file', externalId: 'K1', fingerprint: expect.any(String) },
    ]);
    expect((await importFile(statement(twice))).counts).toMatchObject({ added: 1, deleted: 1 });
    expect(all()).toHaveLength(1);
  });

  it('are not remembered by ids that they still have, when a later import is undone', async () => {
    const file = statement(twice.slice(0, 1));
    const first = await importFile(file);
    const second = await importFile('Date,Description,Amount\n2026-03-03,CAFE DOWNTOWN,-5.00\n');
    expect(second.counts).toMatchObject({ matched: 1 });
    const mine = all()[0]?.id;
    remove(mine);
    await undo(second.id);
    const facts = db.select().from(importTombstones).all();
    expect(facts.map(({ externalId }) => externalId)).not.toContain('K1');
    change(mine, { deletedAt: null });
    await undo(first.id);
    expect((await upload(file)).proposed).toMatchObject({ new: 1, deleted: 0 });
  });

  it('are no longer remembered when they are back and the owner keeps them', async () => {
    const { id } = await importFile(statement(twice.slice(0, 1)));
    remove(all()[0]?.id);
    await undo(id);
    const next = await upload(statement(twice.slice(0, 1)));
    await decide(next.id, { action: 'add', rows: { proposal: 'deleted', except: [] } });
    await commit(next.id);
    change(all()[0]?.id, { notes: 'Mine' });
    expect(await undo(next.id, 'keep')).toMatchObject({ kept: 1 });
    expect(db.select().from(importTombstones).all()).toEqual([]);
  });

  it('are remembered by what they say when they have no id', async () => {
    const { id } = await importFile('signed.csv');
    remove(all()[2]?.id);
    await undo(id);
    expect((await upload('signed.csv')).proposed).toMatchObject({ new: 6, deleted: 1 });
  });

  it('are remembered when they had been entered by hand', async () => {
    const mine = add({ date: '2026-03-03' });
    const { id } = await importFile('signed.csv');
    remove(mine.id);
    expect((await upload('signed.csv')).proposed).toMatchObject({ deleted: 1, new: 0 });
    await undo(id);
    expect((await upload('signed.csv')).proposed).toMatchObject({ deleted: 1, new: 6 });
    expect(read(mine.id)).toMatchObject({ fingerprint: null, originalDescription: null });
  });

  it('are remembered as many as they are, and forgotten again', { timeout: 180_000 }, async () => {
    const line = (index: number) => `2026-03-02,ROW ${index} X,-${index + 1}.00\n`;
    const count = quick ? 60 : 6000;
    const file = `Date,Description,Amount\n${Array.from({ length: count }, (_, i) => line(i)).join('')}`;
    const { id } = await importFile(file);
    updateTransactions(
      db,
      all().map((row) => row.id),
      { deletedAt: '2026-04-01T00:00:00Z' },
      'manual',
    );
    await undo(id);
    const next = await upload(file);
    if (next.blockers.length > 0) await confirm(next.id);
    const everything = { action: 'add' as const, rows: { proposal: 'deleted', except: [] } };
    await decide(next.id, everything);
    expect((await commit(next.id)).counts).toMatchObject({ added: count });
    expect(db.select().from(importTombstones).all()).toEqual([]);
    await undo(next.id);
    expect(db.select().from(importTombstones).all()).toHaveLength(count);
  });

  it('are forgotten with their account', async () => {
    const other = addAccount(db, { name: 'Other' }).id;
    const file =
      'Date,Account,Description,Amount\n2026-03-02,CC-1,ALPHA,-1.00\n2026-03-03,DD-2,BETA,-2.00\n';
    const start = async () => {
      const { id, routes } = await upload(file, null);
      const chosen = routes.map(({ key, currency }, index) => ({
        ...{ key, currency, accountId: index ? other : accountId },
      }));
      await confirm(id, { routes: chosen });
      return id;
    };
    const first = await start();
    await commit(first);
    for (const { id } of all()) remove(id);
    await undo(first);
    const second = await start();
    const everything = { action: 'add' as const, rows: { except: [] } };
    await decide(second, everything);
    await commit(second);
    deleteAccount(db, other, 'Other');
    expect(await undo(second)).toMatchObject({ status: 'undone' });
    expect(db.select().from(importTombstones).all()).toMatchObject([{ accountId }]);
  });
});

describe('the number of an account', () => {
  const file = (day: string, id: string) => statement([[id, day, '-5.00', 'SHOP']]);

  it('is forgotten with the import that brought it', async () => {
    const wrong = addAccount(db, { name: 'Wrong' }).id;
    const { id } = await importFile(file('2026-03-03', 'W1'), wrong);
    expect(account(wrong)?.importKeys).toEqual(['001']);
    await undo(id);
    expect(account(wrong)?.importKeys).toEqual([]);
    expect((await upload(file('2026-03-03', 'W1'))).routes).toMatchObject([{ accountId }]);
  });

  it('goes back to the account that had it before', async () => {
    const wrong = addAccount(db, { name: 'Wrong' }).id;
    await importFile(file('2026-03-03', 'W1'));
    const { id, routes } = await upload(file('2026-03-05', 'W2'));
    const [route] = routes;
    const moved = { key: route?.key, currency: route?.currency, accountId: wrong };
    await setUp(id, { routes: [moved] });
    await commit(id);
    expect([account()?.importKeys, account(wrong)?.importKeys]).toEqual([[], ['001']]);
    await undo(id);
    expect([account()?.importKeys, account(wrong)?.importKeys]).toEqual([['001'], []]);
  });

  it('stays while another import still uses it', async () => {
    const one = await importFile(file('2026-03-03', 'W1'));
    const two = await importFile(file('2026-03-05', 'W2'));
    await undo(one.id);
    expect(account()?.importKeys).toEqual(['001']);
    await undo(two.id);
    expect(account()?.importKeys).toEqual([]);
  });
});

it('forgets the mapping an import had saved, or brings back the one before', async () => {
  const names = async () =>
    (await call<{ items: ImportProfile[] }>('GET', '/profiles')).items.map(({ name, mapping }) => [
      name,
      negates(mapping),
    ]);
  const save = async (file: string, negate: boolean, profileName: string) => {
    const { id, mapping } = await upload(file);
    await confirm(id, { mapping: { ...mapping, negate } });
    await commit(id, { profileName });
    return id;
  };
  const wayOf = async (id: string) => (await call<UndoPlan>('GET', `/${id}/undo`)).way;
  const one = await save('signed.csv', false, 'Right');
  const two = await save('signed-later.csv', true, 'Wrong');
  expect(await names()).toEqual([['Wrong', true]]);
  expect(await wayOf(two)).toEqual({
    name: 'Wrong',
    isForgotten: false,
    nameBefore: 'Right',
    losesName: false,
  });
  const kept = { isForgotten: false, nameBefore: null, losesName: false };
  expect(await wayOf(one)).toEqual({ name: 'Wrong', ...kept });
  await undo(two);
  expect(await names()).toEqual([['Right', false]]);
  expect(await wayOf(one)).toEqual({
    name: 'Right',
    isForgotten: true,
    nameBefore: null,
    losesName: false,
  });
  await undo(one);
  expect(await names()).toEqual([]);
});

it('says that a saved way loses its only name', async () => {
  await importFile('signed.csv');
  const { id } = await upload('signed-later.csv');
  await commit(id, { profileName: 'Mine' });
  const { way } = await call<UndoPlan>('GET', `/${id}/undo`);
  expect(way).toEqual({ name: 'Mine', isForgotten: false, nameBefore: null, losesName: true });
  await undo(id);
  const { items } = await call<{ items: ImportProfile[] }>('GET', '/profiles');
  expect(items).toMatchObject([{ unnamed: { fileName: 'signed.csv' } }]);
});

it('says nothing of a saved way that the owner forgot, or that has no name but its account', async () => {
  const { id } = await importFile('signed.csv');
  const wayOf = async () => (await call<UndoPlan>('GET', `/${id}/undo`)).way;
  const way = { name: null, isForgotten: true, nameBefore: null, losesName: false };
  expect(await wayOf()).toEqual(way);
  db.delete(importProfiles).run();
  expect(await wayOf()).toBeNull();
});

it('puts back the balance from before two statements for one account and day', async () => {
  const day = '2026-03-31';
  const two = (balances: string[]) =>
    balances
      .map((balance, index) => statement([], { account: `00-${index}`, balance }))
      .join('')
      .replaceAll('</OFX><OFX>', '');
  const importBoth = async () => {
    const { id, routes } = await upload(two(['10.00', '20.00']), null);
    await setUp(id, { routes: routes.map(({ key, currency }) => ({ key, currency, accountId })) });
    await commit(id);
    return id;
  };
  const both = await importBoth();
  expect(await balancesToGo(both), 'one for the day').toBe(1);
  await undo(both);
  expect(balances()).toEqual([]);
  saveAnchor(db, { accountId, date: day, balance: 5, source: 'import' });
  await undo(await importBoth());
  expect(balances()).toEqual([[day, 5]]);
  // One that the owner gave since is theirs, also when it says the same.
  const id = await importBoth();
  const imported = balances()[0]?.[1] as number;
  saveAnchor(db, { accountId, date: day, balance: imported, source: 'manual' });
  expect(await balancesToGo(id)).toBe(0);
  await undo(id);
  expect(balances()).toEqual([[day, imported]]);
});

describe('a payee, category or tag that an import added', () => {
  const file =
    'Date,Description,Amount,Category,Tags\n2026-03-02,ALPHA MART,-10.00,New,Fresh\n2026-03-03,BETA CAFE,-4.00,New,Fresh\n';
  const importIt = async () => {
    const { id, categories: paths } = await upload(file);
    await setUp(id, {
      categories: paths.map(({ path }) => ({ path, categoryId: null, create: true })),
    });
    await commit(id);
    return id;
  };
  const later = () => new Promise((resolve) => setTimeout(resolve, 2));

  it('stays when the owner has worked on it, also when it looks as before', async () => {
    const id = await importIt();
    const [first, second] = db.select().from(payees).orderBy(payees.name).all();
    await later();
    const rename = (table: typeof payees | typeof tags, own: string, name: string) =>
      db.update(table).set({ name }).where(eq(table.id, own)).run();
    // Changed and set back by hand.
    rename(payees, first?.id ?? '', 'Something else');
    rename(payees, first?.id ?? '', first?.name ?? '');
    const [tag] = db.select().from(tags).all();
    rename(tags, tag?.id ?? '', 'My tag');
    db.update(categories).set({ colour: 'teal' }).run();
    await undo(id);
    expect(all()).toEqual([]);
    expect(db.select().from(payees).all()).toMatchObject([{ id: first?.id }]);
    expect(second).toBeDefined();
    expect(db.select().from(tags).all()).toMatchObject([{ name: 'My tag' }]);
    expect(db.select().from(categories).all()).toMatchObject([{ colour: 'teal' }]);
  });

  it('stays when another payee was merged into it', async () => {
    const id = await importIt();
    const [first] = db.select().from(payees).orderBy(payees.name).all();
    db.insert(payeeAliases)
      .values({ payeeId: first?.id ?? '', match: 'exact', pattern: 'Alpha' })
      .run();
    await undo(id);
    expect(db.select().from(payees).all()).toMatchObject([{ id: first?.id }]);
  });
});

describe('an import whose account is gone', () => {
  it('remembers a deleted match under the account it is in now', async () => {
    const gone = addAccount(db, { name: 'Gone' }).id;
    const mine = add({ accountId: gone, date: '2026-03-03', amount: -500 }).id;
    const own = (account: string, index: number) =>
      statement([[`K${index}`, `2026-03-0${index}`, '-5.00', 'CAFE']], { account });
    const text = `${own('00-1', 3)}${own('00-2', 4)}`.replace('</OFX><OFX>', '');
    const { id, routes } = await upload(text, null);
    const chosen = routes.map(({ key, currency }, index) => ({
      ...{ key, currency, accountId: index === 0 ? gone : accountId },
    }));
    await setUp(id, { routes: chosen });
    expect((await commit(id)).counts).toMatchObject({ matched: 1, added: 1 });
    change(mine, { accountId });
    remove(mine);
    deleteAccount(db, gone, 'Gone');
    await undo(id);
    expect(db.select().from(importTombstones).all()).toMatchObject([
      { rowId: mine, accountId, externalId: 'K3' },
    ]);
  });

  it('can be undone, and remembers rows under the account they are in now', async () => {
    const gone = addAccount(db, { name: 'Gone' }).id;
    const own = (account: string, index: number) =>
      statement([[`K${index}`, `2026-03-0${index}`, '-5.00', 'CAFE']], { account });
    const text = `${own('00-1', 3)}${own('00-2', 4)}`.replace('</OFX><OFX>', '');
    const { id, routes } = await upload(text, null);
    const chosen = routes.map(({ key, currency }, index) => ({
      ...{ key, currency, accountId: index === 0 ? gone : accountId },
    }));
    await setUp(id, { routes: chosen });
    await commit(id);
    const [first] = all();
    change(first?.id, { accountId });
    remove(first?.id);
    deleteAccount(db, gone, 'Gone');
    expect(await undo(id, 'remove')).toMatchObject({ status: 'undone', kept: 0 });
    expect(all()).toEqual([]);
    const facts = db.select().from(importTombstones).all();
    expect(facts.every((fact) => fact.accountId === accountId)).toBe(true);
    expect(facts).toMatchObject([{ rowId: first?.id }]);
  });
});

describe('what the owner chose to do with edited rows', () => {
  it('is about them as they were shown, and not about what was edited after that', async () => {
    const { id } = await importFile('signed.csv');
    const [pay, grocer] = all();
    change(pay?.id, { notes: 'Mine' });
    const shown = await call<UndoPlan>('GET', `/${id}/undo`);
    expect(shown).toMatchObject({ edited: 1, removed: 6 });
    const choose = (edited: string, expect: string) =>
      refused('POST', `/${id}/undo`, { edited, expect }, 409);
    // One more that was edited, and then more work on the same one.
    change(grocer?.id, { notes: 'Also mine' });
    expect(await choose('remove', shown.editedPlan)).toMatchObject({
      ...{ code: 'edited_since', details: { edited: 2 } },
    });
    const both = await call<UndoPlan>('GET', `/${id}/undo`);
    change(pay?.id, { notes: 'More' });
    expect((await choose('remove', both.editedPlan)).code).toBe('edited_since');
    expect((await choose('keep', both.editedPlan)).code).toBe('edited_since');
    expect(all()).toHaveLength(7);
    await call('POST', `/${id}/undo`, { edited: 'remove' }, 400);
    expect(await undo(id, 'keep')).toMatchObject({ kept: 2 });
    expect(await call('GET', `/${id}`), 'also later').toMatchObject({ status: 'undone', kept: 2 });
    expect(all()).toHaveLength(2);
  });

  it.each<[string, (transactionId: string) => void]>([
    [
      'a receipt',
      (transactionId) => {
        const file = { fileName: 'a.pdf', mimeType: 'application/pdf', size: 1, storageKey: 'a' };
        db.insert(attachments)
          .values({ transactionId, ...file })
          .run();
      },
    ],
    [
      'a tag',
      (transactionId) => {
        const tagId = addTag(db, 'Trip').id;
        db.insert(transactionTags).values({ transactionId, tagId }).run();
      },
    ],
    [
      'a transfer',
      (outTransactionId) => {
        const other = addAccount(db, { name: 'Other' }).id;
        const inTransactionId = add({ accountId: other }).id;
        db.insert(transfers).values({ outTransactionId, inTransactionId }).run();
      },
    ],
  ])('is asked again when %s was added after that', async (_, work) => {
    const { id } = await importFile('signed.csv');
    const [pay] = all();
    change(pay?.id, { notes: 'Mine' });
    const { editedPlan } = await call<UndoPlan>('GET', `/${id}/undo`);
    work(pay?.id ?? '');
    const choice = { edited: 'remove', expect: editedPlan };
    expect((await refused('POST', `/${id}/undo`, choice, 409)).code).toBe('edited_since');
  });

  it('is asked for a row that came back and that the owner has edited since', async () => {
    await importFile('signed.csv');
    const [pay, grocer] = all();
    for (const row of [pay, grocer]) remove(row?.id);
    const bringBack = async () => {
      const { id } = await upload('signed.csv');
      await decide(id, { action: 'add', rows: { proposal: 'deleted', except: [] } });
      expect((await commit(id)).counts).toMatchObject({ restored: 2 });
      return id;
    };
    const first = await bringBack();
    change(grocer?.id, { reviewed: true });
    expect(await call('GET', `/${first}/undo`), 'no work that is lost').toMatchObject({
      ...{ edited: 0, deletedAgain: 2 },
    });
    await undo(first);
    const second = await bringBack();
    change(pay?.id, { notes: 'Mine' });
    expect(await call('GET', `/${second}/undo`)).toMatchObject({ edited: 1, deletedAgain: 1 });
    expect((await refused('POST', `/${second}/undo`, {}, 409)).code).toBe('edited_since');
    expect(await undo(second, 'keep')).toMatchObject({ kept: 1 });
    expect([read(pay?.id).deletedAt, read(grocer?.id).deletedAt]).toEqual([
      null,
      expect.any(String),
    ]);
  });
});

describe('a refund whose credit was imported', () => {
  const refunds = () => db.select().from(expectedRefunds).all();
  /** Links the pay of the file, which stands in for money that comes back. */
  function wait() {
    const { id, amount, date } = all().find((row) => row.amount > 0) ?? expect.fail('none');
    db.insert(expectedRefunds)
      .values({ accountId, amount, expectedDate: date, transactionId: id })
      .run();
    return id;
  }
  const planOf = (id: string) => call<UndoPlan>('GET', `/${id}/undo`);

  it('is asked about, and is expected again when the credit goes', async () => {
    const { id } = await importFile('signed.csv');
    wait();
    const before = refunds();
    expect(await planOf(id)).toMatchObject({ removed: 6, edited: 1, refunds: 1 });
    expect((await refused('POST', `/${id}/undo`, {}, 409)).code).toBe('edited_since');
    await undo(id, 'remove');
    expect(all()).toEqual([]);
    expect(refunds()).toEqual(before.map((refund) => ({ ...refund, transactionId: null })));
    // Only the owner says that it is the same money when it comes again.
    await importFile('signed.csv');
    expect(refunds()[0]?.transactionId).toBeNull();
  });

  it('keeps its credit when that stays, also one that was deleted', async () => {
    const { id } = await importFile('signed.csv');
    const creditId = wait();
    remove(creditId);
    expect(await planOf(id)).toMatchObject({ edited: 1, refunds: 1 });
    await undo(id, 'keep');
    expect(all().map((row) => row.id)).toEqual([creditId]);
    expect(refunds()[0]?.transactionId).toBe(creditId);
  });

  it('is asked about again when it was linked after the question', async () => {
    const { id } = await importFile('signed.csv');
    change(all().find((row) => row.amount > 0)?.id, { notes: 'Mine' });
    const { editedPlan, refunds: count } = await planOf(id);
    expect(count).toBe(0);
    wait();
    const choice = { edited: 'remove', expect: editedPlan };
    expect((await refused('POST', `/${id}/undo`, choice, 409)).code).toBe('edited_since');
    expect(all()).toHaveLength(7);
  });
});

describe('a bill that an imported transaction pays', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-20T12:00:00'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const planOf = (id: string) => call<UndoPlan>('GET', `/${id}/undo`);
  const hydro = () => all().find((row) => row.amount === -9640);
  const bill = () =>
    db.select().from(recurringOccurrences).orderBy(recurringOccurrences.dueDate).get() ??
    expect.fail('no bill');
  /** A bill of the day that the file has its hydro payment on. */
  async function expectBill(payeeName: string) {
    const schedule = { every: 'month', interval: 1, days: [12] };
    const { status, body } = await requester(app, '/api/recurring')('POST', '', {
      ...{ kind: 'bill', payeeName, amount: -9640, accountId, schedule },
      startDate: '2026-03-12',
    });
    expect(status, JSON.stringify(body)).toBe(201);
  }
  const hydroName = () =>
    db
      .select()
      .from(payees)
      .where(eq(payees.id, hydro()?.payeeId ?? ''))
      .get()?.name ?? expect.fail('no payee');
  /** Links it by hand to the bill of somebody else, which nothing would find by itself. */
  async function linkByHand() {
    const path = `/occurrences/${bill().id}/link`;
    const body = { transactionId: hydro()?.id };
    expect((await requester(app, '/api/recurring')('POST', path, body)).status).toBe(200);
  }

  it('is due again without a question when the next import would pay it as well', async () => {
    const { id } = await importFile('signed.csv');
    await expectBill(hydroName());
    expect(hydro()?.recurringOccurrenceId).toBe(bill().id);
    expect(bill().status).toBe('paid');
    expect(await planOf(id)).toMatchObject({ removed: 7, edited: 0, payments: 0 });
    await undo(id);
    expect(bill().status).toBe('open');
    await importFile('signed.csv');
    expect(hydro()?.recurringOccurrenceId).toBe(bill().id);
    expect(bill().status).toBe('paid');
  });

  it('is asked about when the owner linked the two', async () => {
    const { id } = await importFile('signed.csv');
    await expectBill('Teal Water');
    const { editedPlan } = await planOf(id);
    await linkByHand();
    expect(await planOf(id)).toMatchObject({ removed: 6, edited: 1, payments: 1 });
    const early = { edited: 'remove', expect: editedPlan };
    expect((await refused('POST', `/${id}/undo`, early, 409)).code).toBe('edited_since');
    await undo(id, 'keep');
    expect(all().map((row) => row.recurringOccurrenceId)).toEqual([bill().id]);
    expect(bill().status).toBe('paid');
  });

  it('is due again when the owner lets the payment go', async () => {
    const { id } = await importFile('signed.csv');
    await expectBill('Teal Water');
    await linkByHand();
    await undo(id, 'remove');
    expect(all()).toEqual([]);
    expect(bill().status).toBe('open');
  });

  it('is asked about for a payment that was deleted, which has it back once restored', async () => {
    const { id } = await importFile('signed.csv');
    await expectBill('Teal Water');
    await linkByHand();
    await requester(app, '/api/transactions')('DELETE', `/${hydro()?.id}`);
    expect(hydro()).toMatchObject({ recurringOccurrenceId: bill().id });
    expect(bill().status).toBe('open');
    expect(await planOf(id)).toMatchObject({ edited: 1, payments: 1 });
  });
});
