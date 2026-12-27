import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { accounts, transactionExternalIds, transactions } from '../../../db/schema/index.ts';
import { addDays } from '../../../shared/dates.ts';
import type { PostedRow, PostedUpdate, SyncRow } from '../../../shared/sync.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import { updateTransactions } from '../../lib/transactions.ts';
import {
  compareRows,
  contentKey,
  type Incoming,
  isElsewhere,
  matchDays,
  occurrenceOf,
  type Stored,
} from '../imports/dedupe.ts';
import { contentSource, hasContent, loadKnown } from '../imports/known.ts';
import { type ReviewedRow, review } from '../imports/pipeline.ts';
import { findPreview } from '../imports/service.ts';
import { readLinked } from '../transactions/links.ts';
import { restoreTransactions } from '../transactions/write.ts';
import { type Handover, refuseOutdated } from './handover.ts';
import { findLink, hostOf, idSourceOf } from './service.ts';
import { asHere, noteTurned, otherwiseOf, turned } from './signs.ts';
import {
  type Connection,
  changeState,
  findConnection,
  HOLD_DAYS,
  inOneStep,
  noteLeftOut,
  readConnections,
  stateOf,
  type WaitingAccount,
} from './store.ts';

/*
 * A pending transaction that the owner deleted can post under another id. Nothing says for sure that it
 * is the same purchase, so it is neither added nor left out without a word: the owner decides. Under its
 * own id it stays deleted.
 *
 * What the bank posts or corrects for a transaction that the owner has moved to an account in another
 * currency is a question as well. An amount in one currency says nothing in the other, so that one is
 * left alone, and the owner says whether the row is another transaction.
 */

/** Whether the account of a transaction has another currency than the one that a link leads to. */
export function hasOtherCurrency(
  db: Db,
  { accountId }: { accountId: string },
  linkId: string,
): boolean {
  const currencyOf = (id: string | null) =>
    db
      .select()
      .from(accounts)
      .where(eq(accounts.id, id ?? ''))
      .get()?.currency;
  return currencyOf(accountId) !== currencyOf(findLink(db, linkId).accountId);
}

/** The same for one that is here, and not deleted or gone. */
function isInOtherCurrency(db: Db, transactionId: string, linkId: string): boolean {
  const row = findTransaction(db, transactionId);
  return row?.deletedAt === null && hasOtherCurrency(db, row, linkId);
}

/**
 * Of the rows that are new or changed, those that would post or correct a transaction in an account of
 * another currency. By the id of the row, that of the transaction.
 */
export function findInOtherCurrency(
  db: Db,
  connection: Connection,
  { parsed, known, routes, idSource }: Handover,
  reviewed: ReviewedRow[],
): Map<string, string> {
  const { handedOver, posted } = stateOf(connection);
  const linkOf = new Map(routes.map(({ key, accountId }) => [accountId, key]));
  const found = new Map<string, string>();
  for (const { row, verdict, proposal } of reviewed.slice(0, parsed.rows.length - known.rows)) {
    const { externalId, accountId, amount, date, description: text, pending } = row;
    if (!externalId || !accountId || date === null) continue;
    const linkId = linkOf.get(accountId) ?? '';
    const sent = handedOver[linkId]?.findLast((one) => one.externalId === externalId);
    const isChanged = sent && asHere(connection, linkId, sent).amount !== amount;
    const isBack = (id: string) => isTakenBack(connection, linkId, posted[id], row);
    if (!verdict?.inOtherCurrency) {
      // It can look the same as another purchase by now, while the bank's id says which one it is.
      const isPosted = sent?.pending && !pending;
      if (proposal === 'new' || !(isChanged || isPosted)) continue;
      const id = findByBankId(db, { accountId, source: idSource, externalId });
      if (!id || !isInOtherCurrency(db, id, linkId)) continue;
      if (isPosted || !isBack(id)) found.set(externalId, id);
      continue;
    }
    const { existing } = verdict;
    if (!existing || existing.deleted) continue;
    const isCorrected = sent
      ? isChanged
      : // Nothing says any more what the bank had sent, but this looks like something else.
        existing.amount !== amount && isElsewhere({ date, text }, existing);
    if (proposal === 'match' || (isCorrected && !isBack(existing.id))) {
      found.set(externalId, existing.id);
    }
  }
  return found;
}

