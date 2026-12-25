import { eq, inArray } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { transactionExternalIds, transactions, transactionTags } from '../../db/schema/index.ts';
import { type ManualField, manualFields } from '../../shared/lists.ts';
import { type CategoryTree, defaultExclusions, readCategoryTree } from './category-tree.ts';
import { fail } from './errors.ts';

type Row = typeof transactions.$inferSelect;
type NewRow = typeof transactions.$inferInsert;
type Editable = Omit<
  NewRow,
  'id' | 'parentId' | 'categorySource' | 'manualFields' | 'createdAt' | 'updatedAt'
>;

/** Who makes a change. `manual` is the owner, whose choices the other two leave alone. */
export type ChangedBy = 'manual' | 'rule' | 'import';

export type NewPart = Partial<Editable> & { amount: number; tagIds?: string[] };
export type NewTransaction = Editable & {
  tagIds?: string[];
  parts?: NewPart[];
  externalIds?: { source: string; externalId: string }[];
};
/** A property left out stays as it is. `tagIds` replaces every tag. */
export type TransactionChanges = Partial<Editable> & {
  tagIds?: string[];
  addTagIds?: string[];
  removeTagIds?: string[];
};

const manualFieldOf: { [key in keyof TransactionChanges]?: ManualField } = {
  payeeId: 'payee',
  categoryId: 'category',
  tagIds: 'tags',
  addTagIds: 'tags',
  removeTagIds: 'tags',
  notes: 'notes',
  excludeFromPlan: 'exclusions',
  excludeFromReports: 'exclusions',
  reviewed: 'reviewed',
};
const onlyOnParent = [
  'accountId',
  'date',
  'payeeId',
  'status',
  'reviewed',
  'flag',
  'recurringOccurrenceId',
] as const;

/** Adds a transaction with its tags, bank ids and the parts of a split. */
export function createTransaction(db: Db, values: NewTransaction, by: ChangedBy): Row {
  const { parts = [], externalIds = [], ...own } = values;
  return db.transaction((tx) => {
    const row = insertRow(tx, own, by, readCategoryTree(tx));
    if (parts.length > 0) setParts(tx, row.id, parts, by);
    for (const known of externalIds) {
      const { accountId, id: transactionId } = row;
      tx.insert(transactionExternalIds)
        .values({ ...known, accountId, transactionId })
        .run();
    }
    return row;
  });
}

/** Splits a transaction into parts, in place of any it has. No parts makes it whole again. */
export function setParts(db: Db, transactionId: string, parts: NewPart[], by: ChangedBy) {
  db.transaction((tx) => {
    const parent = tx.select().from(transactions).where(eq(transactions.id, transactionId)).get();
    if (!parent) fail(404, 'No such transaction');
    if (parent.parentId) fail(422, 'A part of a split cannot be split again');
    const total = parts.reduce((sum, part) => sum + part.amount, 0);
    if (parts.length > 0 && total !== parent.amount) {
      fail(422, 'The parts of a split must add up to its amount', { code: 'unbalanced_split' });
    }
    tx.delete(transactions).where(eq(transactions.parentId, transactionId)).run();
    const tree = readCategoryTree(tx);
    const { accountId, date } = parent;
    for (const part of parts) {
      insertRow(tx, { ...part, accountId, date, parentId: transactionId }, by, tree);
    }
  });
}

function insertRow(
  db: Db,
  { tagIds = [], ...values }: NewRow & { tagIds?: string[] },
  by: ChangedBy,
  tree: CategoryTree,
): Row {
  const blank = { payeeId: null, categoryId: null, notes: null, reviewed: false };
  const defaults = { ...blank, ...defaultExclusions(tree, values.categoryId) };
  const given = withoutUndefined(values);
  const touched = Object.entries(defaults)
    .filter(([key, value]) => key in given && given[key as keyof Row] !== value)
    .map(([key]) => key);
  if (tagIds.length > 0) touched.push('tagIds');

  const row = db
    .insert(transactions)
    .values({
      ...defaults,
      ...given,
      categorySource: values.categoryId ? by : null,
      manualFields: by === 'manual' ? markedBy(touched) : [],
    })
    .returning()
    .get();
  setTags(db, row.id, tagIds);
  return row;
}

