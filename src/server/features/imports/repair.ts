import { and, eq, type SQLWrapper, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  importBatches,
  importTombstones,
  transactionExternalIds,
  transactions,
} from '../../../db/schema/index.ts';
import { inIds } from '../../lib/in-ids.ts';
import { type BatchChanges, inherit } from './commit.ts';
import { keyOf } from './dedupe.ts';
import { contentSource, removedRow } from './known.ts';
import { formerSource } from './own.ts';
import { readAccountIds, saveTombstones } from './tombstones.ts';
import { readHeirs } from './undo.ts';

/**
 * A transaction that an import adds for one that was gone for good takes over all that this one was known
 * by (`inherit`). Earlier versions did not do that, so another file that had the purchase could bring it
 * back once it was deleted again. Each import noted what it knew then, and for which row, so this gives it
 * to the one that stands for the purchase by now. It runs at each start and for each backup that is
 * restored, and does nothing the second time.
 *
 * It never guesses, and changes no transaction; see `isTaken`. Whatever goes wrong, the records are as good
 * as they were, so it only warns.
 */
export function repairInherited(db: Db) {
  try {
    // Most often there is nothing to do, which must not wait for another program that writes.
    if (findLost(db).next().done) return;
    db.transaction(
      (tx) => {
        for (const { heir, tombstones, former } of findLost(tx)) {
          if (heir.isHere) inherit(tx, [{ transactionId: heir.id, tombstones }]);
          else {
            const facts = tombstones.map(({ id: _, ...fact }) => ({ ...fact, rowId: heir.id }));
            saveTombstones(tx, [...facts, { ...former, rowId: heir.id }]);
          }
        }
      },
      { behavior: 'immediate' },
    );
  } catch (error) {
    console.warn(
      `A file may bring back a transaction that was deleted for good, because what an earlier version noted could not be read: ${(error as Error).message}. Open Fin tries again when it starts.`,
    );
  }
}

type Unburied = BatchChanges['unburied'][number];
interface Id {
  accountId: string;
  source: string;
  externalId: string;
}

/**
 * What earlier versions left behind, with the transaction it belongs to. Each is looked up when it is
 * asked for, so that it goes by what was written for the ones before.
 */
function* findLost(db: Db) {
  const { id, status, changes, committedAt } = importBatches;
  const batches = db
    .select({
      ...{ id, status, committedAt: sql<string>`coalesce(${committedAt}, '')` },
      unburied: sql`json_extract(${changes}, '$.unburied')`.mapWith((text: string): Unburied[] =>
        JSON.parse(text),
      ),
    })
    .from(importBatches)
    .where(sql`json_array_length(${changes}, '$.unburied') > 0`)
    .orderBy(committedAt)
    .all();
  if (batches.length === 0) return;
  const [heirOf, accountIds] = [readHeirs(db), readAccountIds(db)];
  const isTaken = takenSince(
    db,
    accountIds,
    batches.flatMap(({ unburied }) => unburied),
  );
  for (const { unburied, ...batch } of batches) {
    for (const { transactionId, tombstones } of unburied) {
      const heir = heirOf(transactionId);
      // Undoing the import gave back what it knew, unless the owner kept the transaction.
      const isKept = heir?.isHere && heir.id === transactionId;
      if (!heir || (batch.status === 'undone' && !isKept)) continue;
      const left = tombstones.filter(({ accountId }) => accountIds.has(accountId));
      const [first] = left;
      if (!first) continue;
      const externalId = first.rowId ?? first.id;
      const former = { accountId: first.accountId, source: formerSource, externalId };
      if (holdersOf(db, former).includes(heir.id)) continue;
      if (isTaken({ transactionId, tombstones: left }, heir.id, batch)) continue;
      yield { heir, tombstones: left, former };
    }
  }
}

/**
 * Whether another transaction has something by now that was known of the one that went. Then nothing says
 * which of the two the rest belongs to. An id is of one transaction only. Content can be of equal
 * purchases, so there it counts who got it after the import that added this one again: that can be this
 * very purchase, added once more from another file because it was not known.
 */
