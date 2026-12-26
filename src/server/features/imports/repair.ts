import { and, eq, isNotNull, type SQLWrapper, sql } from 'drizzle-orm';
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
 * It changes no transaction, and skips what the records do not tell for sure (`unclearBy`): when another
 * transaction has something of the purchase by now, and when this one has an id of another purchase. One
 * case is known that this misses: with two equal purchases and two imports that were undone, one can still
 * get an id of the other. Whatever goes wrong with a case, the records are as good as they were, so it only
 * warns, and goes on with the others.
 */
export function repairInherited(db: Db) {
  let problems: Error[];
  try {
    let isDue = false;
    problems = eachLost(db, () => {
      isDue = true;
    });
    // Most often there is nothing to do, which must not wait for another program that writes.
    if (isDue) {
      problems = db.transaction(
        (tx) => eachLost(tx, (lost) => tx.transaction((step) => giveBack(step, lost))),
        { behavior: 'immediate' },
      );
    }
  } catch (error) {
    problems = [error as Error];
  }
  if (!problems[0]) return;
  console.warn(
    `A file may bring back a transaction that was deleted for good, because what an earlier version noted could not be used: ${problems[0].message}. Open Fin tries again when it starts.`,
  );
}

type Unburied = BatchChanges['unburied'][number];
interface Id {
  accountId: string;
  source: string;
  externalId: string;
}
interface Lost {
  heir: { id: string; isHere: boolean };
  tombstones: Unburied['tombstones'];
  former: Id;
}

function giveBack(db: Db, { heir, tombstones, former }: Lost) {
  if (heir.isHere) {
    inherit(db, [{ transactionId: heir.id, tombstones }]);
    return;
  }
  const facts = tombstones.map(({ id: _, ...fact }) => ({ ...fact, rowId: heir.id }));
  saveTombstones(db, [...facts, { ...former, rowId: heir.id }]);
}

/**
 * Hands over what earlier versions left behind, with the transaction it belongs to. Each is looked up when
 * it is its turn, so that it goes by what was written for the ones before. Gives what went wrong.
 */
function eachLost(db: Db, handle: (lost: Lost) => void): Error[] {
  const { id, status, changes, committedAt } = importBatches;
  const batches = db
    .select({
      ...{ id, status, committedAt: sql<string>`coalesce(${committedAt}, '')` },
      notes:
        sql`iif(json_valid(${changes}), json_extract(${changes}, '$.unburied'), '[null]')`.mapWith(
          (text: string): unknown[] => JSON.parse(text),
        ),
    })
    .from(importBatches)
    .where(
      sql`iif(json_valid(${changes}), json_array_length(${changes}, '$.unburied') > 0, ${changes} is not null)`,
    )
    .orderBy(committedAt)
    .all();
  if (batches.length === 0) return [];
  const problems: Error[] = [];
  const cases = batches.flatMap(({ notes, ...batch }) => {
    const sound = notes.filter(isSound);
    if (sound.length < notes.length) problems.push(new Error('a note is damaged'));
    return sound.map((one) => ({ ...one, batch }));
  });
  const [heirOf, accountIds] = [readHeirs(db, cases), readAccountIds(db)];
  const isUnclear = unclearBy(db, accountIds, cases);
  for (const { transactionId, tombstones, batch } of cases) {
    try {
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
      if (isUnclear({ transactionId, tombstones: left }, heir.id, batch)) continue;
      handle({ heir, tombstones: left, former });
    } catch (error) {
      problems.push(error as Error);
    }
  }
  return problems;
}

/** Whether a note says at least which transaction was added for which one. */
function isSound(note: unknown): note is Unburied {
  const { transactionId, tombstones } = (note ?? {}) as Partial<Unburied>;
  return (
    typeof transactionId === 'string' &&
    Array.isArray(tombstones) &&
    tombstones.every((one) => typeof (one?.rowId ?? one?.id) === 'string')
  );
}

/**
 * Whether nothing says for sure that what was known of the one that went belongs to its heir. That is so
 * when another transaction has something of it by now. An id is of one transaction only. Content can be of
 * equal purchases, so there it counts who got it after the import that added this one again: that can be
 * this very purchase, added once more from another file because it was not known. It is also so when a file
 * was matched the other way round, and the heir has an id that was noted for an equal purchase.
 */
function unclearBy(db: Db, accountIds: Set<string>, unburied: Unburied[]) {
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
  const nameOf = (
    one: Pick<Unburied['tombstones'][number], 'accountId' | 'source' | 'externalId'>,
  ) => JSON.stringify([one.accountId, one.source, one.externalId]);
  /** The purchases that each id was noted for. */
  const noted = new Map<string, Set<string>>();
  for (const { transactionId, tombstones } of unburied) {
    for (const { externalId, ...fact } of tombstones) {
      if (!externalId) continue;
      const name = nameOf({ ...fact, externalId });
      noted.set(name, (noted.get(name) ?? new Set()).add(originOf(transactionId)));
    }
  }
  const [known, gone] = [transactionExternalIds, importTombstones];
  const { rowId, accountId, source, externalId } = gone;
  // Read at once, as no index is by this row.
  const buried = Map.groupBy(
    db
      .select({ rowId, accountId, source, externalId })
      .from(gone)
      .where(isNotNull(externalId))
      .all(),
    ({ rowId }) => rowId,
  );
  const idsOf = (id: string) => [
    ...db.select().from(known).where(eq(known.transactionId, id)).all(),
    ...(buried.get(id) ?? []),
  ];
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
    const purchase = originOf(transactionId);
    const isMixed = idsOf(heirId).some((one) =>
      [...(noted.get(nameOf(one)) ?? [])].some((other) => other !== purchase),
    );
    if (isMixed) return true;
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
const readGiven = (db: Db): Given[] => {
  const changes = sql`iif(json_valid(batch.changes), batch.changes, '{}')`;
  return db.all(sql`
    select batch.id as batchId, batch.committed_at as committedAt,
      one.value ->> 'transactionId' as id, one.value ->> 'externalId' as print
    from ${importBatches} as batch, json_each(${changes}, '$.externalIds') as one
    where one.value ->> 'source' = ${contentSource}
    union all
    select batch.id, batch.committed_at, one.value ->> 'id', one.value ->> '$.after.fingerprint'
    from ${importBatches} as batch, json_each(${changes}, '$.matched') as one
    where one.value ->> '$.after.fingerprint' is not null`);
};
