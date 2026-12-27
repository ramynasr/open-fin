import { describe, expect, it } from 'vitest';
import type { Db } from '../../db/client.ts';
import {
  expectedRefunds,
  importBatches,
  notificationRules,
  payees,
  plannedItems,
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
import { countByTag, readUsage, usedPayees, usedRecords } from './usage.ts';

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

describe('the used records of a kind', () => {
  /** One record of each kind for each place that can name one, and one that nothing names. */
  function fill(db: Db) {
    const accountId = addAccount(db).id;
    const all = { category: [] as string[], payee: [] as string[], tag: [] as string[] };
    const next = () => {
      const name = `R${all.tag.length}`;
      const own = {
        categoryId: addCategory(db, name).id,
        payeeId: addPayee(db, name).id,
        tagId: addTag(db, name).id,
      };
      all.category.push(own.categoryId);
      all.payee.push(own.payeeId);
      all.tag.push(own.tagId);
      return { ...own, name };
    };
    const lists = ({ categoryId, payeeId, tagId }: ReturnType<typeof next>) => ({
      ...{ categoryIds: [categoryId], payeeIds: [payeeId], tagIds: [tagId] },
    });
    for (const deletedAt of [null, '2026-03-11T00:00:00Z']) {
      const { tagId, name: _, ...own } = next();
      addTransaction(db, { accountId, amount: -1, ...own, tagIds: [tagId], deletedAt });
      const [part, other] = [next(), next()];
      const split = addTransaction(db, {
        ...{ accountId, amount: -3, payeeId: part.payeeId },
        parts: [
          { amount: -1, categoryId: part.categoryId, tagIds: [part.tagId] },
          { amount: -2, categoryId: other.categoryId, tagIds: [other.tagId] },
        ],
      });
      updateTransactions(db, [split.id], { deletedAt }, 'manual');
    }
    const series = next();
    db.insert(recurringSeries)
      .values({
        ...{ name: 'S', kind: 'bill', accountId, amount: -1, startDate: '2026-01-01' },
        ...{ categoryId: series.categoryId, payeeId: series.payeeId, schedule: { every: 'once' } },
      })
      .run();
    const { categoryId, payeeId } = next();
    db.insert(expectedRefunds)
      .values({ accountId, categoryId, payeeId, amount: 1, expectedDate: '2026-02-01' })
      .run();
    db.insert(plannedItems)
      .values({ categoryId: next().categoryId, startMonth: '2026-01', target: 100 })
      .run();
    db.update(payees).set({ defaultCategoryId: next().categoryId }).run();
    const [given, asked] = [next(), next()];
    const actions = { categoryId: given.categoryId, addTagIds: [given.tagId] };
    db.insert(rules)
      .values([
        { name: 'A', conditions: {}, actions: { ...actions, payeeName: given.name.toLowerCase() } },
        { name: 'B', conditions: { tagIds: [asked.tagId] } as never, actions: {} },
        { name: 'C', conditions: {}, actions: { payeeName: 'Nobody' } },
      ])
      .run();
    db.insert(savedFilters)
      .values({ name: 'F', filter: lists(next()) })
      .run();
    db.insert(savedReports)
      .values({ name: 'P', config: { filter: lists(next()) } })
      .run();
    db.insert(notificationRules)
      .values({ kind: 'large_expense', settings: lists(next()) })
      .run();
    db.insert(trackers)
      .values({ name: 'T', kind: 'payee', itemIds: Object.values(lists(next())).flat() })
      .run();
    // What an import would change is no use.
    db.insert(importBatches)
      .values({ source: 'file', status: 'preview', preview: [lists(next())] })
      .run();
    next();
    return all;
  }

  it.each(['category', 'payee', 'tag'] as const)('are those that count: %s', (kind) => {
    const db = createTestDb();
    const ids = fill(db)[kind];
    const counted = ids.filter((id) =>
      Object.values(readUsage(db, kind, id)).some((count) => count > 0),
    );
    expect(counted.length).toBeGreaterThan(5);
    expect(counted.length).toBeLessThan(ids.length - 1);
    expect(ids.filter((id) => usedRecords(db, kind).has(id))).toEqual(counted);
    expect(ids.filter((id) => usedRecords(db, kind, ids).has(id))).toEqual(counted);
    const some = ids.slice(0, 3);
    expect(some.filter((id) => usedRecords(db, kind, some).has(id))).toEqual(
      some.filter((id) => counted.includes(id)),
    );
  });

  it('know every column that the database keeps for one', () => {
    const { $client } = createTestDb();
    const columns = $client
      .prepare(
        `select one.name || '.' || own."from" as "column", own."table" as kind
          from sqlite_master as one join pragma_foreign_key_list(one.name) as own
          where one.type = 'table' and own."table" in ('categories', 'payees', 'tags')
          order by kind, 1`,
      )
      .all();
    // A new one goes into `usedRecords` and `readUsage`, or an import is undone although it is in use.
    expect(columns).toEqual([
      // What an undo finds out itself: see `removable` in imports/undo.ts.
      { kind: 'categories', column: 'categories.parent_id' },
      { kind: 'categories', column: 'expected_refunds.category_id' },
      { kind: 'categories', column: 'payees.default_category_id' },
      { kind: 'categories', column: 'planned_items.category_id' },
      { kind: 'categories', column: 'recurring_series.category_id' },
      { kind: 'categories', column: 'transactions.category_id' },
      { kind: 'payees', column: 'expected_refunds.payee_id' },
      // These go with the payee.
      { kind: 'payees', column: 'payee_aliases.payee_id' },
      { kind: 'payees', column: 'recurring_series.payee_id' },
      { kind: 'payees', column: 'transactions.payee_id' },
      { kind: 'tags', column: 'transaction_tags.tag_id' },
    ]);
  });
});
