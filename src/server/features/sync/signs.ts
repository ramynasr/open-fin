import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  importBatches,
  syncAccountLinks,
  syncRuns,
  transactionExternalIds,
  transactions,
} from '../../../db/schema/index.ts';
import type { LinkUpdate, OtherwiseImport, SyncRow } from '../../../shared/sync.ts';
import { dropCheck, fullId, hostOf, idSourceOf, type Link, mappedLinks } from './service.ts';
import { type Connection, changeState, findConnection, stateOf } from './store.ts';

/*
 * Some banks write money out above zero. Nothing in what they send proves which way they do it, so the
 * owner says so for each account. What waits, and what was handed over, stays as the bank sent it. The
 * answer is applied wherever an amount is shown, compared between hosts or given to the import.
 */

/** Whether a host writes amounts with the other sign than Open Fin. Undefined until the owner said so. */
export const invertsAmounts = (
  connection: Pick<Connection, 'state'>,
  linkId: string,
  host: string,
): boolean | undefined => stateOf(connection).invertAmounts[linkId]?.[host];

/** The amount with the sign that Open Fin uses: below zero for money out and for what is owed. */
export const signed = (amount: number, isInverted: boolean | undefined): number =>
  isInverted && amount !== 0 ? -amount : amount;

/** A row of the bank as it is in the ledger. */
export const asHere = (
  connection: Pick<Connection, 'state'>,
  linkId: string,
  row: SyncRow,
): SyncRow => ({
  ...row,
  amount: signed(row.amount, invertsAmounts(connection, linkId, hostOf(row.externalId))),
});

/** The imports still in place that added rows a host sent of this account, newest first. */
const importsOf = (db: Db, connection: Connection, { remoteId }: Link, host: string): string[] => {
  const prefix = fullId(host, remoteId, '');
  const ids = transactionExternalIds;
  return db
    .selectDistinct({ id: importBatches.id, at: importBatches.committedAt })
    .from(ids)
    .innerJoin(transactions, eq(transactions.id, ids.transactionId))
    .innerJoin(importBatches, eq(importBatches.id, transactions.importBatchId))
    .where(
      and(
        eq(ids.source, idSourceOf(connection, host)),
        sql`substr(${ids.externalId}, 1, length(${prefix})) = ${prefix}`,
        ...[eq(importBatches.source, 'sync'), eq(importBatches.status, 'committed')],
        isNull(transactions.deletedAt),
      ),
    )
    .orderBy(desc(importBatches.committedAt), desc(importBatches.id))
    .all()
    .map(({ id }) => id);
};

/**
 * Saves what the owner said about the amounts of a host. What was imported stays as it is. Those imports are
 * noted, because the owner may undo them, and what was undone before has to come again.
 */
export function answerSign(
  db: Db,
  link: Link,
  { host, isInverted }: NonNullable<LinkUpdate['amounts']>,
) {
  const connection = findConnection(db, link.connectionId);
  const { invertAmounts, importedOtherwise } = stateOf(connection);
  const before = invertAmounts[link.id]?.[host];
  if (before === isInverted) return;
  changeState(db, connection.id, () => ({
    invertAmounts: {
      ...invertAmounts,
      [link.id]: { ...invertAmounts[link.id], [host]: isInverted },
    },
  }));
  dropCheck(db, link);
  if (before === undefined) return;
  // There are two signs only: on a change back, just those that had the wrong one until now are right.
  const others = importedOtherwise[link.id] ?? [];
  const all = importsOf(db, connection, link, host);
  const now = [
    ...all.filter((id) => !others.includes(id)),
    ...others.filter((id) => !all.includes(id)),
  ];
  changeState(db, connection.id, () => ({
    importedOtherwise: { ...importedOtherwise, [link.id]: now },
  }));
  if (hasUndone(db, connection.id)) readAgain(db, connection.id, [link]);
}

const hasUndone = (db: Db, connectionId: string): boolean =>
  db
    .select({ id: syncRuns.id })
    .from(syncRuns)
    .innerJoin(importBatches, eq(importBatches.id, syncRuns.importBatchId))
    .where(and(eq(syncRuns.connectionId, connectionId), eq(importBatches.status, 'undone')))
    .get() !== undefined;

/**
 * Has the next sync ask for all days again, and take rows that are not here any more for new ones. The
 * import knows by their ids those that still are, and those that the owner deleted.
 */
function readAgain(db: Db, connectionId: string, links: Link[]) {
  const { externalId } = transactionExternalIds;
  const linkIds = links.map(({ id }) => id);
  const { handedOver, sentFrom } = stateOf(findConnection(db, connectionId));
  const left = links.map(({ id, accountId }) => {
    const rows = handedOver[id] ?? [];
    const isHere = and(
      eq(transactionExternalIds.accountId, accountId ?? ''),
      inArray(
        externalId,
        rows.map((row) => row.externalId),
      ),
    );
    const known = db.select({ externalId }).from(transactionExternalIds).where(isHere).all();
    const here = new Set(known.map((row) => row.externalId));
    return [id, rows.filter((row) => here.has(row.externalId))] as const;
  });
  changeState(db, connectionId, () => ({
    handedOver: { ...handedOver, ...Object.fromEntries(left) },
    sentFrom: Object.fromEntries(Object.entries(sentFrom).filter(([id]) => !linkIds.includes(id))),
  }));
  db.update(syncAccountLinks)
    .set({ lastSyncedAt: null })
    .where(inArray(syncAccountLinks.id, linkIds))
    .run();
}

/**
 * Before a sync: when the owner has undone an import that had the other sign, its rows come again. An
 * import has the rows of all accounts of one sync, so those of the others come again too.
 */
export function readUndoneAgain(db: Db, connectionId: string) {
  const { importedOtherwise } = stateOf(findConnection(db, connectionId));
  const ids = Object.values(importedOtherwise).flat();
  if (ids.length === 0) return;
  const inPlace = new Set(readImports(db, ids).map(({ id }) => id));
  if (ids.every((id) => inPlace.has(id))) return;
  readAgain(db, connectionId, mappedLinks(db, connectionId));
  changeState(db, connectionId, () => ({
    importedOtherwise: Object.fromEntries(
      Object.entries(importedOtherwise).map(([linkId, all]) => [
        linkId,
        all.filter((id) => inPlace.has(id)),
      ]),
    ),
  }));
}

const readImports = (db: Db, ids: string[]): OtherwiseImport[] =>
  db
    .select({ id: importBatches.id, committedAt: importBatches.committedAt })
    .from(importBatches)
    .where(and(inArray(importBatches.id, ids), eq(importBatches.status, 'committed')))
    .orderBy(desc(importBatches.committedAt), desc(importBatches.id))
    .all();

/** The imports of an account at the bank that still have the sign from before the owner changed it. */
export function readOtherwise(db: Db, connection: Connection, linkId: string): OtherwiseImport[] {
  const ids = stateOf(connection).importedOtherwise[linkId] ?? [];
  return ids.length === 0 ? [] : readImports(db, ids);
}
