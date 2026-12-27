import { and, eq, gte, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  attachments,
  importBatches,
  payees,
  transactionExternalIds,
  transactions,
} from '../../../db/schema/index.ts';
import type { VanishedRow, VanishedUpdate } from '../../../shared/sync.ts';
import { fail } from '../../lib/errors.ts';
import { entriesNaming } from '../../lib/goals.ts';
import { updateTransactions } from '../../lib/transactions.ts';
import type { BatchChanges } from '../imports/commit.ts';
import { contentKey, keyOf } from '../imports/dedupe.ts';
import { linksToLose } from '../recurring/settle.ts';
import { refundsNaming } from '../refunds/read.ts';
import { readLinked, rememberLinks } from '../transactions/links.ts';
import { findLink, fullId, idSourceOf, type Link } from './service.ts';
import { type Connection, changeState, findConnection, inOneStep, stateOf } from './store.ts';

/*
 * Pending transactions that a sync brought and that the bank then no longer has, such as a hold that
 * was cancelled. They would count for ever, because nothing posts for them.
 */

/** What a complete answer with rows says of the pending transactions here. */
export interface Seen {
  linkId: string;
  /** The first day that was asked for. */
  reach: string;
  /** The ids that the bank still has, of those that can be pending here. */
  present: string[];
}

type Transaction = typeof transactions.$inferSelect;
interface Pending {
  row: Transaction;
  /** Its ids at the present host and account at the bank. */
  ids: string[];
}

/**
 * The pending transactions that have an id of this account at the bank, or only ids of earlier hosts.
 * One of another account of the same host is left out: this account says nothing about it.
 * With `deleted`, those that the owner deleted instead of those that are here.
 */
export function pendingOf(
  db: Db,
  connection: Pick<Connection, 'provider' | 'name'>,
  link: Pick<Link, 'accountId' | 'remoteId'>,
  from: string,
  { deleted = false } = {},
): Pending[] {
  if (link.accountId === null) return [];
  const ids = transactionExternalIds;
  const now = idSourceOf(connection, connection.name);
  const start = idSourceOf(connection, '');
  const prefix = fullId(connection.name, link.remoteId, '');
  const found = db
    .select({ row: transactions, source: ids.source, externalId: ids.externalId })
    .from(ids)
    .innerJoin(transactions, eq(transactions.id, ids.transactionId))
    .where(
      and(
        eq(ids.accountId, link.accountId),
        sql`substr(${ids.source}, 1, length(${start})) = ${start}`,
        eq(transactions.status, 'pending'),
        isNull(transactions.parentId),
        (deleted ? isNotNull : isNull)(transactions.deletedAt),
        gte(transactions.date, from),
      ),
    )
    .orderBy(transactions.date, transactions.id)
    .all();
  return [...Map.groupBy(found, ({ row }) => row.id).values()].flatMap((all) => {
    const [first] = all;
    const own = all.filter(
      ({ source, externalId }) => source === now && externalId.startsWith(prefix),
    );
    const isOfBefore = all.every(({ source }) => source !== now);
    return first && (own.length > 0 || isOfBefore)
      ? [{ row: first.row, ids: own.map(({ externalId }) => externalId) }]
      : [];
  });
}

/** Whether they are just as a sync added them. What the owner worked on in any way is theirs. */
function untouchedOf(db: Db, rows: Transaction[]): Set<string> {
  const ids = rows.map(({ id }) => id);
  const batchIds = rows.flatMap(({ importBatchId }) => importBatchId ?? []);
  const isOfSync = and(inArray(importBatches.id, batchIds), eq(importBatches.source, 'sync'));
  const batches = db.select({ id: importBatches.id }).from(importBatches).where(isOfSync).all();
  const bySync = new Set(batches.map(({ id }) => id));
  const parts = db
    .select({ id: transactions.parentId })
    .from(transactions)
    .where(inArray(transactions.parentId, ids))
    .all();
  const files = db
    .select({ id: attachments.transactionId })
    .from(attachments)
    .where(inArray(attachments.transactionId, ids))
    .all();
  const used = new Set([
    ...[...parts, ...files].map(({ id }) => id),
    ...readLinked(db, ids),
    ...[...entriesNaming(db, ids).keys(), ...refundsNaming(db, ids).keys()],
    ...linksToLose(db, ids).keys(),
  ]);
  const isUntouched = (row: Transaction) =>
    bySync.has(row.importBatchId ?? '') &&
    !used.has(row.id) &&
    row.manualFields.length === 0 &&
    row.flag === null &&
    row.planSection === null &&
    // The day and the amount are still those of the bank.
    keyOf(row.fingerprint ?? '') === contentKey({ ...row, description: row.originalDescription });
  return new Set(rows.filter(isUntouched).map(({ id }) => id));
}

/** Leaves theirs to the imports that added them, whose undo tells by it what the owner has changed. */
function noteFingerprints(db: Db, ids: string[]) {
  const rows = db.select().from(transactions).where(inArray(transactions.id, ids)).all();
  for (const [batchId, own] of Map.groupBy(rows, ({ importBatchId }) => importBatchId)) {
    const isIt = eq(importBatches.id, batchId ?? '');
    const batch = db.select().from(importBatches).where(isIt).get();
    if (!batch) continue;
    const changes = batch.changes as BatchChanges;
    const now = own.flatMap(({ id, fingerprint }) => (fingerprint ? [{ id, fingerprint }] : []));
    const others = (changes.vanished ?? []).filter(({ id }) => !now.some((row) => row.id === id));
    const vanished = [...others, ...now];
    db.update(importBatches)
      .set({ changes: { ...changes, vanished } satisfies BatchChanges })
      .where(isIt)
      .run();
  }
}