/**
 * Changes transactions or parts of a split. All updates go through here, because it also:
 *
 * - leaves fields the owner set by hand alone, unless the owner makes the change or
 *   `overwriteManual` is set, and records who chose the category;
 * - excludes what becomes a transfer from the plan and the reports, and includes it again when it
 *   stops being one;
 * - refuses changes that would break a split.
 *
 * Returns the ids to pass to `emit('transactions.changed')`: those of transactions that changed,
 * and of the parent when a part did.
 */
export function updateTransactions(
  db: Db,
  ids: string[],
  changes: TransactionChanges,
  by: ChangedBy,
  { overwriteManual = false } = {},
): string[] {
  const respectsManual = by !== 'manual' && !overwriteManual;
  return db.transaction((tx) => {
    const tree = readCategoryTree(tx);
    const changed = new Set<string>();
    for (const row of tx.select().from(transactions).where(inArray(transactions.id, ids)).all()) {
      const isManual = (field: ManualField | undefined) =>
        field !== undefined && row.manualFields.includes(field);
      const { tagIds, addTagIds, removeTagIds, ...given } = withoutUndefined(
        changes,
        (key) => !(respectsManual && isManual(manualFieldOf[key])),
      );

      const start = { ...row };
      if (given.categoryId !== undefined) {
        const before = defaultExclusions(tree, row.categoryId);
        const after = defaultExclusions(tree, given.categoryId);
        const isLocked = isManual('exclusions') && (respectsManual || !after.excludeFromReports);
        if (before.excludeFromReports !== after.excludeFromReports && !isLocked) {
          Object.assign(start, after);
        }
      }
      const next = { ...start, ...given };
      const touched = Object.keys(given).filter(
        (key) => next[key as keyof Row] !== start[key as keyof Row],
      );

      const current = readTags(tx, row.id);
      const wanted = new Set([...(tagIds ?? current), ...(addTagIds ?? [])]);
      for (const id of removeTagIds ?? []) wanted.delete(id);
      if (wanted.size !== current.length || current.some((id) => !wanted.has(id))) {
        touched.push('tagIds');
        setTags(tx, row.id, [...wanted]);
      }
      if (touched.length === 0) continue;

      checkSplit(tx, row, touched);
      if (touched.includes('categoryId')) next.categorySource = by;
      next.manualFields =
        by === 'manual'
          ? markedBy(touched, row.manualFields)
          : row.manualFields.filter((field) => !markedBy(touched).includes(field));
      const { id, createdAt: _, updatedAt: __, ...columns } = next;
      tx.update(transactions).set(columns).where(eq(transactions.id, id)).run();
      changed.add(row.parentId ?? id);
    }
    return [...changed];
  });
}

function checkSplit(db: Db, row: Row, touched: string[]) {
  if (row.parentId) {
    const wrong = onlyOnParent.filter((key) => touched.includes(key));
    if (wrong.length > 0) fail(422, `Change ${wrong.join(', ')} on the parent of a split`);
  }
  const wouldUnbalance =
    touched.includes('amount') || (row.parentId && touched.includes('deletedAt'));
  if (!wouldUnbalance) return;
  const isParent = () =>
    db.select().from(transactions).where(eq(transactions.parentId, row.id)).limit(1).get();
  if (row.parentId || isParent()) fail(422, 'Change the amounts of a split through its parts');
}

/** The manual fields these columns stand for, added to those already marked. */
const markedBy = (columns: string[], already: ManualField[] = []): ManualField[] =>
  manualFields.filter(
    (field) =>
      already.includes(field) ||
      columns.some((column) => manualFieldOf[column as keyof TransactionChanges] === field),
  );

const readTags = (db: Db, transactionId: string) =>
  db
    .select()
    .from(transactionTags)
    .where(eq(transactionTags.transactionId, transactionId))
    .all()
    .map((row) => row.tagId);

function setTags(db: Db, transactionId: string, tagIds: string[]) {
  db.delete(transactionTags).where(eq(transactionTags.transactionId, transactionId)).run();
  for (const tagId of new Set(tagIds)) {
    db.insert(transactionTags).values({ transactionId, tagId }).run();
  }
}

function withoutUndefined<T extends object>(values: T, keep = (_key: keyof T) => true): T {
  const entries = Object.entries(values).filter(
    ([key, value]) => value !== undefined && keep(key as keyof T),
  );
  return Object.fromEntries(entries) as T;
}
