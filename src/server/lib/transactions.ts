import { and, eq, getTableColumns, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { transactionExternalIds, transactions, transactionTags } from '../../db/schema/index.ts';
import { today } from '../../shared/dates.ts';
import { exclusionsFrom } from '../../shared/exclusions.ts';
import { newId } from '../../shared/ids.ts';
import {
  type ExclusionField,
  exclusionFields,
  type ManualField,
  manualFields,
} from '../../shared/lists.ts';
import {
  type CategoryTree,
  defaultExclusions,
  isTransfer,
  readCategoryTree,
} from './category-tree.ts';
import { fail } from './errors.ts';
import { inIds } from './in-ids.ts';

type Row = typeof transactions.$inferSelect;
type NewRow = typeof transactions.$inferInsert;
type Editable = Omit<
  NewRow,
  | 'id'
  | 'parentId'
  | 'categorySource'
  | 'manualFields'
  | 'derivedExclusions'
  | 'createdAt'
  | 'updatedAt'
>;

/** What the parts of a split take from their parent, so it is only changed there. */
const onlyOnParent = [
  'accountId',
  'date',
  'payeeId',
  'status',
  'clearedAt',
  'reviewed',
  'flag',
  'recurringOccurrenceId',
] as const;

/** Who makes a change. `manual` is the owner, whose choices the other two leave alone. */
export type ChangedBy = 'manual' | 'rule' | 'import';

interface OnlyWhenNew {
  tagIds?: string[];
  /** Who chose the category, when it was not who adds the transaction: a rule during an import. */
  categorySource?: Row['categorySource'];
  /**
   * What the owner chose before it was saved, such as in the preview of an import. It counts as set
   * by hand whoever adds the transaction, also where the choice was to leave something empty.
   */
  manualFields?: ManualField[];
}
export type NewPart = Partial<Omit<Editable, (typeof onlyOnParent)[number] | 'deletedAt'>> &
  OnlyWhenNew & {
    addTagIds?: string[];
    /** Only for an existing part. */
    removeTagIds?: string[];
    amount: number;
    /** An existing part, which keeps its links and files. Left out, the part is a new one. */
    id?: string;
  };
export type NewTransaction = Editable &
  OnlyWhenNew & {
    parts?: NewPart[];
    externalIds?: { source: string; externalId: string }[];
  };
/** Send only what changes. `tagIds` replaces every tag. */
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
  excludeFromPlan: 'excludeFromPlan',
  excludeFromReports: 'excludeFromReports',
  reviewed: 'reviewed',
};

/**
 * Adds a transaction with its tags, bank ids and the parts of a split. Leave out what nobody chose:
 * an exclusion that is given, even `false`, takes the place of the one a transfer gets.
 */
export function createTransaction(db: Db, values: NewTransaction, by: ChangedBy): Row {
  return createTransactions(db, [values], by)[0] as Row;
}

/** So many rows go into one statement. SQLite allows some 32,000 values. */
const groupSize = 500;

/** `createTransaction` for many, such as those of a file, in the order given. Adds all or none. */
export function createTransactions(db: Db, list: NewTransaction[], by: ChangedBy): Row[] {
  return db.transaction((tx) => {
    const tree = readCategoryTree(tx);
    const added: Row[] = [];
    for (let start = 0; start < list.length; start += groupSize) {
      const group = list.slice(start, start + groupSize);
      const values = group.map(({ parts, externalIds, tagIds, ...own }) => ({
        ...newRow({ ...own, tagIds }, by, tree),
        id: newId(),
      }));
      const rows = tx.insert(transactions).values(values).returning().all();
      // SQLite does not promise to return them in order.
      const byId = new Map(rows.map((row) => [row.id, row]));
      const ordered = values.map(({ id }) => byId.get(id) as Row);

      const ids = group.flatMap(({ externalIds = [] }, index) => {
        const { id: transactionId, accountId } = ordered[index] as Row;
        return externalIds.map((known) => ({ ...known, accountId, transactionId }));
      });
      const tags = group.flatMap(({ tagIds = [] }, index) => tagsOf(ordered[index] as Row, tagIds));
      for (let from = 0; from < ids.length; from += groupSize) {
        const some = ids.slice(from, from + groupSize);
        tx.insert(transactionExternalIds).values(some).run();
      }
      addTags(tx, tags);
      for (const [index, { parts = [] }] of group.entries()) {
        const row = ordered[index] as Row;
        added.push(parts.length > 0 ? setParts(tx, row.id, parts, by) : row);
      }
    }
    return added;
  });
}