/**
 * Deletes them, and has them forget what the bank knew them by. When the purchase posts after all, the
 * import takes it for a new one, and not for one that the owner had deleted.
 */
function remove(db: Db, connectionId: string, ids: string[]): string[] {
  if (ids.length === 0) return [];
  rememberLinks(db, ids);
  noteFingerprints(db, ids);
  const known = transactionExternalIds;
  const isTheirs = inArray(known.transactionId, ids);
  const forgotten = db.delete(known).where(isTheirs).returning({ id: known.externalId }).all();
  const isForgotten = new Set(forgotten.map(({ id }) => id));
  // Nor is it known to a sync, which would leave it out as long as it is pending as before.
  changeState(db, connectionId, ({ handedOver, posted }) => ({
    posted: Object.fromEntries(Object.entries(posted).filter(([id]) => !ids.includes(id))),
    handedOver: Object.fromEntries(
      Object.entries(handedOver).map(([linkId, rows]) => [
        linkId,
        rows.filter(({ externalId }) => !isForgotten.has(externalId)),
      ]),
    ),
  }));
  const deletedAt = new Date().toISOString();
  return updateTransactions(db, ids, { deletedAt, fingerprint: null }, 'import');
}

/**
 * Compares the pending transactions with what the bank sent on a day. One that was missing on an
 * earlier day already is removed, or waits for the owner when they have worked on it. One answer alone
 * proves nothing: banks often drop a pending row some hours before the posted one appears.
 */
export function noteVanished(db: Db, connectionId: string, seen: Seen[], day: string) {
  return inOneStep(db, (tx) => {
    const connection = findConnection(tx, connectionId);
    const { missing: before, posted } = stateOf(connection);
    const missing = { ...before };
    const gone: Transaction[] = [];
    let asked = 0;
    for (const { linkId, reach, present } of seen) {
      const link = findLink(tx, linkId);
      const there = new Set(present);
      const pending = pendingOf(tx, connection, link, reach);
      const untouched = untouchedOf(
        tx,
        pending.map(({ row }) => row),
      );
      for (const { row, ids } of pending) {
        const known = missing[row.id];
        // The owner is asked about a row that the bank has for it, under another id.
        const held = posted[row.id]?.row.externalId;
        if ((held && there.has(held)) || ids.some((id) => there.has(id))) delete missing[row.id];
        else if (!known) missing[row.id] = { linkId, since: day, is: 'missing' };
        else if (known.is === 'missing' && day > known.since) {
          // An earlier host may have had it of an account that nothing leads to any more.
          if (untouched.has(row.id) && ids.length > 0) gone.push(row);
          else {
            missing[row.id] = { ...known, is: 'asked' };
            asked += 1;
          }
        }
      }
    }
    const removedIds = remove(
      tx,
      connectionId,
      gone.map(({ id }) => id),
    );
    changeState(tx, connectionId, () => ({ missing: stillPendingOnly(tx, missing) }));
    return { removedIds, names: namesOf(tx, gone), asked };
  });
}

type Missing = ReturnType<typeof stateOf>['missing'];

function stillPendingOnly(db: Db, missing: Missing): Missing {
  const live = new Set(readPending(db, Object.keys(missing)).map(({ id }) => id));
  return Object.fromEntries(Object.entries(missing).filter(([id]) => live.has(id)));
}

const readPending = (db: Db, ids: string[]) =>
  db
    .select({
      ...{ id: transactions.id, date: transactions.date, amount: transactions.amount },
      name: sql<string>`coalesce(${payees.name}, ${transactions.originalDescription}, '')`,
    })
    .from(transactions)
    .leftJoin(payees, eq(payees.id, transactions.payeeId))
    .where(
      and(
        inArray(transactions.id, ids),
        eq(transactions.status, 'pending'),
        isNull(transactions.deletedAt),
      ),
    )
    .orderBy(transactions.date, transactions.id)
    .all();

export function namesOf(db: Db, rows: Transaction[]): string[] {
  const ids = rows.flatMap(({ payeeId }) => payeeId ?? []);
  const known = db.select().from(payees).where(inArray(payees.id, ids)).all();
  const nameOf = new Map(known.map(({ id, name }) => [id, name]));
  return rows.map((row) => nameOf.get(row.payeeId ?? '') ?? row.originalDescription ?? 'No name');
}

/** Those of an account at the bank that the owner has to decide about. */
export function readVanished(db: Db, connection: Connection, linkId: string): VanishedRow[] {
  const ids = Object.entries(stateOf(connection).missing)
    .filter(([, one]) => one.linkId === linkId && one.is === 'asked')
    .map(([id]) => id);
  return ids.length === 0 ? [] : readPending(db, ids);
}

/** Does what the owner decided about one. Returns the ids of what changed. */
export function settleVanished(
  db: Db,
  linkId: string,
  { transactionId, action }: VanishedUpdate,
): string[] {
  return inOneStep(db, (tx) => {
    const { connectionId } = findLink(tx, linkId);
    const isAsked = readVanished(tx, findConnection(tx, connectionId), linkId).some(
      ({ id }) => id === transactionId,
    );
    if (!isAsked) {
      fail(409, 'This transaction has changed since, so there is nothing to decide.', {
        code: 'not_vanished',
      });
    }
    const changedIds = action === 'remove' ? remove(tx, connectionId, [transactionId]) : [];
    changeState(tx, connectionId, ({ missing: { [transactionId]: one, ...missing } }) => ({
      missing:
        one && action === 'keep'
          ? { ...missing, [transactionId]: { ...one, is: 'kept' } }
          : missing,
    }));
    return changedIds;
  });
}