function findByBankId(
  db: Db,
  { accountId, source, externalId }: Record<'accountId' | 'source' | 'externalId', string>,
): string | undefined {
  const known = transactionExternalIds;
  const isIt = [eq(known.accountId, accountId), eq(known.source, source)];
  return db
    .select()
    .from(known)
    .where(and(...isIt, eq(known.externalId, externalId)))
    .get()?.transactionId;
}

/** Whether the bank has a row again with the amount that it had before the owner was asked about it. */
function isTakenBack(
  connection: Connection,
  linkId: string,
  held: Posted[string] | undefined,
  { externalId, amount, pending }: ReviewedRow['row'],
): boolean {
  const last = held?.before?.at(-1);
  if (!held || !externalId || last?.pending !== pending) return false;
  // Another host has another id for it.
  const { externalId: id } = held.row;
  if (id !== externalId && hostOf(id) === hostOf(externalId)) return false;
  return asHere(connection, linkId, last).amount === amount;
}

/**
 * Of the rows that a preview would add or leave out as deleted, those that the import would take for a
 * pending transaction if that were not deleted. By the id of the row, that of the transaction.
 */
function findPosted(
  db: Db,
  connection: Connection,
  { runId, idSource, routes, asAnother }: Handover,
  reviewed: ReviewedRow[],
): Map<string, string> {
  const { waiting, handedOver, posted } = stateOf(connection);
  const isOwn = (item: { externalIds: string[] }, row: Incoming) =>
    item.externalIds.includes(`${row.accountId}|${row.externalId}`);
  const all = reviewed.flatMap(({ row, proposal, verdict }): Incoming[] => {
    const { line, accountId, date, amount, externalId, pending, description: text, key } = row;
    if (!key || !accountId || date === null || amount === null) return [];
    if (asAnother.includes(externalId ?? '')) return [];
    const incoming = { line, accountId, date, amount, externalId, pending, text, key };
    const existing = verdict?.existing;
    const isBuried = proposal === 'deleted' && existing?.pending && !isOwn(existing, incoming);
    return proposal === 'new' || (isBuried && !pending) ? [incoming] : [];
  });
  const open = all.filter(({ pending }) => !pending);
  const found = new Map<string, string>();
  // The bank corrected one that the owner was asked about already.
  for (const [transactionId, { row }] of Object.entries(posted)) {
    if (open.some(({ externalId }) => externalId === row.externalId)) {
      found.set(row.externalId, transactionId);
    }
  }
  // Or another host sends it. One of another day or amount is not it for sure, and takes no question away.
  for (const [transactionId, { linkId, row: sent, before }] of Object.entries(posted)) {
    if (hostOf(sent.externalId) === connection.name) continue;
    const row = asHere(connection, linkId, sent);
    // For one in another currency, a pending row is a question as well.
    const same = (before ? all : open).find(
      ({ externalId, date, amount }) =>
        externalId && !found.has(externalId) && date === row.date && amount === row.amount,
    );
    if (same?.externalId) found.set(same.externalId, transactionId);
  }
  const rows = open.filter(({ externalId }) => !found.has(externalId ?? ''));
  // Also what is around the earliest day that a hold can be from.
  const early = rows.map((row) => ({ ...row, date: addDays(row.date, matchDays - HOLD_DAYS) }));
  const candidates = loadKnown(db, [...rows, ...early], idSource).stored.filter(
    ({ id, deleted, pending }) => deleted && pending && !posted[id],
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
  findLate(rows, stored, found);
  // From before the owner changed how the amounts are read, they have the other sign.
  const linkIds = routes.map(({ key }) => key);
  const isOtherwise = otherwiseOf(
    ...([db, connection, linkIds] as const),
    stored.map(({ id }) => id),
  );
  const asked = new Set(found.values());
  const otherRows = rows.filter(({ externalId }) => !found.has(externalId ?? '')).map(turned);
  const others = stored.filter(({ id }) => isOtherwise.has(id) && !asked.has(id));
  find(otherRows, others);
  findLate(otherRows, others, found);
  return found;
}

/**
 * The import looks no further than a week around a row, but a hold can post later than that. For one that
 * was deleted nothing else would stand in the way of the row. Adds what it finds to `found`.
 */
function findLate(rows: Incoming[], stored: Stored[], found: Map<string, string>) {
  const taken = new Set(found.values());
  const latest = stored.toSorted((a, b) => b.date.localeCompare(a.date));
  for (const wantsAmount of [true, false]) {
    for (const row of rows) {
      const { externalId, date, amount } = row;
      if (!externalId || found.has(externalId)) continue;
      const hold = latest.find(
        (item) =>
          !taken.has(item.id) &&
          (item.amount === amount) === wantsAmount &&
          item.date < date &&
          item.date >= addDays(date, -HOLD_DAYS) &&
          // As if it were of the same day, so that all but the day counts as in the import.
          compareRows([row], {
            ...{ stored: [{ ...item, date }], tombstones: [], periods: new Map() },
            idsUnstable: false,
          })[0]?.existing,
      );
      if (!hold) continue;
      taken.add(hold.id);
      found.set(externalId, hold.id);
    }
  }
}

/** The bank has a row as it was before the owner was asked about it, so there is nothing to ask. */
function takeBack(db: Db, connection: Connection, reviewed: ReviewedRow[], isHeld: Set<string>) {
  for (const [transactionId, held] of Object.entries(stateOf(connection).posted)) {
    const isIt = ({ row, verdict }: ReviewedRow) =>
      row.externalId === held.row.externalId || verdict?.existing?.id === transactionId;
    const row = reviewed.find(
      (one) =>
        isIt(one) &&
        !isHeld.has(one.row.externalId ?? '') &&
        isTakenBack(connection, held.linkId, held, one.row),
    )?.row;
    if (!row?.accountId || !row.externalId) continue;
    dropQuestion(db, transactionId, held);
    // Only the question said so until now, and the bank can correct it once more.
    const { accountId, externalId } = row;
    const source = idSourceOf(connection, hostOf(externalId));
    db.insert(transactionExternalIds)
      .values({ accountId, source, externalId, transactionId })
      .onConflictDoNothing()
      .run();
  }
}

/** Of rows for one transaction, that with its own id. The others are other purchases, and go on waiting. */
function findOthers(db: Db, moved: Map<string, string>): string[] {
  const known = transactionExternalIds;
  return [...Map.groupBy(moved.keys(), (id) => moved.get(id) ?? '')].flatMap(([id, rows]) => {
    if (rows.length === 1) return [];
    const isIts = and(eq(known.transactionId, id), inIds(known.externalId, rows));
    const own = db.select().from(known).where(isIts).get()?.externalId ?? rows[0];
    return rows.filter((row) => row !== own);
  });
}

/**
 * Takes both kinds of rows out of what waits, and has the owner asked about them. Returns how many there are.
 * With any, the preview is out of date.
 */
export function holdPosted(
  db: Db,
  connectionId: string,
  handover: Handover,
  batchId: string,
): { deleted: number; otherCurrency: number } {
  return inOneStep(db, (tx) => {
    const connection = findConnection(tx, connectionId);
    const reviewed = review(tx, findPreview(tx, batchId).state);
    const moved = findInOtherCurrency(tx, connection, handover, reviewed);
    const found = new Map([...findPosted(tx, connection, handover, reviewed), ...moved]);
    const { posted: asked } = stateOf(connection);
    // Another host can send the row that the owner is asked about, and it is the same question then.
    for (const [id, transactionId] of found) {
      if (asked[transactionId]?.before) moved.set(id, transactionId);
    }
    for (const id of findOthers(tx, moved)) for (const rows of [found, moved]) rows.delete(id);
    takeBack(tx, connection, reviewed, new Set(found.keys()));
    if (found.size === 0) return { deleted: 0, otherCurrency: 0 };
    refuseOutdated(tx, connectionId, handover);
    // The transaction is known by the id of another row, so the one that was asked about is none of it.
    const displaced = [...moved].flatMap(([externalId, transactionId]) => {
      const held = asked[transactionId];
      if (!held?.before || held.row.externalId === externalId) return [];
      return hostOf(held.row.externalId) === hostOf(externalId) ? [held] : [];
    });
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
          const sent = Map.groupBy(handedOver[linkId] ?? [], ({ externalId }) =>
            found.has(externalId),
          );
          for (const row of held) {
            const id = found.get(row.externalId) ?? '';
            const last = asked[id];
            const before =
              (last && !displaced.includes(last) ? last.before : undefined) ??
              sent.get(true)?.filter(({ externalId }) => externalId === row.externalId) ??
              [];
            posted[id] = {
              ...{ linkId, runId: result.runId, row },
              ...(moved.has(row.externalId) && { before }),
            };
          }
          // So that the next sync does not bring them again.
          const others = sent.get(false) ?? [];
          handedOver[linkId] = [...others, ...held];
          return { ...account, rows: account.rows.filter((row) => !held.includes(row)) };
        });
        return { ...result, accounts };
      });
      return { waiting, handedOver, posted };
    });
    for (const held of displaced) {
      forgetId(tx, held);
      waitAgain(tx, held);
    }
    return { deleted: found.size - moved.size, otherCurrency: moved.size };
  });
}

