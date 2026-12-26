import { and, eq, isNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { Db } from '../../../db/client.ts';
import { transactions, transactionTags } from '../../../db/schema/index.ts';
import { type ExclusionField, exclusionFields, type ManualField } from '../../../shared/lists.ts';
import type {
  BulkChanges,
  BulkDeletion,
  BulkDeletionCheck,
  BulkResult,
  BulkTarget,
} from '../../../shared/transactions.ts';
import { inIds } from '../../lib/in-ids.ts';
import { matchedTransactions } from '../../lib/ledger.ts';
import {
  type ChangedBy,
  type TransactionChanges,
  updateTransactions,
} from '../../lib/transactions.ts';
import { countLinkedElsewhere, rememberLinks } from './links.ts';
import { ledgerFilterOf } from './read.ts';
import { resolve } from './write.ts';

interface Selected {
  /** Without the parts of splits. */
  transactionIds: string[];
  /** How many of the ids given are deleted or never existed. */
  missing: number;
  splits: SelectedSplit[];
}

interface SelectedSplit {
  id: string;
  /** Picked by its own id, not through its parts. */
  isPicked: boolean;
  /** The parts that are meant, and the others. */
  parts: string[];
  otherParts: string[];
}

/** By transaction, the parts of a split that are meant, or null when it was picked as a whole. */
type Meant = Map<string, string[] | null>;

/** A row picked by hand is a transaction, or the parts of a split that the row shows. */
function readRows(db: Db, ids: Set<string>): { meant: Meant; count: number } {
  const parent = alias(transactions, 'parent');
  const live = db
    .select({ id: transactions.id, parentId: transactions.parentId })
    .from(transactions)
    .leftJoin(parent, eq(parent.id, transactions.parentId))
    .where(
      and(inIds(transactions.id, ids), isNull(transactions.deletedAt), isNull(parent.deletedAt)),
    )
    .all();
  const meant: Meant = new Map();
  for (const { id, parentId } of live) {
    if (!parentId) meant.set(id, null);
    else if (!ids.has(parentId)) meant.set(parentId, [...(meant.get(parentId) ?? []), id]);
  }
  return { meant, count: live.length };
}

/** What an action is for, as it is now. */
export function readTarget(db: Db, target: BulkTarget): Selected {
  let meant: Meant;
  let missing = 0;
  if (target.kind === 'rows') {
    const ids = new Set(target.ids);
    const found = readRows(db, ids);
    meant = found.meant;
    missing = ids.size - found.count;
  } else {
    const { filter, view, except } = target;
    const matched = matchedTransactions(db, ledgerFilterOf({ ...filter, view }));
    const all = db.select().from(matched).all();
    meant = new Map(all.map(({ id, matchedPartIds }) => [id, matchedPartIds]));
    for (const id of except) meant.delete(id);
  }

  const transactionIds = [...meant.keys()];
  const parts = db
    .select({ id: transactions.id, parentId: transactions.parentId })
    .from(transactions)
    .where(and(inIds(transactions.parentId, transactionIds), isNull(transactions.deletedAt)))
    .all();
  const splits = [...Map.groupBy(parts, (part) => part.parentId as string)].map(([id, all]) => {
    const ids = all.map((part) => part.id);
    const wanted = new Set(meant.get(id) ?? ids);
    return {
      id,
      isPicked: meant.get(id) === null,
      parts: ids.filter((part) => wanted.has(part)),
      otherParts: ids.filter((part) => !wanted.has(part)),
    };
  });
  return { transactionIds, missing, splits };
}

/**
 * Makes changes to many transactions, all of them or, after an error, none. A rule can use it too,
 * for the transactions there are already, and then leaves alone what the owner set by hand.
 */
export function changeInBulk(
  db: Db,
  target: BulkTarget,
  changes: BulkChanges,
  by: ChangedBy = 'manual',
): Omit<BulkResult, 'changed' | 'undo'> & { changedIds: string[] } {
  return db.transaction((tx) => {
    const { transactionIds, missing, splits } = readTarget(tx, target);
    const { addTagIds = [], removeTagIds = [], categoryId } = changes;
    // Nobody needs a new payee that no transaction gets.
    const payeeName = transactionIds.length > 0 ? changes.payeeName : undefined;
    const { payeeId } = resolve(tx, { payeeName, categoryId, addTagIds });
    /** Those changed as a whole, and those changed in what each part has for itself. */
    const [whole, inLines] = [new Set<string>(), new Set<string>()];
    const update = (ids: string[], values: TransactionChanges, changed = inLines) => {
      if (ids.length === 0 || Object.values(values).every((value) => value === undefined)) return;
      for (const id of updateTransactions(tx, ids, values, by)) changed.add(id);
    };

    const partly = splits.filter(({ otherParts }) => otherParts.length > 0);
    const picked = new Set(splits.filter(({ isPicked }) => isPicked).map(({ id }) => id));
    const splitIds = new Set(splits.map(({ id }) => id));
    const plain = transactionIds.filter((id) => !splitIds.has(id));
    const meant = splits.flatMap(({ parts }) => parts);
    // What all parts get, the split gets, so that it also counts for a part that is added later.
    const highest = [
      ...plain,
      ...splits.flatMap(({ id, parts, otherParts }) => (otherParts.length > 0 ? parts : [id])),
    ];
    const everyLevel = [...new Set([...highest, ...meant])];

    // The category first: a transfer brings exclusions, which those asked for here then replace.
    const withCategory = splits.flatMap(({ id, parts }) => (picked.has(id) ? [] : parts));
    update([...plain, ...withCategory], { categoryId });
    const { reviewed, flag, notes } = changes;
    update(transactionIds, { payeeId, reviewed, flag }, whole);
    update(notes === null ? everyLevel : highest, { notes });

    // What a split holds, its parts have already, and what each part holds, the split has.
    const havingAlready = (holders: Set<string>) => {
      const having = splits.flatMap(({ id, parts, otherParts }) => {
        if (otherParts.length > 0) return holders.has(id) ? parts : [];
        return parts.every((part) => holders.has(part)) ? [id] : [];
      });
      return new Set(having);
    };
    const inSplits = [...splitIds, ...meant];
    const havingTag = new Map(
      addTagIds.map((tagId) => [tagId, havingAlready(tagged(tx, inSplits, tagId))]),
    );
    // Those that lack only some of the tags. They are few, and get each tag by itself.
    const special = new Set([...havingTag.values()].flatMap((having) => [...having]));
    for (const [tagId, having] of havingTag) {
      update(without([...special], having), { addTagIds: [tagId] });
    }
    for (const field of exclusionFields) {
      if (!changes[field]) continue;
      const having = havingAlready(excluded(tx, inSplits, field));
      update(without(highest, having), { [field]: true });
    }

    const partlyIds = partly.map(({ id }) => id);
    const cleared = exclusionFields.filter((field) => changes[field] === false);
    takeFromSplits(tx, partly, removeTagIds, cleared, by, inLines);
    const taken: TransactionChanges = {
      ...(removeTagIds.length > 0 && { removeTagIds }),
      ...Object.fromEntries(cleared.map((field) => [field, false])),
    };
    // Tags that come and go together are one change, because each reads and writes every row.
    const regular = without(highest, special);
    update(regular, { ...taken, ...(addTagIds.length > 0 && { addTagIds }) });
    update(without(everyLevel, new Set(regular)), taken);

    const changedIds = [...new Set([...whole, ...inLines])];
    const keepsCategory = categoryId === undefined ? new Set() : picked;
    const reached = new Set<unknown>([...changedIds, ...keepsCategory]);
    return {
      changedIds,
      partly: partlyIds.filter((id) => inLines.has(id)).length,
      skipped: {
        split: keepsCategory.size,
        unchanged: transactionIds.filter((id) => !reached.has(id)).length,
        missing,
      },
    };
  });
}

const without = (ids: string[], some: Set<string>) => ids.filter((id) => !some.has(id));

/** Which of these transactions have a tag themselves. */
function tagged(db: Db, ids: string[], tagId: string): Set<string> {
  const { transactionId } = transactionTags;
  const rows = db
    .select({ id: transactionId })
    .from(transactionTags)
    .where(and(eq(transactionTags.tagId, tagId), inIds(transactionId, ids)))
    .all();
  return new Set(rows.map(({ id }) => id));
}

/** Which of these transactions are excluded themselves. */
function excluded(db: Db, ids: string[], field: ExclusionField): Set<string> {
  const rows = db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions[field], true), inIds(transactions.id, ids)))
    .all();
  return new Set(rows.map(({ id }) => id));
}

