import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { transactionExternalIds, transactions } from '../../../db/schema/index.ts';
import type { PostedRow, PostedUpdate, SyncRow } from '../../../shared/sync.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import { updateTransactions } from '../../lib/transactions.ts';
import {
  compareRows,
  contentKey,
  type Incoming,
  occurrenceOf,
  type Stored,
} from '../imports/dedupe.ts';
import { contentSource, hasContent, loadKnown } from '../imports/known.ts';
import { review } from '../imports/pipeline.ts';
import { findPreview } from '../imports/service.ts';
import { readLinked } from '../transactions/links.ts';
import { restoreTransactions } from '../transactions/write.ts';
import { type Handover, refuseOutdated } from './handover.ts';
import { findLink, hostOf, idSourceOf } from './service.ts';
import { asHere, noteTurned, otherwiseOf, turned } from './signs.ts';
import { type Connection, changeState, findConnection, inOneStep, stateOf } from './store.ts';

/*
 * A pending transaction that the owner deleted can post under another id. Nothing says for sure that it
 * is the same purchase, so it is neither added nor left out without a word: the owner decides. Under its
 * own id it stays deleted.
 */

/**
 * Of the rows that a preview would add or leave out as deleted, those that the import would take for a
 * pending transaction if that were not deleted. By the id of the row, that of the transaction.
 */
function findPosted(
  db: Db,
  connection: Connection,
  { runId, idSource, routes }: Handover,
  batchId: string,
): Map<string, string> {
  const { waiting, handedOver, posted } = stateOf(connection);
  const isOwn = (item: { externalIds: string[] }, row: Incoming) =>
    item.externalIds.includes(`${row.accountId}|${row.externalId}`);
  const { state } = findPreview(db, batchId);
  const open = review(db, state).flatMap(({ row, proposal, verdict }): Incoming[] => {
    const { line, accountId, date, amount, externalId, pending, description: text, key } = row;
    if (!key || !accountId || date === null || amount === null || pending) return [];
    const incoming = { line, accountId, date, amount, externalId, pending, text, key };
    const existing = verdict?.existing;
    const isBuried = proposal === 'deleted' && existing?.pending && !isOwn(existing, incoming);
    return proposal === 'new' || isBuried ? [incoming] : [];
  });
  const found = new Map<string, string>();
  // The bank corrected one that the owner was asked about already.
  for (const [transactionId, { row }] of Object.entries(posted)) {
    if (open.some(({ externalId }) => externalId === row.externalId)) {
      found.set(row.externalId, transactionId);
    }
  }
  const rows = open.filter(({ externalId }) => !found.has(externalId ?? ''));
  const candidates = loadKnown(db, rows, idSource).stored.filter(
    ({ id, deleted, pending }) =>
      // One that another host sent stands for the same purchase.
      deleted && pending && hostOf(posted[id]?.row.externalId ?? '') !== connection.name,
  );
  if (candidates.length === 0) return found;

  const accounts = waiting.find((one) => one.runId === runId)?.accounts ?? [];
  // Those that the bank still has, or had as posted under their own id, are other purchases.
  const there = new Set(
    [
      ...accounts.flatMap(({ rows, stillThere = [] }) => [...rows, ...stillThere]),
      ...routes.flatMap(({ key }) => (handedOver[key] ?? []).filter(({ pending }) => !pending)),
    ].map(({ externalId }) => externalId),
  );
  const known = transactionExternalIds;
  const ofBank = idSourceOf(connection, '');
  const ids = db
    .select()
    .from(known)
    .where(
      and(
        inIds(
          known.transactionId,
          candidates.map(({ id }) => id),
        ),
        sql`substr(${known.source}, 1, length(${ofBank})) = ${ofBank}`,
      ),
    )
    .all();
  const idsOf = Map.groupBy(ids, ({ transactionId }) => transactionId);
  const stored = candidates.flatMap((item) => {
    const own = idsOf.get(item.id) ?? [];
    const isGone = own.length > 0 && !own.some(({ externalId }) => there.has(externalId));
    return isGone ? [{ ...item, deleted: false }] : [];
  });
  const find = (rows: Incoming[], stored: Stored[]) => {
    const verdicts = compareRows(rows, {
      ...{ stored, tombstones: [], periods: new Map(), idsUnstable: false },
    });
    for (const [index, { externalId }] of rows.entries()) {
      const existing = verdicts[index]?.existing;
      if (existing && externalId) found.set(externalId, existing.id);
    }
  };
  find(rows, stored);
  // From before the owner changed how the amounts are read, they have the other sign.
  const linkIds = routes.map(({ key }) => key);
  const isOtherwise = otherwiseOf(
    ...([db, connection, linkIds] as const),
    stored.map(({ id }) => id),
  );
  const asked = new Set(found.values());
  find(
    rows.filter(({ externalId }) => !found.has(externalId ?? '')).map(turned),
    stored.filter(({ id }) => isOtherwise.has(id) && !asked.has(id)),
  );
  return found;
}

/**
 * Takes such rows out of what waits, and has the owner asked about them. Returns how many there are.
 * With any, the preview is out of date.
 */