function takenSince(db: Db, accountIds: Set<string>, unburied: Unburied[]) {
  const before = new Map(
    unburied.map(({ transactionId, tombstones: [first] }) => [
      transactionId,
      first && (first.rowId ?? first.id),
    ]),
  );
  /** The first one of a purchase that went and was added again, maybe more than once. */
  const originOf = (id: string): string => {
    const earlier = before.get(id);
    return earlier && earlier < id ? originOf(earlier) : id;
  };
  let given: Given[] | undefined;
  return (
    { transactionId, tombstones }: Unburied,
    heirId: string,
    batch: { id: string; committedAt: string },
  ) => {
    const hasId = tombstones.some(
      ({ accountId, source, externalId }) =>
        source &&
        externalId &&
        holdersOf(db, { accountId, source, externalId }).some((id) => id !== heirId),
    );
    if (hasId) return true;
    const keys = new Set(tombstones.flatMap(({ fingerprint }) => fingerprint ?? []).map(keyOf));
    return [...keys].some((key) =>
      holdersOfContent(db, accountIds, key).some(({ id, batchId, since }) => {
        if (id === heirId) return false;
        // Ids sort in the order they were made.
        if (before.has(id)) return originOf(id) > transactionId;
        if (id > transactionId && batchId !== batch.id) return true;
        given ??= readGiven(db);
        const own = given.filter((one) => one.id === id && keyOf(one.print) === key);
        if (own.some(({ committedAt }) => committedAt > batch.committedAt)) return true;
        const isOfBatch = own.some(({ batchId }) => batchId === batch.id);
        return since !== null && since > batch.committedAt && !isOfBatch;
      }),
    );
  };
}

/** The transactions, here or gone for good, that are known by this id. */
function holdersOf(db: Db, { accountId, source, externalId }: Id): string[] {
  const isId = (table: typeof transactionExternalIds | typeof importTombstones) =>
    and(eq(table.accountId, accountId), eq(table.source, source), eq(table.externalId, externalId));
  const [known, gone] = [transactionExternalIds, importTombstones];
  return [
    ...db.select({ id: known.transactionId }).from(known).where(isId(known)).all(),
    ...db.select({ id: removedRow }).from(gone).where(isId(gone)).all(),
  ].map(({ id }) => id);
}

/**
 * The transactions, here or gone for good, that are known by this content, with the import that added them
 * or the time they got it, where that is known. Names the accounts, as the indexes begin with them.
 */
function holdersOfContent(db: Db, accountIds: Set<string>, key: string) {
  const [known, gone] = [transactionExternalIds, importTombstones];
  const none = sql<null>`null`;
  const isIn = (table: typeof known | typeof gone | typeof transactions) =>
    inIds(table.accountId, accountIds);
  // A stored content key is `<key>:<count>`, and `;` comes after `:`.
  const hasKey = (column: SQLWrapper) =>
    sql`${column} >= ${`${key}:`} and ${column} < ${`${key};`}`;
  const { id, importBatchId, fingerprint } = transactions;
  return [
    ...db
      .select({ id: known.transactionId, batchId: none, since: known.createdAt })
      .from(known)
      .where(and(isIn(known), eq(known.source, contentSource), hasKey(known.externalId)))
      .all(),
    ...db
      .select({ id, batchId: importBatchId, since: none })
      .from(transactions)
      .where(and(isIn(transactions), hasKey(fingerprint)))
      .all(),
    ...db
      .select({ id: removedRow, batchId: none, since: none })
      .from(gone)
      .where(and(isIn(gone), hasKey(gone.fingerprint)))
      .all(),
  ];
}

interface Given {
  batchId: string;
  committedAt: string;
  id: string;
  print: string;
}

/** The content keys that imports gave to transactions which were here before. */
const readGiven = (db: Db): Given[] =>
  db.all(sql`
    select batch.id as batchId, batch.committed_at as committedAt,
      one.value ->> 'transactionId' as id, one.value ->> 'externalId' as print
    from ${importBatches} as batch, json_each(batch.changes, '$.externalIds') as one
    where one.value ->> 'source' = ${contentSource}
    union all
    select batch.id, batch.committed_at, one.value ->> 'id', one.value ->> '$.after.fingerprint'
    from ${importBatches} as batch, json_each(batch.changes, '$.matched') as one
    where one.value ->> '$.after.fingerprint' is not null`);
