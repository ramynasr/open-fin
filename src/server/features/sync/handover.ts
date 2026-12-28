import { and, eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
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
import {
  hostOf,
  idSourceOf,
  isChecked,
  type MappedLink,
  mappedLinks,
  readingOf,
} from './service.ts';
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
   * ids, and so gives those to no other row. It leaves out those that posted for one in another currency.
   */
  known: { rows: number; live: number; leftOut: number };
  /** The ids of rows that come in as other transactions, because the owner said so; see posted.ts. */
  asAnother: string[];
  /** The transactions that the owner is asked about; see `PreviewState`. */
  asked: { transactionId: string; externalId: string; byContent?: boolean }[];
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

interface Imported {
  isLive: boolean;
  isPending: boolean;
  /** Whether its account has another currency than the one that the ids are of. */
  isElsewhere: boolean;
  /** The contents it is known by. */
  contents: string[];
}

/**
 * The transactions that have these ids, by id: also deleted ones and those that are gone for good. An
 * answer can have thousands of rows, so it takes a few queries for all of them.
 */
function findImported(
  db: Db,
  { accountId, source }: { accountId: string; source: string },
  ids: string[],
): Map<string, Imported> {
  const known = transactionExternalIds;
  const { id, status, deletedAt, fingerprint } = transactions;
  const { currency } = accounts;
  const own = db.select({ currency }).from(accounts).where(eq(accounts.id, accountId)).get();
  const found = db
    .select({ externalId: known.externalId, id, status, deletedAt, fingerprint, currency })
    .from(known)
    .innerJoin(transactions, eq(id, known.transactionId))
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(
      and(eq(known.accountId, accountId), eq(known.source, source), inIds(known.externalId, ids)),
    )
    .all();
  const isTheirs = inIds(
    known.transactionId,
    found.map((row) => row.id),
  );
  const later = Map.groupBy(
    db
      .select({ transactionId: known.transactionId, print: known.externalId })
      .from(known)
      .where(and(isTheirs, eq(known.source, contentSource)))
      .all(),
    ({ transactionId }) => transactionId,
  );
  const here = new Map(
    found.map(
      ({ externalId, id, status, deletedAt, fingerprint, currency }): [string, Imported] => {
        const prints = [fingerprint ?? '', ...(later.get(id) ?? []).map(({ print }) => print)];
        const contents = prints.map(keyOf);
        return [
          externalId,
          {
            ...{ isLive: deletedAt === null, isPending: status === 'pending', contents },
            isElsewhere: currency !== own?.currency,
          },
        ];
      },
    ),
  );
  const others = ids.filter((id) => !here.has(id));
  return new Map([...here, ...findGone(db, { accountId, source }, others)]);
}

/** Several can have had one id, and the import tells which one a row is. */
function findGone(
  db: Db,
  { accountId, source }: { accountId: string; source: string },
  ids: string[],
): Map<string, Imported> {
  const gone = importTombstones;
  const isIt = [
    eq(gone.accountId, accountId),
    eq(gone.source, source),
    inIds(gone.externalId, ids),
  ];
  const rows = db
    .select({ externalId: gone.externalId, rowId: removedRow })
    .from(gone)
    .where(and(...isIt))
    .all();
  if (rows.length === 0) return new Map();
  const isTheirs = inIds(
    removedRow,
    rows.map(({ rowId }) => rowId),
  );
  const prints = Map.groupBy(
    db.select({ rowId: removedRow, print: gone.fingerprint }).from(gone).where(isTheirs).all(),
    ({ rowId }) => rowId,
  );
  return new Map(
    [...Map.groupBy(rows, ({ externalId }) => externalId ?? '')].map(([externalId, same]) => {
      const contents = same
        .flatMap(({ rowId }) => prints.get(rowId) ?? [])
        .flatMap(({ print }) => (print ? [keyOf(print)] : []));
      return [externalId, { isLive: false, isPending: false, isElsewhere: false, contents }];
    }),
  );
}

/**
 * Of the rows that the bank still has, those that the import has to see beside the new ones: what is
 * pending, and what a new row looks the same as. Without them, the second of two equal purchases of one
 * day would be taken for the first when it comes in a later sync. One that is no longer here, such as
 * after the import was undone, would come again.
 */
function knownBeside(db: Db, account: WaitingAccount, accountId: string, source: string) {
  const { rows, stillThere = [] } = account;
  if (stillThere.length === 0) return [];
  const contents = new Set(rows.map((row) => contentKey({ ...row, accountId })));
  const ids = stillThere.map(({ externalId }) => externalId);
  const imported = findImported(db, { accountId, source }, ids);
  return stillThere.flatMap((row) => {
    const found = imported.get(row.externalId);
    if (!found) return [];
    const { isLive } = found;
    const isPending = row.pending && isLive;
    // The import would change one that the owner made pending again, but none in another currency.
    const isPosted = !row.pending && found.isPending && isLive;
    const isAlike =
      (!isPosted || found.isElsewhere) && found.contents.some((content) => contents.has(content));
    return isPending || isAlike ? [{ row, isLive, isLeftOut: isPosted }] : [];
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
  const { waiting, sentFrom, importedOtherwise, posted } = stateOf(connection);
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
      knownBeside(db, account, account.link.accountId, idSource).map(({ row, ...one }) => ({
        ...{ rows: toRows(account, [row]), ...one },
      })),
    );
    return {
      runId,
      // One run asks one host only.
      idSource,
      known: {
        rows: known.length,
        live: known.filter(({ isLive, isLeftOut }) => isLive && !isLeftOut).length,
        leftOut: known.filter(({ isLeftOut }) => isLeftOut).length,
      },
      asAnother: ready.flatMap(({ asAnother = [] }) => asAnother),
      asked: Object.entries(posted).flatMap(([transactionId, { linkId, row, before }]) => {
        if (!before) return [];
        const { externalId } = row;
        const { date, amount } = asHere(connection, linkId, row);
        const sent = ready.filter(({ link }) => link.id === linkId).flatMap(({ rows }) => rows);
        // Another host has other ids. It can still have the row as it was, unless it has this one too.
        const byContent =
          hostOf(externalId) !== host &&
          !sent.some((one) => one.date === date && one.amount === amount);
        return [{ transactionId, externalId, ...(byContent && { byContent }) }];
      }),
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