export function holdPosted(
  db: Db,
  connectionId: string,
  handover: Handover,
  batchId: string,
): number {
  return inOneStep(db, (tx) => {
    const found = findPosted(tx, findConnection(tx, connectionId), handover, batchId);
    if (found.size === 0) return 0;
    refuseOutdated(tx, connectionId, handover);
    changeState(tx, connectionId, (state) => {
      const { handedOver, posted } = {
        handedOver: { ...state.handedOver },
        posted: { ...state.posted },
      };
      const waiting = state.waiting.map((result) => {
        if (result.runId !== handover.runId) return result;
        const accounts = result.accounts.map((account) => {
          const { linkId } = account;
          const held = account.rows.filter(({ externalId }) => found.has(externalId));
          for (const row of held) {
            posted[found.get(row.externalId) ?? ''] = { linkId, runId: result.runId, row };
          }
          // So that the next sync does not bring them again.
          const others = (handedOver[linkId] ?? []).filter(
            ({ externalId }) => !found.has(externalId),
          );
          handedOver[linkId] = [...others, ...held];
          return { ...account, rows: account.rows.filter((row) => !held.includes(row)) };
        });
        return { ...result, accounts };
      });
      return { waiting, handedOver, posted };
    });
    return found.size;
  });
}

const findTransaction = (db: Db, id: string) =>
  db.select().from(transactions).where(eq(transactions.id, id)).get();

/** Those of an account at the bank that the owner has to decide about. */
export const readPosted = (db: Db, connection: Connection, linkId: string): PostedRow[] =>
  Object.entries(stateOf(connection).posted).flatMap(([id, one]) => {
    const transaction = findTransaction(db, id);
    if (one.linkId !== linkId || (transaction && transaction.deletedAt === null)) return [];
    const { date, amount, payee, description } = asHere(connection, linkId, one.row);
    return [{ id, date, amount, name: payee ?? description }];
  });

/** Does what the owner decided about one. Returns the ids of what changed. */
export function settlePosted(
  db: Db,
  linkId: string,
  { transactionId, action }: PostedUpdate,
): string[] {
  return inOneStep(db, (tx) => {
    const { connectionId, accountId, currency } = findLink(tx, linkId);
    const connection = findConnection(tx, connectionId);
    const { [transactionId]: held, ...posted } = stateOf(connection).posted;
    if (held?.linkId !== linkId || !accountId) {
      return fail(409, 'This transaction has changed since, so there is nothing to decide.', {
        code: 'not_posted',
      });
    }
    changeState(tx, connectionId, () => ({ posted }));
    const { runId } = held;
    const row = asHere(connection, linkId, held.row);
    const host = hostOf(row.externalId);
    const was = findTransaction(tx, transactionId);
    if (!was) {
      // Its import was undone since, so there is nothing to bring back: the row is a new one.
      if (action === 'leave') return [];
      const period = { since: row.date, until: row.date, balance: null };
      const account = { linkId, host, currency: currency ?? '', ...period, rows: [held.row] };
      changeState(tx, connectionId, ({ waiting }) => ({
        waiting: [...waiting, { runId, accounts: [account] }],
      }));
      return [];
    }
    const isAdded = action === 'add';
    if (Math.sign(was.amount) === -Math.sign(row.amount)) noteTurned(tx, connectionId, linkId, was);
    const back = isAdded ? restoreTransactions(tx, [transactionId]).changedIds : [];
    // From now on it is known as the bank has it, also at another host.
    const own = { accountId, transactionId };
    const source = idSourceOf(connection, host);
    const print = nextPrint(tx, contentKey({ ...row, accountId }));
    tx.insert(transactionExternalIds)
      .values([
        { ...own, source, externalId: row.externalId },
        { ...own, source: contentSource, externalId: print },
      ])
      .onConflictDoNothing()
      .run();
    const isLinked = readLinked(tx, [transactionId]).has(transactionId);
    const changes = {
      ...{ status: 'cleared' as const, clearedAt: row.date },
      ...(!isLinked && row.date < was.date && { date: row.date }),
      ...(!isLinked && !hasParts(tx, transactionId) && { amount: row.amount }),
    };
    const changedIds = updateTransactions(tx, [transactionId], changes, 'import');
    return isAdded ? [...new Set([...back, ...changedIds])] : [];
  });
}

/** The owner can also have brought one back in another way. That answers the question. */
export function settleRestored(db: Db, connectionId: string): string[] {
  return Object.entries(stateOf(findConnection(db, connectionId)).posted).flatMap(
    ([transactionId, { linkId }]) =>
      findTransaction(db, transactionId)?.deletedAt === null
        ? settlePosted(db, linkId, { transactionId, action: 'add' })
        : [],
  );
}

export const hasParts = (db: Db, id: string): boolean =>
  db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.parentId, id), sql`${transactions.deletedAt} is null`))
    .get() !== undefined;

/** The stored form of a content key: one that nothing else has yet. */
export function nextPrint(db: Db, key: string): string {
  const known = transactionExternalIds;
  const same = [
    ...db
      .select({ print: transactions.fingerprint })
      .from(transactions)
      .where(hasContent(transactions.fingerprint, [key]))
      .all(),
    ...db
      .select({ print: known.externalId })
      .from(known)
      .where(and(eq(known.source, contentSource), hasContent(known.externalId, [key])))
      .all(),
  ];
  return `${key}:${Math.max(-1, ...same.map(({ print }) => occurrenceOf(print ?? ''))) + 1}`;
}

/** What the owner is asked about, by the id of the deleted transaction. */
export type Posted = Record<string, { linkId: string; runId: string; row: SyncRow }>;
