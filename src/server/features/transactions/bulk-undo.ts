import { and, isNull, or } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { categories, payees, tags, transactions } from '../../../db/schema/index.ts';
import type {
  BulkChanges,
  BulkResult,
  BulkTarget,
  BulkUndo,
  ChangedLines,
} from '../../../shared/transactions.ts';
import { inIds } from '../../lib/in-ids.ts';
import { putBack, readTags } from '../../lib/transactions.ts';
import { changeInBulk, readTarget } from './bulk.ts';
import { withParts } from './links.ts';

type Row = typeof transactions.$inferSelect;
type Values = ChangedLines['before'];

const fields = [
  'payeeId',
  'categoryId',
  'categorySource',
  'notes',
  'reviewed',
  'flag',
  'excludeFromPlan',
  'excludeFromReports',
  'derivedExclusions',
] as const satisfies (keyof Values)[];

const idsOf = (rows: { id: string }[]) => new Set(rows.map(({ id }) => id));

const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function readLines(db: Db, ids: string[]) {
  const tagIds = readTags(db, ids);
  const rows = db.select().from(transactions).where(inIds(transactions.id, ids)).all();
  return new Map(rows.map((row) => [row.id, { row, tagIds: tagIds.get(row.id) ?? [] }]));
}
type Lines = ReturnType<typeof readLines>;

/** What is different now, with the lines together that changed in the same way. */
function compare(before: Lines, after: Lines): BulkUndo {
  const alike = new Map<string, ChangedLines>();
  for (const [id, old] of before) {
    const now = after.get(id);
    if (!now) continue;
    const changed = fields.filter((field) => !isSame(old.row[field], now.row[field]));
    const pick = (row: Row): Values =>
      Object.fromEntries(changed.map((field) => [field, row[field]]));
    const change = {
      before: pick(old.row),
      after: pick(now.row),
      addedTagIds: now.tagIds.filter((tagId) => !old.tagIds.includes(tagId)),
      removedTagIds: old.tagIds.filter((tagId) => !now.tagIds.includes(tagId)),
      marked: now.row.manualFields.filter((field) => !old.row.manualFields.includes(field)),
    };
    if (changed.length + change.addedTagIds.length + change.removedTagIds.length === 0) continue;
    const key = JSON.stringify(change);
    const group = alike.get(key);
    if (group) group.ids.push(id);
    else alike.set(key, { ids: [id], ...change });
  }
  return { lines: [...alike.values()] };
}

/** `changeInBulk` for the owner, with what `undoChange` takes to put back what there was. */
export function changeForUndo(db: Db, target: BulkTarget, changes: BulkChanges) {
  return db.transaction((tx) => {
    const ids = withParts(tx, readTarget(tx, target).transactionIds);
    const before = readLines(tx, ids);
    const result = changeInBulk(tx, target, changes);
    const undo = compare(before, readLines(tx, ids));
    return { ...result, undo } satisfies Omit<BulkResult, 'changed'> & { changedIds: string[] };
  });
}

/**
 * Puts back what a change in bulk replaced. A transaction in which any of that has changed again since
 * stays as it is, with all of its parts: what the owner did last counts. Other changes to it, and
 * other tags, are left alone.
 */
export function undoChange(db: Db, { lines }: BulkUndo): { changedIds: string[]; stayed: number } {
  return db.transaction((tx) => {
    const changeOf = new Map(lines.flatMap(({ ids, ...change }) => ids.map((id) => [id, change])));
    const found = readLines(tx, [...changeOf.keys()]);
    const wholeOf = (id: string) => found.get(id)?.row.parentId ?? id;
    const byTransaction = Map.groupBy(changeOf.keys(), wholeOf);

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

    const canGoBack = (id: string) => {
      const line = found.get(id);
      const change = changeOf.get(id);
      if (!line || !change || !liveIds.has(id)) return false;
      const { before, after } = change;
      return (
        fields.every((field) => !(field in after) || isSame(line.row[field], after[field])) &&
        // The parts have the categories of a split.
        !('categoryId' in before && splits.has(id)) &&
        (!before.categoryId || known.categories.has(before.categoryId)) &&
        (!before.payeeId || known.payees.has(before.payeeId))
      );
    };
    const changedIds = whole.filter(
      (id) => liveIds.has(id) && byTransaction.get(id)?.every(canGoBack),
    );
    const back = changedIds.flatMap((id) => byTransaction.get(id) ?? []);
    putBack(
      tx,
      back.flatMap((id) => {
        const line = found.get(id);
        const change = changeOf.get(id);
        if (!line || !change) return [];
        const { before, addedTagIds, removedTagIds, marked } = change;
        const manualFields = line.row.manualFields.filter((field) => !marked.includes(field));
        return {
          id,
          values: { ...before, manualFields },
          addTagIds: removedTagIds.filter(
            (tagId) => known.tags.has(tagId) && !line.tagIds.includes(tagId),
          ),
          removeTagIds: addedTagIds,
        };
      }),
    );
    return { changedIds, stayed: whole.length - changedIds.length };
  });
}
