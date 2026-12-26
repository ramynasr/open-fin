import { describe, expect, it } from 'vitest';
import type { Db } from '../../db/client.ts';
import {
  expectedRefunds,
  importBatches,
  notificationRules,
  recurringSeries,
  rules,
  savedFilters,
  savedReports,
  tags,
  trackers,
} from '../../db/schema/index.ts';
import type { Usage } from '../../shared/records.ts';
import { refuseTakenName } from './names.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
  createTestDb,
} from './testing.ts';
import { updateTransactions } from './transactions.ts';
import { countByTag, readUsage, usedPayees } from './usage.ts';

it('counts the records that refer to a category, a payee or a tag', () => {
  const db = createTestDb();
  const accountId = addAccount(db).id;
  const [categoryId, payeeId] = [addCategory(db, 'Food').id, addPayee(db, 'Grocer').id];
  const tagId = addTag(db, 'Trip').id;
  const both = { accountId, categoryId, payeeId, amount: -1 };
  db.insert(recurringSeries)
    .values({
      ...both,
      name: 'S',
      kind: 'bill',
      schedule: { every: 'once' },
      startDate: '2026-01-01',
    })
    .run();
  db.insert(expectedRefunds)
    .values({ ...both, expectedDate: '2026-02-01' })
    .run();
  const actions = { categoryId, payeeName: 'GROCER', addTagIds: [tagId] };
  db.insert(rules).values({ name: 'R', conditions: {}, actions }).run();
  db.insert(savedFilters)
    .values({ name: 'F', filter: { payeeIds: [payeeId], tagIds: [tagId] } })
    .run();
  db.insert(notificationRules)
    .values({ kind: 'large_expense', settings: { categoryIds: [categoryId] } })
    .run();
  const preview = [{ categoryId, payeeId, tagIds: [tagId] }];
  db.insert(importBatches).values({ source: 'file', status: 'preview', preview }).run();

  const used = (kind: 'category' | 'payee' | 'tag', id: string) =>
    Object.fromEntries(Object.entries(readUsage(db, kind, id)).filter(([, count]) => count > 0));
  expect(used('category', categoryId)).toEqual({
    rules: 1,
    recurring: 1,
    refunds: 1,
    notifications: 1,
  });
  expect(used('payee', payeeId)).toEqual({ rules: 1, recurring: 1, refunds: 1, savedFilters: 1 });
  expect(used('tag', tagId)).toEqual({ rules: 1, savedFilters: 1 });
});

it('counts a rule once that has a record in its conditions and its actions', () => {
  const db = createTestDb();
  const { id } = addTag(db, 'Trip');
  const conditions = { tagIds: [id] } as never;
  db.insert(rules)
    .values({ name: 'R', conditions, actions: { addTagIds: [id] } })
    .run();
  expect(readUsage(db, 'tag', id).rules).toBe(1);
});

it('counts transactions as the owner sees them: a split once, and deleted ones apart', () => {
  const db = createTestDb();
  const accountId = addAccount(db).id;
  const [categoryId, payeeId] = [addCategory(db, 'Food').id, addPayee(db, 'Grocer').id];
  const [trip, gift] = [addTag(db, 'Trip').id, addTag(db, 'Gift').id];
  const count = () => ({
    category: readUsage(db, 'category', categoryId).transactions,
    payee: readUsage(db, 'payee', payeeId).transactions,
    tags: [trip, gift].map((id) => readUsage(db, 'tag', id).transactions),
    byTag: [trip, gift].map((id) => countByTag(db).get(id) ?? 0),
  });
  const inBin = () => [
    readUsage(db, 'category', categoryId).inBin,
    readUsage(db, 'payee', payeeId).inBin,
    ...[trip, gift].map((id) => readUsage(db, 'tag', id).inBin),
  ];
  const one = { accountId, amount: -3, payeeId };
  addTransaction(db, { ...one, categoryId, tagIds: [trip] });
  const split = addTransaction(db, {
    ...one,
    // On the whole and on a part, and in two parts.
    tagIds: [trip],
    parts: [
      { amount: -1, categoryId, tagIds: [trip, gift] },
      { amount: -2, categoryId, tagIds: [gift] },
    ],
  });
  expect(count()).toEqual({ category: 2, payee: 2, tags: [2, 1], byTag: [2, 1] });
  expect(inBin()).toEqual([0, 0, 0, 0]);
  updateTransactions(db, [split.id], { deletedAt: '2026-03-11T00:00:00Z' }, 'manual');
  expect(count()).toEqual({ category: 1, payee: 1, tags: [1, 0], byTag: [1, 0] });
  expect(inBin()).toEqual([1, 1, 1, 1]);
});