interface SplitOptions {
  /** What the transaction and its parts add up to from now on. */
  amount?: number;
  /** See `refuseOutdated`. Left out, whatever is stored is replaced. */
  expected?: SeenSplit;
}

/** A transaction and its parts, if any, as someone saw them. */
export interface SeenSplit {
  amount: number;
  parts: { id: string; amount: number }[];
}

/** Answers 409 `split_changed` when the amount or the parts are no longer what a change was made from. */
export function refuseOutdated(db: Db, transactionId: string, { amount, parts }: SeenSplit) {
  const { id, parentId, deletedAt } = transactions;
  const whole = db.select().from(transactions).where(eq(id, transactionId)).get();
  const stored = db
    .select()
    .from(transactions)
    .where(and(eq(parentId, transactionId), isNull(deletedAt)))
    .all();
  const seen = new Map(parts.map((part) => [part.id, part.amount]));
  const isSame =
    whole?.amount === amount &&
    // An id that is given twice is not what anyone saw.
    parts.length === stored.length &&
    stored.every((part) => seen.get(part.id) === part.amount);
  if (!isSame) {
    fail(409, 'This transaction was changed elsewhere meanwhile', { code: 'split_changed' });
  }
}

const tagsOf = ({ id }: Row, tagIds: string[]) =>
  [...new Set(tagIds)].map((tagId): TagPair => [id, tagId]);

/**
 * Splits a transaction into parts and returns it. Parts with an `id` are changed, the others added,
 * and those left out deleted; no parts makes the transaction whole again. A split has no category
 * of its own, so its category goes, with the exclusions that came from it.
 */
export function setParts(
  db: Db,
  transactionId: string,
  parts: NewPart[],
  by: ChangedBy,
  { amount, expected }: SplitOptions = {},
): Row {
  return db.transaction((tx) => {
    const isParent = eq(transactions.id, transactionId);
    const before = tx.select().from(transactions).where(isParent).get();
    if (!before) fail(404, 'No such transaction');
    if (before.parentId) fail(422, 'A part of a split cannot be split again');
    if (expected) refuseOutdated(tx, transactionId, expected);
    const parent = { ...before, amount: amount ?? before.amount };
    const old = tx
      .select()
      .from(transactions)
      .where(eq(transactions.parentId, transactionId))
      .all();
    const live = new Map(old.filter((row) => !row.deletedAt).map((row) => [row.id, row]));
    if (parts.length > 0 && !addsUp(parent.amount, parts)) {
      fail(422, 'The parts of a split must add up to its amount', { code: 'unbalanced_split' });
    }
    const kept = parts.flatMap((part) => part.id ?? []);
    if (new Set(kept).size < kept.length || kept.some((id) => !live.has(id))) {
      fail(422, 'The split has no such part, or it is given twice');
    }
    const removed = old.filter((row) => !kept.includes(row.id)).map((row) => row.id);
    tx.delete(transactions).where(inIds(transactions.id, removed)).run();

    const tree = readCategoryTree(tx);
    const { accountId, date } = parent;
    const options = { by, tree, respectsManual: by !== 'manual' };
    const tags = readTags(tx, kept);
    const planned: RowChange[] = [];
    for (const { id, categorySource, manualFields, ...values } of parts) {
      const row = id && live.get(id);
      if (row) planned.push(planChange(row, tags.get(row.id), values, options));
      else {
        const { addTagIds = [], removeTagIds: _, ...own } = values;
        const place = { accountId, date, parentId: transactionId };
        const tagIds = [...(own.tagIds ?? []), ...addTagIds];
        insertRow(tx, { ...own, tagIds, categorySource, manualFields, ...place }, by, tree);
      }
    }
    writeChanges(tx, planned);

    if (parent.amount !== before.amount) {
      tx.update(transactions).set({ amount: parent.amount }).where(isParent).run();
    }
    if (parts.length === 0 || !parent.categoryId) return parent;
    return tx
      .update(transactions)
      .set({
        categoryId: null,
        categorySource: null,
        manualFields: parent.manualFields.filter((field) => field !== 'category'),
        derivedExclusions: [],
        ...Object.fromEntries(parent.derivedExclusions.map((field) => [field, false])),
      })
      .where(isParent)
      .returning()
      .get();
  });
}

