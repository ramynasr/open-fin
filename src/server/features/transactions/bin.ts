import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { accounts, attachments, payees, transactions } from '../../../db/schema/index.ts';
import type { DeletedTransaction } from '../../../shared/transactions.ts';
import { inIds } from '../../lib/in-ids.ts';
import { contentsAttachedTo, deleteUnused } from '../attachments/storage.ts';
import { readKnownIds, saveTombstones, tombstonesOf } from '../imports/tombstones.ts';
import { readAsked } from '../sync/posted.ts';

/*
 * The bin: transactions that the owner, or a sync, deleted. They stay as they were until they are
 * restored (`restoreTransactions`) or deleted for good, which nothing does by itself.
 */

const isInBin = and(isNotNull(transactions.deletedAt), isNull(transactions.parentId));

/** All of it, the last deleted first. */
export function listDeleted(db: Db): DeletedTransaction[] {
  const { id, accountId, date, amount, originalDescription, deletedAt } = transactions;
  const files = Map.groupBy(
    db
      .select({
        transactionId: attachments.transactionId,
        file: { id: attachments.id, fileName: attachments.fileName },
      })
      .from(attachments)
      .innerJoin(transactions, eq(id, attachments.transactionId))
      .where(isInBin)
      .orderBy(attachments.id)
      .all(),
    ({ transactionId }) => transactionId,
  );
  return db
    .select({
      ...{ id, accountId, date, amount, originalDescription, deletedAt },
      ...{ currency: accounts.currency, payeeName: payees.name },
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, accountId))
    .leftJoin(payees, eq(payees.id, transactions.payeeId))
    .where(isInBin)
    .orderBy(desc(deletedAt), desc(date), desc(id))
    .all()
    .map(({ deletedAt, ...row }) => ({
      ...row,
      deletedAt: deletedAt ?? '',
      files: files.get(row.id)?.map(({ file }) => file) ?? [],
    }));
}

/**
 * Deletes for good those of these that are in the bin. Their parts, tags, links and files go along. An
 * import goes on leaving them out, for which it remembers what it knew them by. One about which the
 * owner is still asked whether the bank has posted it stays, or the question would have no answer.
 */
export function purgeDeleted(db: Db, ids: string[]): { purgedIds: string[]; kept: number } {
  const { files, ...result } = db.transaction((tx) => {
    const isMeant = and(isInBin, inIds(transactions.id, ids));
    const found = tx.select().from(transactions).where(isMeant).all();
    const asked = readAsked(tx);
    const rows = found.filter(({ id }) => !asked.has(id));
    const purgedIds = rows.map(({ id }) => id);
    const isGone = inIds(transactions.id, purgedIds);
    const files = contentsAttachedTo(tx, isGone);

    const known = tombstonesOf(
      tx,
      rows.map((row) => ({ row, fingerprint: row.fingerprint })),
      readKnownIds(tx, purgedIds),
    );
    // The app's own export knows also the others, by their own id.
    const isKnown = new Set(known.map(({ rowId }) => rowId));
    const others = rows.filter(({ id }) => !isKnown.has(id));
    saveTombstones(tx, [
      ...known,
      ...others.map(({ id: rowId, accountId }) => ({ rowId, accountId })),
    ]);
    // The database takes along what refers to them.
    tx.delete(transactions).where(isGone).run();
    return { files, purgedIds, kept: found.length - rows.length };
  });
  deleteUnused(db, files);
  return result;
}
