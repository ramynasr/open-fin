import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { syncRuns, transactionExternalIds, transactions } from '../../../db/schema/index.ts';
import { addDays } from '../../../shared/dates.ts';
import type { SyncRow } from '../../../shared/sync.ts';
import { fail } from '../../lib/errors.ts';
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
  /** For each key, what the owner agreed with. `finishHandover` refuses when it has changed since. */
  readings: Record<string, string>;
  /**
   * How many rows at the end of `parsed.rows` are only there because the bank still has them as pending.
   * The import finds their transactions by their ids, and so gives those to no other row.
   */
  stillPending: number;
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

/** Whether a transaction that is not deleted has this id. */
const isImported = (db: Db, id: { accountId: string; source: string; externalId: string }) => {
  const { accountId, source, externalId, transactionId } = transactionExternalIds;
  return (
    db
      .select({ transactionId })
      .from(transactionExternalIds)
      .innerJoin(transactions, eq(transactions.id, transactionId))
      .where(
        and(
          eq(accountId, id.accountId),
          eq(source, id.source),
          eq(externalId, id.externalId),
          isNull(transactions.deletedAt),
        ),
      )
      .get() !== undefined
  );
};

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
  const { waiting, sentFrom } = stateOf(connection);
  for (const { runId, accounts } of waiting) {
    const host = accounts[0]?.host ?? connection.name;
    const ready = accounts.flatMap((account) => {
      const link = links.get(account.linkId);
      // One that was pending can have posted since, which an answer without rows does not show.
      const canTell = sentFrom[account.linkId] || !account.rows.some(({ pending }) => pending);
      const isSettled = account.host === connection.name || (link?.lastSyncedAt && canTell);
      return link && isSettled && account.currency === link.currency
        ? [{ ...account, link, of: { accountKey: link.id, currency: link.currency } }]
        : [];
    });
    if (ready.length === 0) continue;
    const idSource = idSourceOf(connection, host);
    const toRows = ({ of, linkId }: (typeof ready)[number], rows: SyncRow[]) =>
      rows
        .map((row) => asHere(connection, linkId, row))
        .map(({ date, amount, description, payee, externalId, pending }) => ({
          ...of,
          ...{
            date,
            amount,
            description,
            name: payee ?? (description || null),
            externalId,
            pending,
          },
          ...{ checkNumber: null, category: null, tags: [], notes: null },
        }));
    const rows = ready.flatMap((account) => toRows(account, account.rows));
    // One that is no longer here, such as after the import was undone, would come again.
    const stillPending = ready.flatMap((account) => {
      const isHere = ({ externalId }: SyncRow) =>
        isImported(db, { accountId: account.link.accountId, source: idSource, externalId });
      return toRows(account, (account.stillPending ?? []).filter(isHere));
    });
    return {
      runId,
      // One run asks one host only.
      idSource,
      stillPending: stillPending.length,
      seen: ready.flatMap(({ link, seen, host }) =>
        seen && host === connection.name ? [{ linkId: link.id, ...seen }] : [],
      ),
      routes: ready.map(({ link, rows }) => {
        return {
          ...{ key: link.id, currency: link.currency },
          ...{ rows: rows.length, accountId: link.accountId },
        };
      }),
      readings: Object.fromEntries(ready.map(({ link }) => [link.id, readingOf(connection, link)])),
      parsed: {
        rows: [...rows, ...stillPending].map((row, index) => ({ line: index + 1, ...row })),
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
    const connection = findConnection(tx, connectionId);
    const links = readyLinks(tx, connection);
    const result = stateOf(connection).waiting.find((one) => one.runId === runId);
    const isCurrent = routes.every(({ key, rows }) => {
      const link = links.get(key);
      const account = result?.accounts.find(({ linkId }) => linkId === key);
      return link && readings[key] === readingOf(connection, link) && account?.rows.length === rows;
    });
    if (!isCurrent) {
      fail(409, 'The accounts of this bank have changed since. Look at what waits again.', {
        code: 'handover_outdated',
      });
    }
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
