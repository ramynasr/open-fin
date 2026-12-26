import { and, eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  importTombstones,
  syncRuns,
  transactionExternalIds,
  transactions,
} from '../../../db/schema/index.ts';
import { addDays } from '../../../shared/dates.ts';
import type { SyncRow } from '../../../shared/sync.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import { contentKey, keyOf } from '../imports/dedupe.ts';
import { contentSource, removedRow } from '../imports/known.ts';
import { idSourceOf, isChecked, type MappedLink, mappedLinks, readingOf } from './service.ts';
import { asHere, invertsAmounts, signed } from './signs.ts';
import {
  type Connection,
  changeState,
  findConnection,
  inOneStep,
  nextSince,
  stateOf,
  type WaitingAccount,
} from './store.ts';
import type { Seen } from './vanished.ts';

/** One row for the import. Its `accountKey` is the id of the link, which `routes` leads on. */
interface HandoverRow {
  line: number;
  accountKey: string;
  currency: string | null;
  date: string;
  amount: number;
  description: string;
  name: string | null;
  externalId: string;
  checkNumber: null;
  pending: boolean;
  category: null;
  tags: string[];
  notes: null;
}

/**
 * What the import takes from a sync: the arguments of its `createFromSource`. The provider's sign is
 * proof for an account that the owner has mapped and checked, so it raises no question.
 */
export interface Handover {
  runId: string;
  /** Whose ids the rows have, as in `transaction_external_ids`; see `idSourceOf`. */
  idSource: string;
  routes: { key: string; currency: string | null; rows: number; accountId: string }[];
  /** The accounts whose earlier rows can have the other sign; see signs.ts. */
  eitherSign: string[];
  /** For each key, what the owner agreed with. `finishHandover` refuses when it has changed since. */
  readings: Record<string, string>;
  /**
   * How many rows at the end of `parsed.rows` are only there because the bank still has them, and how
   * many of those have a transaction that is not deleted. The import finds their transactions by their
   * ids, and so gives those to no other row.
   */
  known: { rows: number; live: number };
  /** What the answer says of pending transactions that are here already. */
  seen: Seen[];
  parsed: {
    rows: HandoverRow[];
    balances: { accountKey: string; currency: string | null; date: string; balance: number }[];
    periods: { accountKey: string; currency: string | null; from: string; to: string }[];
    linesLeftOut: number;
    hasInvestments: boolean;
    balanceDisagrees: boolean;
  };
}

/**
 * The transaction that has this id, also a deleted one and one that is gone for good, with all the
 * contents it is known by.
 */
function findImported(db: Db, id: { accountId: string; source: string; externalId: string }) {
  const { accountId, source, externalId, transactionId } = transactionExternalIds;
  const isIt = [eq(accountId, id.accountId), eq(source, id.source), eq(externalId, id.externalId)];
  const found = db
    .select({ row: transactions })
    .from(transactionExternalIds)
    .innerJoin(transactions, eq(transactions.id, transactionId))
    .where(and(...isIt))
    .get()?.row;
  if (!found) return findGone(db, id);
  const later = db
    .select({ print: externalId })
    .from(transactionExternalIds)
    .where(and(eq(transactionId, found.id), eq(source, contentSource)))
    .all();
  const prints = [found.fingerprint ?? '', ...later.map(({ print }) => print)];
  return {
    ...{ isLive: found.deletedAt === null, isPending: found.status === 'pending' },
    contents: prints.map(keyOf),
  };
}

/** Several can have had the id, and the import tells which one a row is. */
function findGone(db: Db, id: { accountId: string; source: string; externalId: string }) {
  const { accountId, source, externalId, fingerprint } = importTombstones;
  const isIt = [eq(accountId, id.accountId), eq(source, id.source), eq(externalId, id.externalId)];
  const rows = db
    .select({ id: removedRow })
    .from(importTombstones)
    .where(and(...isIt))
    .all();
  if (rows.length === 0) return;
  const isTheirs = inIds(
    removedRow,
    rows.map((row) => row.id),
  );
  const prints = db.select({ fingerprint }).from(importTombstones).where(isTheirs).all();
  return {
    ...{ isLive: false, isPending: false },
    contents: prints.flatMap(({ fingerprint }) => (fingerprint ? [keyOf(fingerprint)] : [])),
  };
}