const findTransaction = (db: Db, id: string) =>
  db.select().from(transactions).where(eq(transactions.id, id)).get();

/** The deleted transactions that the owner is asked about, at any bank. */
export const readAsked = (db: Db): Set<string> =>
  new Set(
    readConnections(db).flatMap((connection) =>
      Object.entries(stateOf(connection).posted).flatMap(([id, { before }]) => (before ? [] : id)),
    ),
  );

/** Those of an account at the bank that the owner has to decide about. */
export function readPosted(db: Db, connection: Connection, linkId: string) {
  const posted: PostedRow[] = [];
  const otherCurrency: PostedRow[] = [];
  // While the account at the bank leads nowhere, there is nothing to add its rows to.
  if (findLink(db, linkId).accountId === null) return { posted, otherCurrency };
  for (const [id, one] of Object.entries(stateOf(connection).posted)) {
    if (one.linkId !== linkId) continue;
    const { date, amount, payee, description } = asHere(connection, linkId, one.row);
    const row = { id, date, amount, name: payee ?? description };
    if (!one.before) {
      if (findTransaction(db, id)?.deletedAt !== null) posted.push(row);
    } else if (isInOtherCurrency(db, id, linkId)) otherCurrency.push(row);
  }
  return { posted, otherCurrency };
}