/**
 * The tags and exclusions of a split count for all of its parts. To take one from some parts, it is
 * taken from the split, after the parts that were not meant got it for themselves.
 */
function takeFromSplits(
  db: Db,
  partly: SelectedSplit[],
  tagIds: string[],
  exclusions: ExclusionField[],
  by: ChangedBy,
  changed: Set<string>,
) {
  const partlyIds = partly.map(({ id }) => id);
  const take = (
    holders: Set<string>,
    field: ManualField,
    give: TransactionChanges,
    remove: TransactionChanges,
  ) => {
    // What the owner gave a split, only the owner takes from it.
    const ids = by === 'manual' ? holders : new Set(notSetByHand(db, holders, field));
    const others = partly.flatMap(({ id, otherParts }) => (ids.has(id) ? otherParts : []));
    // It keeps the others as they are, so a rule may do it to those the owner decided on.
    updateTransactions(db, others, give, by, { keepProvenance: by !== 'manual' });
    for (const id of updateTransactions(db, [...ids], remove, by)) changed.add(id);
  };
  for (const tagId of tagIds) {
    const holders = tagged(db, partlyIds, tagId);
    take(holders, 'tags', { addTagIds: [tagId] }, { removeTagIds: [tagId] });
  }
  for (const field of exclusions) {
    take(excluded(db, partlyIds, field), field, { [field]: true }, { [field]: false });
  }
}

const notSetByHand = (db: Db, ids: Set<string>, field: ManualField): string[] =>
  db
    .select({ id: transactions.id, manualFields: transactions.manualFields })
    .from(transactions)
    .where(inIds(transactions.id, ids))
    .all()
    .filter((row) => !row.manualFields.includes(field))
    .map((row) => row.id);

/** Deletes the transactions behind the rows. A split goes with all of its parts. */
export function removeInBulk(db: Db, target: BulkTarget): BulkDeletion {
  return db.transaction((tx) => {
    const { transactionIds, missing } = readTarget(tx, target);
    const changes = { deletedAt: new Date().toISOString() };
    const transferSides = countLinkedElsewhere(tx, transactionIds);
    rememberLinks(tx, transactionIds);
    const ids = updateTransactions(tx, transactionIds, changes, 'manual');
    return { ids, missing, transferSides };
  });
}

/** What `removeInBulk` would leave behind. */
export const checkRemoval = (db: Db, target: BulkTarget): BulkDeletionCheck => ({
  transferSides: countLinkedElsewhere(db, readTarget(db, target).transactionIds),
});