/** Exact, also where a sum of plain numbers would lose its last digit on the way. */
function addsUp(amount: number, parts: NewPart[]): boolean {
  if (!parts.every((part) => Number.isSafeInteger(part.amount))) {
    fail(422, 'An amount is a whole number of cents that is not too large');
  }
  return parts.reduce((sum, part) => sum + BigInt(part.amount), 0n) === BigInt(amount);
}

type Values = NewRow & OnlyWhenNew;

function insertRow(db: Db, values: Values, by: ChangedBy, tree: CategoryTree): Row {
  const row = db
    .insert(transactions)
    .values(newRow(values, by, tree))
    .returning()
    .get();
  addTags(db, tagsOf(row, values.tagIds ?? []));
  return row;
}

/** All that follows from what was given: exclusions, who chose the category, what is by hand. */
function newRow(
  { tagIds = [], categorySource, manualFields: chosen = [], ...values }: Values,
  by: ChangedBy,
  tree: CategoryTree,
): NewRow {
  const { derivedExclusions, ...exclusions } = defaultExclusions(tree, values.categoryId);
  const blank = { payeeId: null, categoryId: null, notes: null, reviewed: false, ...exclusions };
  const given = withoutUndefined(values);
  const touched = Object.entries(blank)
    .filter(([key, value]) => key in given && given[key as keyof typeof given] !== value)
    .map(([key]) => key);
  if (tagIds.length > 0) touched.push('tagIds');
  const isChosen = (field: ManualField) => chosen.includes(field);
  const source = isChosen('category') ? 'manual' : (categorySource ?? by);
  return {
    ...blank,
    ...given,
    categorySource: values.categoryId ? source : null,
    manualFields: markedBy(by === 'manual' ? touched : [], chosen),
    derivedExclusions: derivedExclusions.filter(
      (field) => !touched.includes(field) && !isChosen(field),
    ),
  };
}

/**
 * Changes transactions or parts of a split. All updates go through here, except for `putBack`, because
 * it also:
 *
 * - leaves fields the owner set by hand alone, unless the owner makes the change or
 *   `overwriteManual` is set, and records who chose the category. Tags add up, so a rule may still
 *   add one;
 * - excludes what becomes a transfer from the plan and the reports, and takes those exclusions back
 *   when it stops being one;
 * - refuses changes that would break a split. The category of a split is that of its parts, so a
 *   rule or an import leaves it alone and the owner gets an error;
 * - keeps the day a pending transaction cleared, which balances depend on. An import or a sync gives
 *   `clearedAt`: the bank's posted date, or the date of its balance when it has none. Otherwise it
 *   is the day already stored, or today.
 *
 * A value equal to the stored one is no change. So to make a transaction a transfer and still count
 * it, include it in a second change.
 *
 * `keepProvenance` is for merging records: it changes every row, and what the owner set by hand and
 * who chose the category stay as they were. Use it through src/server/lib/reassign.ts.
 *
 * Returns the ids to pass to `emit('transactions.changed')`: those of transactions that changed,
 * and of the parent when a part did.
 */
export function updateTransactions(
  db: Db,
  ids: string[],
  changes: TransactionChanges,
  by: ChangedBy,
  options?: UpdateOptions,
): string[] {
  return updateEach(
    db,
    ids.map((id) => ({ id, changes })),
    by,
    options,
  );
}

interface UpdateOptions {
  overwriteManual?: boolean;
  keepProvenance?: boolean;
}