/**
 * Of the rows that the bank still has, those that the import has to see beside the new ones: what is
 * pending, and what a new row looks the same as. Without them, the second of two equal purchases of one
 * day would be taken for the first when it comes in a later sync. One that is no longer here, such as
 * after the import was undone, would come again.
 */
function knownBeside(db: Db, account: WaitingAccount, accountId: string, source: string) {
  const contents = new Set(account.rows.map((row) => contentKey({ ...row, accountId })));
  return (account.stillThere ?? []).flatMap((row) => {
    const found = findImported(db, { accountId, source, externalId: row.externalId });
    if (!found) return [];
    const { isLive } = found;
    const isPending = row.pending && isLive;
    // The import would change one that the owner made pending again.
    const isAlike =
      (row.pending || !found.isPending || !isLive) &&
      found.contents.some((content) => contents.has(content));
    return isPending || isAlike ? [{ row, isLive }] : [];
  });
}

/** The links whose rows may go to the import: read as the owner agreed, and in the same currency. */
const readyLinks = (db: Db, connection: Connection): Map<string, MappedLink> =>
  new Map(
    mappedLinks(db, connection.id)
      .filter((link) => link.account.currency === link.currency && isChecked(connection, link))
      .map((link) => [link.id, link]),
  );

/**
 * The oldest result that may be imported, or null. It leaves out accounts whose first rows the owner
 * has not agreed with yet: those go on waiting and do not hold up the others. So does what an earlier
 * provider sent, until the present one has sent all of its days: part of it is replaced then.
 */
export function nextHandover(db: Db, connectionId: string): Handover | null {
  const connection = findConnection(db, connectionId);
  const links = readyLinks(db, connection);
  const { waiting, sentFrom, importedOtherwise } = stateOf(connection);
  for (const { runId, accounts } of waiting) {
    const host = accounts[0]?.host ?? connection.name;
    const ready = accounts.flatMap((account) => {
      const link = links.get(account.linkId);
      // One that was pending can have posted since, which an answer without rows does not show.
      const canTell = sentFrom[account.linkId] || !account.rows.some(({ pending }) => pending);
      const isSettled = account.host === connection.name || (link?.lastSyncedAt && canTell);
      if (!link || !isSettled || account.currency !== link.currency) return [];
      const read = (rows: SyncRow[] = []) => rows.map((row) => asHere(connection, link.id, row));
      const { rows, stillThere } = account;
      const of = { accountKey: link.id, currency: link.currency };
      return [{ ...account, rows: read(rows), stillThere: read(stillThere), link, of }];
    });
    if (ready.length === 0) continue;
    const idSource = idSourceOf(connection, host);
    const toRows = ({ of }: (typeof ready)[number], rows: SyncRow[]) =>
      rows.map(({ date, amount, description, payee, externalId, pending }) => ({
        ...of,
        ...{ date, amount, description, name: payee ?? (description || null), externalId, pending },
        ...{ checkNumber: null, category: null, tags: [], notes: null },
      }));
    const rows = ready.flatMap((account) => toRows(account, account.rows));
    const known = ready.flatMap((account) =>
      knownBeside(db, account, account.link.accountId, idSource).map(({ row, isLive }) => ({
        ...{ rows: toRows(account, [row]), isLive },
      })),
    );
    return {
      runId,
      // One run asks one host only.
      idSource,
      known: { rows: known.length, live: known.filter(({ isLive }) => isLive).length },
      seen: ready.flatMap(({ link, seen, host }) =>
        seen && host === connection.name ? [{ linkId: link.id, ...seen }] : [],
      ),
      routes: ready.map(({ link, rows }) => {
        return {
          ...{ key: link.id, currency: link.currency },
          ...{ rows: rows.length, accountId: link.accountId },
        };
      }),
      eitherSign: ready.flatMap(({ link }) => (importedOtherwise[link.id] ? link.accountId : [])),
      readings: Object.fromEntries(ready.map(({ link }) => [link.id, readingOf(connection, link)])),
      parsed: {
        rows: [...rows, ...known.flatMap((one) => one.rows)].map((row, index) => ({
          line: index + 1,
          ...row,
        })),
        balances: ready.flatMap(({ link, of, ...account }) => {
          const isInverted = invertsAmounts(connection, link.id, account.host);
          const known = dayBefore(account, link, isInverted);
          return known ? [{ ...of, ...known }] : [];
        }),
        periods: ready.map(({ since, until, of }) => ({ ...of, from: since, to: until })),
        ...{ linesLeftOut: 0, hasInvestments: false, balanceDisagrees: false },
      },
    };
  }
  return null;
}