/** The id is that of the row, which comes in for itself now, and of no transaction that is here. */
function forgetId(db: Db, { linkId, row }: Posted[string]) {
  const { connectionId, accountId } = findLink(db, linkId);
  const source = idSourceOf(findConnection(db, connectionId), hostOf(row.externalId));
  const known = transactionExternalIds;
  const isIt = [eq(known.accountId, accountId ?? ''), eq(known.source, source)];
  db.delete(known)
    .where(and(...isIt, eq(known.externalId, row.externalId)))
    .run();
}

/** Has a row wait for the import once more. */
function waitAgain(
  db: Db,
  { linkId, runId, row }: Posted[string],
  more: Pick<WaitingAccount, 'asAnother'> = {},
) {
  const { connectionId, currency } = findLink(db, linkId);
  const period = { since: row.date, until: row.date, balance: null };
  const host = hostOf(row.externalId);
  const account = { linkId, host, currency: currency ?? '', ...period, rows: [row], ...more };
  const marked = (one: WaitingAccount) => ({
    ...one,
    asAnother: [...(one.asAnother ?? []), ...(more.asAnother ?? [])],
  });
  changeState(db, connectionId, ({ waiting }) => {
    // The bank can have sent it in another form since, and that one counts.
    const isNewer = (one: WaitingAccount) =>
      one.linkId === linkId && one.rows.some(({ externalId }) => externalId === row.externalId);
    if (waiting.some(({ accounts }) => accounts.some(isNewer))) {
      return {
        waiting: waiting.map(({ runId, accounts }) => ({
          runId,
          accounts: accounts.map((one) => (isNewer(one) ? marked(one) : one)),
        })),
      };
    }
    // Some of that run can still wait, and there is one result for each.
    const result = waiting.find((one) => one.runId === runId);
    if (!result) return { waiting: [...waiting, { runId, accounts: [account] }] };
    const own = result.accounts.find((one) => one.linkId === linkId);
    const both = own && marked({ ...own, rows: [...own.rows, row] });
    const accounts = [...result.accounts.filter((one) => one !== own), both ?? account];
    return { waiting: waiting.map((one) => (one === result ? { runId, accounts } : one)) };
  });
}