export interface OwnChanges {
  id: string;
  changes: TransactionChanges;
  /** Win over what a category in `changes` brings, as a second change would. */
  exclusions?: Partial<Record<ExclusionField, boolean>>;
  /**
   * For a change by hand: what the owner chose, which counts as set by hand also where it is what the
   * transaction has already.
   */
  manualFields?: ManualField[];
}

/** `updateTransactions` where each has changes of its own, in about as few statements. */
export function updateEach(
  db: Db,
  list: OwnChanges[],
  by: ChangedBy,
  { overwriteManual = false, keepProvenance = false }: UpdateOptions = {},
): string[] {
  const changesOf = new Map(list.map((own) => [own.id, own]));
  const ids = [...changesOf.keys()];
  return db.transaction((tx) => {
    const options: ChangeOptions = {
      by: keepProvenance ? null : by,
      tree: readCategoryTree(tx),
      respectsManual: by !== 'manual' && !overwriteManual && !keepProvenance,
    };
    const splits = new Set(
      tx
        .selectDistinct({ id: transactions.parentId })
        .from(transactions)
        .where(
          and(
            isNotNull(transactions.parentId),
            inIds(transactions.parentId, ids),
            isNull(transactions.deletedAt),
          ),
        )
        .all()
        .map((row) => row.id),
    );
    const rows = tx.select().from(transactions).where(inIds(transactions.id, ids)).all();
    const tags = readTags(
      tx,
      list
        .filter(({ changes }) => changes.tagIds || changes.addTagIds || changes.removeTagIds)
        .map(({ id }) => id),
    );
    const changed = new Set<string>();
    const planned = rows.map((row) => {
      const isSplit = splits.has(row.id);
      const { changes = {}, exclusions, manualFields = [] } = changesOf.get(row.id) ?? {};
      // The category of a split is that of its parts.
      const chosen = manualFields.filter((field) => !isSplit || field !== 'category');
      const { categoryId, ...others } = changes;
      const wanted = isSplit && by !== 'manual' ? others : { ...others, categoryId };
      let change = planChange(row, tags.get(row.id), wanted, options, chosen);
      if (exclusions) change = planAfter(row, change, exclusions, options);
      if (!keepProvenance) checkSplit(row, isSplit, change.touched);
      if (change.touched.length > 0) changed.add(row.parentId ?? row.id);
      return change;
    });
    writeChanges(tx, planned);
    return [...changed];
  });
}

export interface PutBack {
  id: string;
  /** Written as they are: nothing follows from them, and nobody is said to have set them. */
  values: Partial<Row>;
  addTagIds: string[];
  removeTagIds: string[];
}

/**
 * Gives transactions and parts back what they had before a change, for whoever undoes one. It goes
 * around the rules of `updateTransactions`, which would take the old values for a new choice. The caller
 * makes sure that the values belong together, and that what they name still exists.
 */
export const putBack = (db: Db, list: PutBack[]) =>
  writeChanges(
    db,
    list.map(({ id, values, addTagIds, removeTagIds }) => ({
      ...{ id, touched: ['undo'], next: values },
      ...{ addedTags: addTagIds, removedTags: removeTagIds },
    })),
  );

export interface OccurrenceLink {
  transactionId: string;
  /** Null takes the link away. */
  occurrenceId: string | null;
}

/**
 * Says which recurring occurrence each transaction pays. It is one statement for all of them, where
 * `updateTransactions` needs one for every different value. A link is nothing the owner fills in, so
 * it leaves `manual_fields` alone. A part of a split never has one and is skipped.
 *
 * The `+` keeps SQLite from the index on the parent, which is null for nearly every row: it would then
 * go through all links for each of them instead of finding each transaction by its id.
 */
export function linkOccurrences(db: Db, links: OccurrenceLink[]) {
  if (links.length === 0) return;
  const { id, parentId } = transactions;
  const pairs = sql`(select value ->> 'transactionId' as id, value ->> 'occurrenceId' as occurrence_id from json_each(${JSON.stringify(links)}))`;
  db.run(
    sql`update ${transactions} set recurring_occurrence_id = link.occurrence_id, updated_at = ${new Date().toISOString()} from ${pairs} as link where ${id} = link.id and +${parentId} is null`,
  );
}