/**
 * What the account held at the end of the day before the bank gave its balance. The balance itself is
 * from the middle of a day: what posts later that day would be missing from it. Null when it is not
 * certain that all rows of that day came.
 */
function dayBefore(
  { balance, postedThatDay }: WaitingAccount,
  { invertBalance }: MappedLink,
  invertAmounts: boolean | undefined,
) {
  if (!balance || postedThatDay === undefined) return null;
  return {
    date: addDays(balance.date, -1),
    balance: signed(balance.amount, invertBalance) - signed(postedThatDay, invertAmounts),
  };
}

export function refuseOutdated(
  db: Db,
  connectionId: string,
  { runId, routes, readings }: Pick<Handover, 'runId' | 'routes' | 'readings'>,
) {
  const connection = findConnection(db, connectionId);
  const links = readyLinks(db, connection);
  const result = stateOf(connection).waiting.find((one) => one.runId === runId);
  const isCurrent = routes.every(({ key, rows }) => {
    const link = links.get(key);
    const account = result?.accounts.find(({ linkId }) => linkId === key);
    return link && readings[key] === readingOf(connection, link) && account?.rows.length === rows;
  });
  if (isCurrent) return;
  fail(409, 'The accounts of this bank have changed since. Look at what waits again.', {
    code: 'handover_outdated',
  });
}

/**
 * Notes which import has the rows by now, or null when there were none to import. They no longer wait, and do not come again. Refuses when
 * the accounts were changed after `nextHandover`: the rows would be in the wrong place, and the right
 * one would never get them. Then undo the import and begin with `nextHandover` again.
 */
export function finishHandover(
  db: Db,
  connectionId: string,
  { runId, routes, readings }: Handover,
  importBatchId: string | null,
) {
  const taken = new Set(routes.map(({ key }) => key));
  inOneStep(db, (tx) => {
    refuseOutdated(tx, connectionId, { runId, routes, readings });
    const connection = findConnection(tx, connectionId);
    const links = readyLinks(tx, connection);
    changeState(tx, connectionId, ({ waiting, handedOver }) => {
      const rowsOf = { ...handedOver };
      const rest = waiting.flatMap((result) => {
        if (result.runId !== runId) return [result];
        for (const { linkId, rows } of result.accounts) {
          const link = links.get(linkId);
          if (!link || !taken.has(linkId)) continue;
          const since = nextSince(connection, link);
          const again = new Set(rows.map(({ externalId }) => externalId));
          const earlier = (rowsOf[linkId] ?? []).filter(({ externalId }) => !again.has(externalId));
          rowsOf[linkId] = [...earlier, ...rows].filter(({ date }) => date >= since);
        }
        const accounts = result.accounts.filter(({ linkId }) => !taken.has(linkId));
        return accounts.length > 0 ? [{ runId, accounts }] : [];
      });
      return { waiting: rest, handedOver: rowsOf };
    });
    if (importBatchId) {
      tx.update(syncRuns).set({ importBatchId }).where(eq(syncRuns.id, runId)).run();
    }
  });
}
