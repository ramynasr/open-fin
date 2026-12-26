import { and, eq, or, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  importBatches,
  importTombstones,
  transactionExternalIds,
  transactions,
} from '../../../db/schema/index.ts';
import { type BatchChanges, inherit } from './commit.ts';
import { contentSource, removedRow } from './known.ts';
import { formerSource } from './own.ts';
import { readAccountIds, saveTombstones } from './tombstones.ts';
import { readHeirs } from './undo.ts';

/**
 * A transaction that an import adds for one that was gone for good takes over all that this one was known
 * by (`inherit`). Earlier versions did not do that, so another file that had the purchase could bring it
 * back once it was deleted again. Each import noted what it knew then, and for which row, so this gives it
 * to the one that stands for the purchase by now. It runs at each start and does nothing the second time.
 *
 * It never guesses, and changes no transaction. When another row has something of it by now, nothing says
 * which of the two the rest belongs to, and all stays as it is.
 */
export function repairInherited(db: Db) {
  db.transaction(
    (tx) => {
      const { status, changes, committedAt } = importBatches;
      const batches = tx
        .select({
          status,
          unburied: sql`json_extract(${changes}, '$.unburied')`.mapWith(
            (text: string): BatchChanges['unburied'] => JSON.parse(text),
          ),
        })
        .from(importBatches)
        .where(sql`json_array_length(${changes}, '$.unburied') > 0`)
        .orderBy(committedAt)
        .all();
      if (batches.length === 0) return;
      const [heirOf, accountIds] = [readHeirs(tx), readAccountIds(tx)];
      for (const { status, unburied } of batches) {
        for (const { transactionId, tombstones } of unburied) {
          const heir = heirOf(transactionId);
          // Undoing the import gave back what it knew, unless the owner kept the transaction.
          const isKept = heir?.isHere && heir.id === transactionId;
          if (!heir || (status === 'undone' && !isKept)) continue;
          const left = tombstones.filter(({ accountId }) => accountIds.has(accountId));
          const [first] = left;
          if (!first) continue;
          const { accountId } = first;
          const former = { accountId, source: formerSource, externalId: first.rowId ?? first.id };
          if (holdersOf(tx, former).has(heir.id)) continue;
          if (left.some((fact) => [...holdersOf(tx, fact)].some((id) => id !== heir.id))) continue;
          if (heir.isHere) inherit(tx, [{ transactionId: heir.id, tombstones: left }]);
          else {
            const facts = left.map(({ id: _, ...fact }) => ({ ...fact, rowId: heir.id }));
            saveTombstones(tx, [...facts, { ...former, rowId: heir.id }]);
          }
        }
      }
    },
    { behavior: 'immediate' },
  );
}

type Fact = Pick<typeof importTombstones.$inferSelect, 'accountId' | 'source' | 'externalId'> & {
  fingerprint?: string | null;
};

/** The transactions, here or gone for good, that are known by this id or this content. */
function holdersOf(db: Db, { accountId, source, externalId, fingerprint }: Fact): Set<string> {
  const [known, gone] = [transactionExternalIds, importTombstones];
  const isId = (table: typeof known | typeof gone) =>
    source && externalId
      ? and(
          eq(table.accountId, accountId),
          eq(table.source, source),
          eq(table.externalId, externalId),
        )
      : undefined;
  const isContent = and(eq(known.source, contentSource), eq(known.externalId, fingerprint ?? ''));
  const { id } = transactions;
  const rows = [
    ...db
      .select({ id: known.transactionId })
      .from(known)
      .where(or(isId(known), isContent))
      .all(),
    ...db
      .select({ id })
      .from(transactions)
      .where(eq(transactions.fingerprint, fingerprint ?? ''))
      .all(),
    ...db
      .select({ id: removedRow })
      .from(gone)
      .where(or(isId(gone), eq(gone.fingerprint, fingerprint ?? '')))
      .all(),
  ];
  return new Set(rows.map((row) => row.id));
}
