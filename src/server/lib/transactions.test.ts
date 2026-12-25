import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../db/client.ts';
import {
  accounts,
  transactionExternalIds,
  transactions,
  transactionTags,
} from '../../db/schema/index.ts';
import { addAccount, addCategory, addPayee, addTag, createTestDb } from './testing.ts';
import { createTransaction, setParts, updateTransactions } from './transactions.ts';

let db: Db;
let accountId: string;
let food: string;
let transfer: string;
beforeEach(() => {
  db = createTestDb();
  accountId = addAccount(db).id;
  food = addCategory(db, 'Food').id;
  transfer = addCategory(db, 'Transfer', { kind: 'transfer' }).id;
});

const base = () => ({ accountId, date: '2026-03-10', amount: -1000 });
const read = (id: string) => {
  const row = db.select().from(transactions).where(eq(transactions.id, id)).get();
  if (!row) throw new Error('The row is gone');
  return row;
};
const partsOf = (id: string) =>
  db.select().from(transactions).where(eq(transactions.parentId, id)).all();
const tagsOf = (id: string) =>
  db
    .select()
    .from(transactionTags)
    .where(eq(transactionTags.transactionId, id))
    .all()
    .map((row) => row.tagId);
const excluded = { excludeFromPlan: true, excludeFromReports: true };
const counted = { excludeFromPlan: false, excludeFromReports: false };

describe('a split', () => {
  const parts = [{ amount: -700 }, { amount: -300 }];

  it('survives moving to another account and deleting the old one', () => {
    const { id } = createTransaction(db, { ...base(), parts }, 'import');
    const other = addAccount(db, { name: 'Other' }).id;
    updateTransactions(db, [id], { accountId: other, date: '2026-04-01' }, 'manual');
    db.delete(accounts).where(eq(accounts.id, accountId)).run();
    expect(read(id).accountId).toBe(other);
    expect(partsOf(id)).toMatchObject([
      { amount: -700, accountId: other, date: '2026-04-01' },
      { amount: -300, accountId: other, date: '2026-04-01' },
    ]);
  });

  it('must add up to its transaction', () => {
    const wrong = [{ amount: -700 }, { amount: -200 }];
    expect(() => createTransaction(db, { ...base(), parts: wrong }, 'manual')).toThrow(/add up/);
    expect(db.select().from(transactions).all(), 'nothing is left behind').toEqual([]);

    const { id } = createTransaction(db, { ...base(), parts }, 'manual');
    expect(() => setParts(db, id, wrong, 'manual')).toThrow(/add up/);
    expect(() => updateTransactions(db, [id], { amount: -900 }, 'manual')).toThrow(/split/);
    const [part] = partsOf(id);
    expect(() => updateTransactions(db, [part?.id ?? ''], { amount: 1 }, 'manual')).toThrow(
      /split/,
    );
  });

  it('can be replaced and undone', () => {
    const { id } = createTransaction(db, { ...base(), parts }, 'manual');
    setParts(db, id, [{ amount: -1000, categoryId: food }], 'manual');
    expect(partsOf(id)).toMatchObject([{ amount: -1000, categoryId: food }]);
    setParts(db, id, [], 'manual');
    expect(partsOf(id)).toEqual([]);
  });

  it('takes what belongs to the whole transaction only on the parent', () => {
    const { id } = createTransaction(db, { ...base(), parts }, 'manual');
    const [part] = partsOf(id);
    const change = () => updateTransactions(db, [part?.id ?? ''], { reviewed: true }, 'manual');
    expect(change).toThrow(/parent/);
  });
});

describe('transfer categories', () => {
  it('exclude a new transaction and each part that has one', () => {
    const { id } = createTransaction(
      db,
      {
        ...base(),
        parts: [
          { amount: -600, categoryId: transfer },
          { amount: -400, categoryId: food },
        ],
      },
      'import',
    );
    expect(partsOf(id)).toMatchObject([excluded, counted]);
    expect(createTransaction(db, { ...base(), categoryId: transfer }, 'rule')).toMatchObject(
      excluded,
    );
  });

  it('exclude a transaction moved into them and include it again when it leaves', () => {
    const { id } = createTransaction(db, { ...base(), categoryId: food }, 'import');
    updateTransactions(db, [id], { categoryId: transfer }, 'manual');
    expect(read(id)).toMatchObject(excluded);
    updateTransactions(db, [id], { categoryId: food }, 'manual');
    expect(read(id)).toMatchObject(counted);
  });

  it('count from a sub-category too', () => {
    const child = addCategory(db, 'Card payment', { parentId: transfer }).id;
    expect(createTransaction(db, { ...base(), categoryId: child }, 'import')).toMatchObject(
      excluded,
    );
  });

  it('give way to exclusions chosen in the same change or by hand before', () => {
    const chosen = { categoryId: transfer, excludeFromReports: false };
    const { id } = createTransaction(db, { ...base(), ...chosen }, 'manual');
    expect(read(id)).toMatchObject({ excludeFromPlan: true, excludeFromReports: false });
    updateTransactions(db, [id], { categoryId: food }, 'manual');
    expect(read(id)).toMatchObject({ excludeFromPlan: true, excludeFromReports: false });
  });
});

