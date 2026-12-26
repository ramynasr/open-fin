import { and, isNull, or } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { categories, payees, tags, transactions } from '../../../db/schema/index.ts';
import type { ManualField } from '../../../shared/lists.ts';
import type {
  BulkChanges,
  BulkResult,
  BulkTarget,
  BulkUndo,
  ChangedLines,
} from '../../../shared/transactions.ts';
import { emitChanged } from '../../lib/hooks.ts';
import { inIds } from '../../lib/in-ids.ts';
import { linkOccurrences, putBack, readTags } from '../../lib/transactions.ts';
import { changeInBulk, readTarget } from './bulk.ts';
import { readTransfers, withParts } from './links.ts';

type Row = typeof transactions.$inferSelect;
type Values = ChangedLines['before'];

/** What each change can change. A new one does not compile until it is said here how to undo it. */
const fieldsOf = {
  payeeName: ['payeeId'],
  categoryId: ['categoryId', 'categorySource', 'derivedExclusions'],
  notes: ['notes'],
  reviewed: ['reviewed'],
  flag: ['flag'],
  excludeFromPlan: ['excludeFromPlan', 'derivedExclusions'],
  excludeFromReports: ['excludeFromReports', 'derivedExclusions'],
  // Tags are not in the row, and are compared by themselves.
  addTagIds: [],
  removeTagIds: [],
} as const satisfies Record<keyof BulkChanges, readonly (keyof Values)[]>;
const fields = [...new Set(Object.values(fieldsOf).flat())];

const idsOf = (rows: { id: string }[]) => new Set(rows.map(({ id }) => id));

const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function readLines(db: Db, ids: string[]) {
  const tagIds = readTags(db, ids);
  const transfers = readTransfers(db, ids);
  const rows = db.select().from(transactions).where(inIds(transactions.id, ids)).all();
  return new Map(
    rows.map((row) => [
      row.id,
      {
        row,
        tagIds: (tagIds.get(row.id) ?? []).toSorted(),
        transferId: transfers.get(row.id)?.id ?? null,
      },
    ]),
  );
}
type Lines = ReturnType<typeof readLines>;
type Line = NonNullable<ReturnType<Lines['get']>>;

/**
 * What is different now, with the lines together that changed in the same way. `paid` has the
 * recurring occurrence that each transaction pays by now.
 */
function compare(before: Lines, after: Lines, paid: Map<string, string | null>): BulkUndo {
  const alike = new Map<string, ChangedLines>();
  for (const [id, old] of before) {
    const now = after.get(id);
    if (!now) continue;
    const changed = new Set(fields.filter((field) => !isSame(old.row[field], now.row[field])));
    const addedTagIds = now.tagIds.filter((tagId) => !old.tagIds.includes(tagId));
    const removedTagIds = old.tagIds.filter((tagId) => !now.tagIds.includes(tagId));
    const hasOtherTags = addedTagIds.length + removedTagIds.length > 0;
    if (changed.size === 0 && !hasOtherTags) continue;
    // Whether it counts also depends on its category, so the two go back together or not at all.
    if (changed.has('excludeFromPlan') || changed.has('excludeFromReports')) {
      changed.add('categoryId');
    }
    const pick = (row: Row): Values =>
      Object.fromEntries([...changed].map((field) => [field, row[field]]));
    const change = {
      parentId: old.row.parentId,
      before: pick(old.row),
      after: pick(now.row),
      addedTagIds,
      removedTagIds,
      tagIds: hasOtherTags ? now.tagIds : [],
      marked: now.row.manualFields.filter((field) => !old.row.manualFields.includes(field)),
      transferId: old.transferId,
      paidOccurrenceId:
        changed.has('payeeId') && !old.row.recurringOccurrenceId ? (paid.get(id) ?? null) : null,
    };
    const key = JSON.stringify(change);
    const group = alike.get(key);
    if (group) group.ids.push(id);
    else alike.set(key, { ids: [id], ...change });
  }
  return { lines: [...alike.values()] };
}

/**
 * `changeInBulk` for the owner, with what `undoChange` takes to put back what there was. It announces
 * the change itself, because another payee can make a transaction pay a bill, which is undone too.
 */
export async function changeForUndo(
  db: Db,
  target: BulkTarget,
  changes: BulkChanges,
): Promise<BulkResult> {
  const { before, after, changedIds, ...counts } = db.transaction((tx) => {
    const ids = withParts(tx, readTarget(tx, target).transactionIds);
    const before = readLines(tx, ids);
    const result = changeInBulk(tx, target, changes);
    return { before, after: readLines(tx, ids), ...result };
  });
  await emitChanged(db, changedIds);
  const { id, recurringOccurrenceId } = transactions;
  const paying = db
    .select({ id, recurringOccurrenceId })
    .from(transactions)
    .where(inIds(id, changes.payeeName === undefined ? [] : changedIds))
    .all();
  const paid = new Map(paying.map((row) => [row.id, row.recurringOccurrenceId]));
  return { changed: changedIds.length, ...counts, undo: compare(before, after, paid) };
}