interface ChangeOptions {
  /** Null leaves the record of who set what as it is. */
  by: ChangedBy | null;
  tree: CategoryTree;
  respectsManual: boolean;
}

interface RowChange {
  id: string;
  /** The properties that are really different. Without any there is nothing to write. */
  touched: string[];
  next: Partial<Row>;
  addedTags: string[];
  removedTags: string[];
}

/** Works out what a change means for one row, without writing it. */
function planChange(
  row: Row,
  currentTags: string[] = [],
  changes: TransactionChanges,
  { by, tree, respectsManual }: ChangeOptions,
  chosen: ManualField[] = [],
): RowChange {
  const isLocked = (key: keyof TransactionChanges) => {
    const field = manualFieldOf[key];
    return respectsManual && key !== 'addTagIds' && !!field && row.manualFields.includes(field);
  };
  const { tagIds, addTagIds, removeTagIds, ...values } = withoutUndefined(
    changes,
    (key) => !isLocked(key),
  );
  const given = withoutUndefined(values, (key) => values[key] !== row[key]);
  const touched = Object.keys(given);
  const next: Partial<Row> = { ...given };

  // A row that was never pending counts as cleared on its own date, also after a round trip.
  // So a row entered as cleared and corrected to pending keeps its own date as the clearing day when
  // it clears later without a day given. Accepted: the app cannot tell a mistake from a correction,
  // and the register may ask the owner for the day.
  if (given.status === 'cleared') next.clearedAt ??= row.clearedAt ?? today();
  else if (given.status === 'pending') next.clearedAt ??= row.clearedAt ?? row.date;

  let derived = row.derivedExclusions;
  if (given.categoryId !== undefined) {
    // Nobody but the owner chooses to have none.
    if (by) next.categorySource = given.categoryId || by === 'manual' ? by : null;
    const moved = exclusionsFrom(
      row,
      {
        wasTransfer: isTransfer(tree, row.categoryId),
        isTransfer: isTransfer(tree, given.categoryId),
      },
      isLocked,
    );
    derived = moved.derived;
    for (const field of exclusionFields) next[field] ??= moved.values[field];
  }
  next.derivedExclusions = derived.filter(
    (field) => !touched.includes(field) && !chosen.includes(field),
  );

  const wantedTags = new Set([...(tagIds ?? currentTags), ...(addTagIds ?? [])]);
  for (const id of removeTagIds ?? []) wantedTags.delete(id);
  const addedTags = [...wantedTags].filter((id) => !currentTags.includes(id));
  const removedTags = currentTags.filter((id) => !wantedTags.has(id));
  if (addedTags.length + removedTags.length > 0) {
    touched.push(tagIds || removeTagIds ? 'tagIds' : 'addTagIds');
  }

  if (by === 'manual') {
    next.manualFields = markedBy(touched, [...row.manualFields, ...chosen]);
    if (chosen.includes('category') && !touched.includes('categoryId')) {
      next.categorySource = row.categoryId ? 'manual' : null;
    }
    if (chosen.some((field) => !row.manualFields.includes(field))) touched.push('manualFields');
  }
  if (by && by !== 'manual' && !respectsManual) {
    const replaced = markedBy(touched.filter((key) => key !== 'addTagIds'));
    next.manualFields = row.manualFields.filter((field) => !replaced.includes(field));
  }
  return { id: row.id, touched, next, addedTags, removedTags };
}

/** A change and another one after it, to write as one. The second is not for tags. */
function planAfter(
  row: Row,
  first: RowChange,
  changes: Omit<TransactionChanges, 'tagIds' | 'addTagIds' | 'removeTagIds'>,
  options: ChangeOptions,
): RowChange {
  const next = withoutUndefined(first.next);
  const second = planChange({ ...row, ...next }, [], changes, options);
  return {
    ...first,
    touched: [...new Set([...first.touched, ...second.touched])],
    next: { ...next, ...withoutUndefined(second.next) },
  };
}