describe('fields set by hand', () => {
  it('are remembered, with who chose the category', () => {
    const payeeId = addPayee(db, 'Shop').id;
    const { id } = createTransaction(db, { ...base(), categoryId: food }, 'rule');
    expect(read(id)).toMatchObject({ manualFields: [], categorySource: 'rule' });
    updateTransactions(db, [id], { payeeId, notes: 'Lunch' }, 'manual');
    updateTransactions(db, [id], { categoryId: null, excludeFromPlan: true }, 'manual');
    expect(read(id)).toMatchObject({
      manualFields: ['payee', 'category', 'notes', 'exclusions'],
      categorySource: 'manual',
    });
  });

  it('are left alone by rules, unless the owner says otherwise', () => {
    const tag = addTag(db, 'Trip').id;
    const { id } = createTransaction(db, { ...base(), categoryId: food }, 'manual');
    const change = { categoryId: transfer, notes: 'Moved', addTagIds: [tag] };
    updateTransactions(db, [id], change, 'rule');
    expect(read(id)).toMatchObject({ categoryId: food, notes: 'Moved', ...counted });
    expect(tagsOf(id)).toEqual([tag]);

    updateTransactions(db, [id], change, 'rule', { overwriteManual: true });
    expect(read(id)).toMatchObject({
      categoryId: transfer,
      categorySource: 'rule',
      manualFields: [],
      ...excluded,
    });
  });

  it('include only what was filled in on a new transaction', () => {
    const { manualFields } = createTransaction(
      db,
      { ...base(), categoryId: null, notes: 'Cash', reviewed: true },
      'manual',
    );
    expect(manualFields).toEqual(['notes', 'reviewed']);
  });
});

it('replaces, adds and removes tags', () => {
  const [a, b, c] = ['A', 'B', 'C'].map((name) => addTag(db, name).id) as [string, string, string];
  const { id } = createTransaction(db, { ...base(), tagIds: [a] }, 'import');
  updateTransactions(db, [id], { addTagIds: [a, b], removeTagIds: [a] }, 'manual');
  expect(tagsOf(id)).toEqual([b]);
  updateTransactions(db, [id], { tagIds: [a, c] }, 'manual');
  expect(tagsOf(id).toSorted()).toEqual([a, c].toSorted());
});

it('reports the transactions it changed, naming the parent for a part', () => {
  const split = createTransaction(db, { ...base(), parts: [{ amount: -1000 }] }, 'import');
  const plain = createTransaction(db, base(), 'import');
  const ids = [plain.id, ...partsOf(split.id).map((part) => part.id)];
  expect(updateTransactions(db, ids, { categoryId: food }, 'manual').toSorted()).toEqual(
    [plain.id, split.id].toSorted(),
  );
  expect(updateTransactions(db, [plain.id], { categoryId: null }, 'rule'), 'nothing to do').toEqual(
    [],
  );
});

it('knows a transaction by several bank ids, each used once per account and source', () => {
  const externalIds = [
    { source: 'file', externalId: '42' },
    { source: 'provider', externalId: '42' },
  ];
  const { id } = createTransaction(db, { ...base(), externalIds }, 'import');
  expect(db.select().from(transactionExternalIds).all()).toMatchObject([
    { source: 'file', externalId: '42', transactionId: id, accountId },
    { source: 'provider', externalId: '42', transactionId: id, accountId },
  ]);
  const again = { ...base(), externalIds: externalIds.slice(0, 1) };
  expect(() => createTransaction(db, again, 'import')).toThrow(/UNIQUE/);
  expect(db.select().from(transactions).all()).toHaveLength(1);
});
