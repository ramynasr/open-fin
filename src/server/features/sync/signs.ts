import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  importBatches,
  syncAccountLinks,
  syncRuns,
  transactionExternalIds,
  transactions,
} from '../../../db/schema/index.ts';
import type { LinkUpdate, OtherwiseImport, SyncRow, UndoneImport } from '../../../shared/sync.ts';
import { inIds } from '../../lib/in-ids.ts';
import { compareRows, contentKey, type Incoming } from '../imports/dedupe.ts';
import { loadKnown } from '../imports/known.ts';
import { review } from '../imports/pipeline.ts';
import { findPreview } from '../imports/service.ts';
import type { Handover } from './handover.ts';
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

/** The imports still in place that added rows a host sent of this account, also deleted ones. */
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
  const { invertAmounts, importedOtherwise, importedBothWays } = stateOf(connection);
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
  const mixed = importedBothWays[link.id] ?? [];
  const all = importsOf(db, connection, link, host);
  const now = [
    ...all.filter((id) => !others.includes(id) || mixed.includes(id)),
    ...others.filter((id) => !all.includes(id)),
  ];
  changeState(db, connection.id, () => ({
    importedOtherwise: { ...importedOtherwise, [link.id]: now },
  }));
  if (undoneOf(db, connection.id).length > 0) readAgain(db, connection.id, [link]);
}

/** Notes that a row of an earlier import now has the sign from after the change. */
export function noteTurned(
  db: Db,
  connectionId: string,
  linkId: string,
  { importBatchId }: { importBatchId: string | null },
) {
  const { importedOtherwise, importedBothWays } = stateOf(findConnection(db, connectionId));
  if (!importBatchId || !importedOtherwise[linkId]?.includes(importBatchId)) return;
  const all = new Set([...(importedBothWays[linkId] ?? []), importBatchId]);
  changeState(db, connectionId, () => ({
    importedBothWays: { ...importedBothWays, [linkId]: [...all] },
  }));
}

/** Of these transactions, those that came with one of the imports from before a change. */
export function otherwiseOf(db: Db, connection: Connection, linkIds: string[], ids: string[]) {
  const { importedOtherwise } = stateOf(connection);
  const batchIds = linkIds.flatMap((id) => importedOtherwise[id] ?? []);
  if (batchIds.length === 0 || ids.length === 0) return new Set<string>();
  const isIt = and(inIds(transactions.id, ids), inIds(transactions.importBatchId, batchIds));
  const found = db.select({ id: transactions.id }).from(transactions).where(isIt).all();
  return new Set(found.map(({ id }) => id));
}

/** A row as it would have come before the change. */
export const turned = <T extends Incoming>(row: T): T => {
  const amount = signed(row.amount, true);
  return { ...row, amount, key: contentKey({ ...row, amount, description: row.text }) };
};

/**
 * A row can stand for a transaction from before a change, whose amount has the other sign, although it
 * has a new id: one that was pending posts, or another host sends it. The import would add it beside
 * that one, so it gets to know the id.
 */
export function noteOtherwise(
  db: Db,
  connectionId: string,
  { idSource, routes, parsed, asAnother }: Handover,
  batchId: string,
) {
  const connection = findConnection(db, connectionId);
  const { importedOtherwise } = stateOf(connection);
  const linkIds = routes.map(({ key }) => key);
  if (linkIds.every((id) => !importedOtherwise[id]?.length)) return;
  const reviewed = review(db, findPreview(db, batchId).state);
  const taken = new Set(reviewed.flatMap(({ verdict }) => verdict?.existing?.id ?? []));
  const rows = reviewed.flatMap(({ row, proposal }): Incoming[] => {
    const { line, accountId, date, amount, externalId, pending, description: text, key } = row;
    if (proposal !== 'new' || !key || !externalId || date === null || amount === null) return [];
    if (asAnother.includes(externalId)) return [];
    return [turned({ line, accountId, date, amount, externalId, pending, text, key })];
  });
  const known = loadKnown(db, rows, idSource).stored.filter(({ id }) => !taken.has(id));
  const isOtherwise = otherwiseOf(
    ...([db, connection, linkIds] as const),
    known.map(({ id }) => id),
  );
  const stored = known.filter(({ id, deleted, pending, externalIds }) => {
    // A deleted one that was pending is a question for the owner; see posted.ts.
    const canBe = pending ? !deleted : externalIds.length === 0;
    return canBe && isOtherwise.has(id);
  });
  const accountOf = new Map(routes.map(({ key, accountId }) => [key, accountId]));
  const periods = new Map(
    parsed.periods.map(({ accountKey, from, to }) => [
      accountOf.get(accountKey) ?? '',
      { from, to },
    ]),
  );
  const verdicts = compareRows(rows, { stored, tombstones: [], periods, idsUnstable: false });
  for (const [index, { accountId, externalId }] of rows.entries()) {
    const transactionId = verdicts[index]?.existing?.id;
    if (!transactionId || !externalId) continue;
    db.insert(transactionExternalIds)
      .values({ accountId, source: idSource, externalId, transactionId })
      .onConflictDoNothing()
      .run();
  }
}