/** Does what the owner decided about one. Returns the ids of what changed. */
export function settlePosted(
  db: Db,
  linkId: string,
  { transactionId, action }: PostedUpdate,
): string[] {
  return inOneStep(db, (tx) => {
    const { connectionId, accountId } = findLink(tx, linkId);
    const connection = findConnection(tx, connectionId);
    const { [transactionId]: held, ...posted } = stateOf(connection).posted;
    const isMoved = isInOtherCurrency(tx, transactionId, linkId);
    if (held?.linkId !== linkId || !accountId || (held.before && !isMoved)) {
      return fail(409, 'This transaction has changed since, so there is nothing to decide.', {
        code: 'not_posted',
      });
    }
    changeState(tx, connectionId, () => ({ posted }));
    const { runId } = held;
    const row = asHere(connection, linkId, held.row);
    const host = hostOf(row.externalId);
    const was = findTransaction(tx, transactionId);
    /** From now on it is known as the bank has it, also at another host. */
    const noteKnown = () => {
      const own = { accountId, transactionId };
      const print = nextPrint(tx, contentKey({ ...row, accountId }));
      tx.insert(transactionExternalIds)
        .values([
          { ...own, source: idSourceOf(connection, host), externalId: row.externalId },
          { ...own, source: contentSource, externalId: print },
        ])
        .onConflictDoNothing()
        .run();
    };
    if (held.before) {
      if (action === 'leave') noteKnown();
      else {
        forgetId(tx, held);
        waitAgain(tx, held, { asAnother: [row.externalId] });
      }
      return [];
    }
    if (!was) {
      // Its import was undone since, so there is nothing to bring back: the row is a new one.
      if (action === 'leave') return [];
      waitAgain(tx, held);
      return [];
    }
    const isAdded = action === 'add';
    if (Math.sign(was.amount) === -Math.sign(row.amount)) noteTurned(tx, connectionId, linkId, was);
    const back = isAdded ? restoreTransactions(tx, [transactionId]).changedIds : [];
    const isElsewhere = hasOtherCurrency(tx, was, linkId);
    if (isAdded && isElsewhere) {
      // It is back as it was, and what the bank posted is the other question now.
      const next = { ...posted, [transactionId]: { ...held, before: [] } };
      changeState(tx, connectionId, () => ({ posted: next }));
      return back;
    }
    noteKnown();
    if (isElsewhere) return [];
    const isLinked = readLinked(tx, [transactionId]).has(transactionId);
    const isWhole = !isLinked && !hasParts(tx, transactionId);
    if (isAdded && !isWhole && was.amount !== row.amount) noteLeftOut(tx, runId, 1);
    // Further away than the import looks, a correction of the bank would count as another purchase.
    const isFar = row.date > addDays(was.date, matchDays);
    const changes = {
      ...{ status: 'cleared' as const, clearedAt: row.date },
      ...(!isLinked && (row.date < was.date || isFar) && { date: row.date }),
      ...(isWhole && { amount: row.amount }),
    };
    const changedIds = updateTransactions(tx, [transactionId], changes, 'import');
    return isAdded ? [...new Set([...back, ...changedIds])] : [];
  });
}

/**
 * The transaction is no longer in an account of another currency: the owner moved it back, or it is gone.
 * Then there is nothing to ask, and the import takes the row as any other, from what the bank had before.
 */
function readHeldAgain(db: Db, transactionId: string, held: Posted[string]) {
  inOneStep(db, (tx) => {
    dropQuestion(tx, transactionId, held);
    waitAgain(tx, held);
  });
}

/** Nothing came of the row, so the next one is compared with what the bank had before it. */
function dropQuestion(db: Db, transactionId: string, { linkId, row, before = [] }: Posted[string]) {
  changeState(db, findLink(db, linkId).connectionId, ({ posted, handedOver }) => {
    const others = (handedOver[linkId] ?? []).filter(
      ({ externalId }) => externalId !== row.externalId,
    );
    const { [transactionId]: _, ...rest } = posted;
    return { posted: rest, handedOver: { ...handedOver, [linkId]: [...others, ...before] } };
  });
}

/**
 * The owner can also have brought one back in another way, or moved one back. That answers the question.
 */
export function settleRestored(db: Db, connectionId: string): string[] {
  return Object.entries(stateOf(findConnection(db, connectionId)).posted).flatMap(
    ([transactionId, held]) => {
      const { linkId, before } = held;
      if (before) {
        if (!isInOtherCurrency(db, transactionId, linkId)) readHeldAgain(db, transactionId, held);
        return [];
      }
      return findTransaction(db, transactionId)?.deletedAt === null
        ? settlePosted(db, linkId, { transactionId, action: 'add' })
        : [];
    },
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

/** What the owner is asked about, by the id of the transaction. */
export type Posted = Record<
  string,
  {
    linkId: string;
    runId: string;
    row: SyncRow;
    /** Only for one in another currency: the row as it was when the transaction last followed it. */
    before?: SyncRow[];
  }
>;