/**
 * Writes many changes with few statements: one for all rows in which the same columns change, and one
 * each for the tags that come and go. Row by row, a change of the whole register takes seconds.
 */
function writeChanges(db: Db, changes: RowChange[]) {
  const real = changes.filter(({ touched }) => touched.length > 0);
  const columns = getTableColumns(transactions);
  type Key = keyof typeof columns;
  const keysOf = ({ next }: RowChange) =>
    (Object.keys(next) as Key[]).filter((key) => next[key] !== undefined).sort();
  for (const alike of Map.groupBy(real, (change) => keysOf(change).join()).values()) {
    const keys = keysOf(alike[0] as RowChange);
    const rows = alike.map(({ id, next }) => [
      id,
      ...keys.map((key) => next[key] && columns[key].mapToDriverValue(next[key])),
    ]);
    const given = sql`json_each(${JSON.stringify(rows)}) as given`;
    const at = (index: number) => sql`given.value ->> ${sql.raw(String(index))}`;
    db.update(transactions)
      .set(Object.fromEntries(keys.map((key, index) => [key, at(index + 1)])))
      .from(given)
      .where(sql`${transactions.id} = ${at(0)}`)
      .run();
  }
  const pairs = (key: 'addedTags' | 'removedTags') =>
    real.flatMap((change) => change[key].map((tagId): TagPair => [change.id, tagId]));
  removeTags(db, pairs('removedTags'));
  addTags(db, pairs('addedTags'));
}

function checkSplit(row: Row, isSplit: boolean, touched: string[]) {
  if (row.parentId) {
    const wrong = onlyOnParent.filter((key) => touched.includes(key));
    if (wrong.length > 0) fail(422, `Change ${wrong.join(', ')} on the parent of a split`);
    if (touched.includes('deletedAt')) fail(422, 'Remove a part by changing the split');
  }
  if ((row.parentId || isSplit) && touched.includes('amount')) {
    fail(422, 'Change the amounts of a split through its parts');
  }
  if (isSplit && touched.includes('categoryId')) {
    fail(422, 'Change the category of a split on its parts', { code: 'split_category' });
  }
}

/** The manual fields these columns stand for, added to those already marked. */
const markedBy = (columns: string[], already: ManualField[] = []): ManualField[] =>
  manualFields.filter(
    (field) =>
      already.includes(field) ||
      columns.some((column) => manualFieldOf[column as keyof TransactionChanges] === field),
  );

/** The tags of these transactions, for those that have any. */
export function readTags(db: Db, transactionIds: string[]): Map<string, string[]> {
  const isWanted = inIds(transactionTags.transactionId, transactionIds);
  const tags = new Map<string, string[]>();
  for (const { transactionId, tagId } of db.select().from(transactionTags).where(isWanted).all()) {
    const known = tags.get(transactionId);
    if (known) known.push(tagId);
    else tags.set(transactionId, [tagId]);
  }
  return tags;
}

/** The id of a transaction and that of a tag. */
type TagPair = [string, string];
const asRows = (pairs: TagPair[]) =>
  sql`select value ->> 0, value ->> 1 from json_each(${JSON.stringify(pairs)})`;

/** Tag by tag and in the order of the index, which takes half as long as one after another. */
function addTags(db: Db, pairs: TagPair[]) {
  for (const [tagId, same] of Map.groupBy(pairs, ([, tagId]) => tagId)) {
    const ids = JSON.stringify(same.map(([id]) => id).sort());
    db.insert(transactionTags).select(sql`select value, ${tagId} from json_each(${ids})`).run();
  }
}

function removeTags(db: Db, pairs: TagPair[]) {
  if (pairs.length === 0) return;
  const { transactionId, tagId } = transactionTags;
  const isPair = sql`(${transactionId}, ${tagId}) in (${asRows(pairs)})`;
  db.delete(transactionTags).where(isPair).run();
}

function withoutUndefined<T extends object>(values: T, keep = (_key: keyof T) => true): T {
  const entries = Object.entries(values).filter(
    ([key, value]) => value !== undefined && keep(key as keyof T),
  );
  return Object.fromEntries(entries) as T;
}