/** The imports of a connection that the owner has undone, newest first. */
const undoneOf = (db: Db, connectionId: string) => {
  const { id, committedAt, accountIds, status } = importBatches;
  return db
    .select({ id, committedAt, accountIds })
    .from(syncRuns)
    .innerJoin(importBatches, eq(id, syncRuns.importBatchId))
    .where(and(eq(syncRuns.connectionId, connectionId), eq(status, 'undone')))
    .orderBy(desc(committedAt), desc(id))
    .all();
};

/** Of these rows of an account at the bank, the ids of those that have a transaction. */
function idsHere(db: Db, { accountId }: Link, rows: SyncRow[]): Set<string> {
  const { externalId } = transactionExternalIds;
  const ids = rows.map((row) => row.externalId);
  const isHere = and(eq(transactionExternalIds.accountId, accountId ?? ''), inIds(externalId, ids));
  const known = db.select({ externalId }).from(transactionExternalIds).where(isHere).all();
  return new Set(known.map((row) => row.externalId));
}

/** Whether the bank has rows of an account that were imported and are not here any more. */
function lacksRows(db: Db, connection: Connection, link: Link): boolean {
  const prefix = fullId(connection.name, link.remoteId, '');
  const handedOver = stateOf(connection).handedOver[link.id] ?? [];
  const rows = handedOver.filter(({ externalId }) => externalId.startsWith(prefix));
  const here = idsHere(db, link, rows);
  return rows.some(({ externalId }) => !here.has(externalId));
}

/**
 * The undone imports whose rows of this account stay away for now, and come back once the owner changes
 * how its amounts are read. Not those from before such a change: the next sync brings all of these.
 */
export function readUndone(db: Db, connection: Connection, link: Link): UndoneImport[] {
  const { importedOtherwise, broughtBack } = stateOf(connection);
  const others = [...Object.values(importedOtherwise).flat(), ...(broughtBack[link.id] ?? [])];
  const undone = undoneOf(db, connection.id).filter(({ id }) => !others.includes(id));
  if (undone.length === 0 || !lacksRows(db, connection, link)) return [];
  // An import names all accounts of its sync, also those that it had no rows of.
  const lacking = mappedLinks(db, connection.id).filter(
    (one) => one.id !== link.id && lacksRows(db, connection, one),
  );
  return undone
    .filter(({ accountIds }) => accountIds?.includes(link.accountId ?? ''))
    .map(({ id, committedAt, accountIds }) => ({
      ...{ id, committedAt },
      hasOthers: lacking.some(({ accountId }) => accountIds?.includes(accountId)),
    }));
}

/**
 * Has the next sync ask for all days again, and take rows that are not here any more for new ones. The
 * import knows by their ids those that still are, and those that the owner deleted.
 */
function readAgain(db: Db, connectionId: string, links: Link[]) {
  const linkIds = links.map(({ id }) => id);
  const { handedOver, sentFrom, broughtBack } = stateOf(findConnection(db, connectionId));
  const undone = undoneOf(db, connectionId).map(({ id }) => id);
  const left = links.map((link) => {
    const rows = handedOver[link.id] ?? [];
    const here = idsHere(db, link, rows);
    return [link.id, rows.filter((row) => here.has(row.externalId))] as const;
  });
  changeState(db, connectionId, () => ({
    broughtBack: { ...broughtBack, ...Object.fromEntries(linkIds.map((id) => [id, undone])) },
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
  if (ids.length === 0) return [];
  const isLive = and(inIds(transactions.importBatchId, ids), isNull(transactions.deletedAt));
  const live = db
    .selectDistinct({ id: transactions.importBatchId })
    .from(transactions)
    .where(isLive)
    .all();
  return readImports(db, ids).filter(({ id }) => live.some((one) => one.id === id));
}
