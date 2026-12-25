import { eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { syncRuns } from '../../../db/schema/index.ts';
import type { SyncProviderId } from '../../../shared/sync.ts';
import { fail } from '../../lib/errors.ts';
import { isChecked, type MappedLink, mappedLinks, readingOf, signed } from './service.ts';
import {
  type Connection,
  changeState,
  findConnection,
  inOneStep,
  nextSince,
  stateOf,
} from './store.ts';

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
  /** Whose ids the rows have, as in `transaction_external_ids`. */
  idSource: SyncProviderId;
  routes: { key: string; currency: string | null; rows: number; accountId: string }[];
  /** For each key, what the owner agreed with. `finishHandover` refuses when it has changed since. */
  readings: Record<string, string>;
  parsed: {
    rows: HandoverRow[];
    balances: { accountKey: string; currency: string | null; date: string; balance: number }[];
    periods: { accountKey: string; currency: string | null; from: string; to: string }[];
    linesLeftOut: number;
    hasInvestments: boolean;
    balanceDisagrees: boolean;
  };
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
  for (const { runId, accounts } of stateOf(connection).waiting) {
    const ready = accounts.flatMap((account) => {
      const link = links.get(account.linkId);
      const isSettled = account.host === connection.name || link?.lastSyncedAt;
      return link && isSettled && account.currency === link.currency
        ? [{ ...account, link, of: { accountKey: link.id, currency: link.currency } }]
        : [];
    });
    if (ready.length === 0) continue;
    const rows = ready.flatMap(({ rows, of }) =>
      rows.map(({ date, amount, description, payee, externalId, pending }) => ({
        ...of,
        ...{ date, amount, description, name: payee ?? (description || null), externalId, pending },
        ...{ checkNumber: null, category: null, tags: [], notes: null },
      })),
    );
    return {
      runId,
      idSource: connection.provider as SyncProviderId,
      routes: ready.map(({ link, rows }) => {
        return {
          ...{ key: link.id, currency: link.currency },
          ...{ rows: rows.length, accountId: link.accountId },
        };
      }),
      readings: Object.fromEntries(ready.map(({ link }) => [link.id, readingOf(connection, link)])),
      parsed: {
        rows: rows.map((row, index) => ({ line: index + 1, ...row })),
        balances: ready.flatMap(({ balance, link, of }) =>
          balance ? [{ ...of, date: balance.date, balance: signed(balance.amount, link) }] : [],
        ),
        periods: ready.map(({ since, until, of }) => ({ ...of, from: since, to: until })),
        ...{ linesLeftOut: 0, hasInvestments: false, balanceDisagrees: false },
      },
    };
  }
  return null;
}

/**
 * Notes which import has the rows by now. They no longer wait, and do not come again. Refuses when
 * the accounts were changed after `nextHandover`: the rows would be in the wrong place, and the right
 * one would never get them. Then undo the import and begin with `nextHandover` again.
 */
export function finishHandover(
  db: Db,
  connectionId: string,
  { runId, routes, readings }: Handover,
  importBatchId: string,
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
    tx.update(syncRuns).set({ importBatchId }).where(eq(syncRuns.id, runId)).run();
  });
}