it('takes names for the same that differ only by case, accents or space around them', () => {
  const db = createTestDb();
  const summer = addTag(db, 'Été');
  for (const name of ['été', ' ETE ', 'E\u0301te\u0301']) {
    expect(() => refuseTakenName(db, tags, name)).toThrow('“Été” already exists');
  }
  expect(() => refuseTakenName(db, tags, 'Étés')).not.toThrow();
  expect(() => refuseTakenName(db, tags, 'ETE', { self: summer })).not.toThrow();
  expect(() => refuseTakenName(db, tags, 'かき')).not.toThrow();
  addTag(db, 'かぎ');
  expect(() => refuseTakenName(db, tags, 'かき'), 'another word').not.toThrow();
});

it('lets two that differ by accents already be written differently, but not alike', () => {
  const db = createTestDb();
  const [accented, plain] = [addTag(db, 'Été'), addTag(db, 'Ete')];
  expect(() => refuseTakenName(db, tags, 'ÉTÉ', { self: accented })).not.toThrow();
  expect(() => refuseTakenName(db, tags, 'ETE', { self: plain })).not.toThrow();
  expect(() => refuseTakenName(db, tags, 'ete', { self: accented })).toThrow('“Ete” already');
  expect(() => refuseTakenName(db, tags, 'été', { self: plain })).toThrow('“Été” already');
});

describe('a payee is used', () => {
  interface Records {
    accountId: string;
    payeeId: string;
  }
  /** One record of each kind that can refer to a payee. Only a category has the two left out. */
  const refer: Record<Exclude<keyof Usage, 'payees' | 'planned'>, (db: Db, by: Records) => void> = {
    transactions: (db, by) => void addTransaction(db, { ...by, amount: -1 }),
    inBin: (db, by) =>
      void addTransaction(db, { ...by, amount: -1, deletedAt: '2026-03-11T00:00:00Z' }),
    rules: (db) =>
      void db
        .insert(rules)
        .values({ name: 'R', conditions: {}, actions: { payeeName: 'grocer' } })
        .run(),
    trackers: (db, { payeeId }) =>
      void db
        .insert(trackers)
        .values({ name: 'T', kind: 'payee', itemIds: [payeeId] })
        .run(),
    recurring: (db, by) =>
      void db
        .insert(recurringSeries)
        .values({
          ...{ ...by, name: 'S', kind: 'bill', amount: -1 },
          ...{ schedule: { every: 'once' }, startDate: '2026-01-01' },
        })
        .run(),
    refunds: (db, by) =>
      void db
        .insert(expectedRefunds)
        .values({ ...by, amount: 1, expectedDate: '2026-02-01' })
        .run(),
    savedFilters: (db, { payeeId }) =>
      void db
        .insert(savedFilters)
        .values({ name: 'F', filter: { payeeIds: [payeeId] } })
        .run(),
    savedReports: (db, { payeeId }) =>
      void db
        .insert(savedReports)
        .values({ name: 'P', config: { filter: { payeeIds: [payeeId] } } })
        .run(),
    notifications: (db, { payeeId }) =>
      void db
        .insert(notificationRules)
        .values({ kind: 'large_expense', settings: { payeeIds: [payeeId] } })
        .run(),
  };

  it.each(Object.keys(refer) as (keyof typeof refer)[])('by %s alone', (kind) => {
    const db = createTestDb();
    const by = { accountId: addAccount(db).id, payeeId: addPayee(db, 'Grocer').id };
    addPayee(db, 'Other');
    expect(usedPayees(db)).toEqual(new Set());
    refer[kind](db, by);
    expect(readUsage(db, 'payee', by.payeeId)[kind]).toBe(1);
    expect(usedPayees(db)).toEqual(new Set([by.payeeId]));
  });
});