/**
 * Puts back what a change in bulk replaced. A transaction in which any of that has changed again since
 * stays as it is, with all of its parts: what the owner did last counts. So does one that was linked
 * as a transfer since. Other changes to it, and other tags, are left alone. What has everything back
 * already counts neither as changed nor as stayed, so it does no harm to ask twice.
 */
export function undoChange(db: Db, { lines }: BulkUndo): { changedIds: string[]; stayed: number } {
  return db.transaction((tx) => {
    const changeOf = new Map(lines.flatMap(({ ids, ...change }) => ids.map((id) => [id, change])));
    type Change = Omit<ChangedLines, 'ids'>;
    const found = readLines(tx, [...changeOf.keys()]);
    const byTransaction = Map.groupBy(changeOf, ([id, { parentId }]) => parentId ?? id);

    const whole = [...byTransaction.keys()];
    const { id, parentId, deletedAt } = transactions;
    const live = tx
      .select({ id, parentId })
      .from(transactions)
      .where(and(isNull(deletedAt), or(inIds(id, whole), inIds(parentId, whole))))
      .all();
    const liveIds = idsOf(live);
    const splits = new Set(live.map((row) => row.parentId));
    const known = {
      categories: idsOf(tx.select().from(categories).all()),
      payees: idsOf(tx.select().from(payees).all()),
      tags: idsOf(tx.select().from(tags).all()),
    };

    const has = ({ row }: Line, values: Values) =>
      fields.every((field) => !(field in values) || isSame(row[field], values[field]));
    const isBack = (line: Line, { before, addedTagIds, removedTagIds }: Change) =>
      has(line, before) &&
      !addedTagIds.some((tagId) => line.tagIds.includes(tagId)) &&
      removedTagIds.every((tagId) => line.tagIds.includes(tagId) || !known.tags.has(tagId));
    const canGoBack = (line: Line, { before, after, transferId }: Change) =>
      has(line, after) &&
      // The parts have the categories of a split.
      !(before.categoryId && splits.has(line.row.id)) &&
      !('categoryId' in before && line.transferId && line.transferId !== transferId) &&
      (!before.categoryId || known.categories.has(before.categoryId)) &&
      (!before.payeeId || known.payees.has(before.payeeId));
    /** The lines of a transaction with what changed in them, or null when one of them is gone. */
    const linesOf = (id: string) => {
      const all = (byTransaction.get(id) ?? []).flatMap(([lineId, change]) => {
        const line = found.get(lineId);
        const isThere = liveIds.has(lineId) && line?.row.parentId === change.parentId;
        return line && isThere ? [{ line, change }] : [];
      });
      return liveIds.has(id) && all.length === byTransaction.get(id)?.length ? all : null;
    };

    const changedIds: string[] = [];
    const back: { line: Line; change: Change }[] = [];
    let stayed = 0;
    for (const id of whole) {
      const all = linesOf(id);
      if (all?.every(({ line, change }) => isBack(line, change))) continue;
      if (all?.every(({ line, change }) => canGoBack(line, change))) {
        changedIds.push(id);
        back.push(...all);
      } else stayed += 1;
    }

    putBack(
      tx,
      back.map(({ line, change }) => {
        const { before, addedTagIds, removedTagIds, tagIds, marked } = change;
        // Tags that the owner has changed since are set by hand, whatever they were before.
        const isKept = (field: ManualField) =>
          !marked.includes(field) || (field === 'tags' && !isSame(line.tagIds, tagIds));
        return {
          id: line.row.id,
          values: { ...before, manualFields: line.row.manualFields.filter(isKept) },
          addTagIds: removedTagIds.filter(
            (tagId) => known.tags.has(tagId) && !line.tagIds.includes(tagId),
          ),
          removeTagIds: addedTagIds,
        };
      }),
    );
    // Whoever is told of this opens the bill again, as when its payment is deleted.
    const released = back.filter(
      ({ line, change: { before, paidOccurrenceId } }) =>
        'payeeId' in before &&
        paidOccurrenceId &&
        line.row.recurringOccurrenceId === paidOccurrenceId,
    );
    linkOccurrences(
      tx,
      released.map(({ line }) => ({ transactionId: line.row.id, occurrenceId: null })),
    );
    return { changedIds, stayed };
  });
}
