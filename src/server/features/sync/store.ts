import { eq, getTableColumns, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { syncAccountLinks, syncConnections, syncRuns } from '../../../db/schema/index.ts';
import { addDays, today, toIsoDate } from '../../../shared/dates.ts';
import type { SyncBudget, SyncProviderId, SyncRow } from '../../../shared/sync.ts';
import { fail } from '../../lib/errors.ts';
import { type Access, guarded, ProviderError } from './provider.ts';
import { providerOf, sendRequest } from './setup.ts';

/** Banks change and add rows some days after the fact, so each sync looks this far back again. */
const OVERLAP_DAYS = 7;

/** The first day that the next sync needs for an account at the bank. */
export const nextSince = (
  connection: Pick<Connection, 'provider'>,
  { lastSyncedAt }: Pick<typeof syncAccountLinks.$inferSelect, 'lastSyncedAt'>,
): string =>
  lastSyncedAt === null
    ? addDays(today(), -providerOf(connection).firstSyncDays)
    : addDays(toIsoDate(new Date(lastSyncedAt)), -OVERLAP_DAYS);

const LONGEST_RUN_MS = 5 * 60_000;
/** Whether a run stopped without saying so, for example because the server was stopped. */
export const isCutShort = ({ status, startedAt }: typeof syncRuns.$inferSelect): boolean =>
  status === 'running' && Math.abs(Date.now() - Date.parse(startedAt)) >= LONGEST_RUN_MS;

/** What a sync brought for one account and nobody has imported yet. */
export interface WaitingAccount {
  linkId: string;
  /** The provider it came from, which can be another one since. */
  host: string;
  /** What the bank said then. Always that of the account it was meant for. */
  currency: string;
  /** The first day that was asked for. */
  since: string;
  /** The last day that was asked for. */
  until: string;
  balance: { date: string; amount: number } | null;
  /** Only what no earlier waiting result has. */
  rows: SyncRow[];
}

/** What `sync_connections.state` holds. */
type ConnectionState = {
  /** When each request of the last 24 hours was sent. */
  requests: string[];
  /** For each link, the reading (`readingOf`) for which the owner agreed with what came. */
  checked: Record<string, string>;
  /** The links that may lead to other accounts now, because the provider is another one. */
  moved: string[];
  /** The results that wait, oldest first. */
  waiting: { runId: string; accounts: WaitingAccount[] }[];
  /** For each link, the rows that went to the import and that the next sync can bring again. */
  handedOver: Record<string, SyncRow[]>;
};

// Rows of a connection are read without the secret, so that it cannot get anywhere by accident.
const { secret: _secret, ...columns } = getTableColumns(syncConnections);
export type Connection = Omit<typeof syncConnections.$inferSelect, 'secret'>;

const select = (db: Db) => db.select(columns).from(syncConnections);

export const readConnections = (db: Db): Connection[] =>
  select(db).orderBy(syncConnections.createdAt, syncConnections.id).all();

const peek = (db: Db, id: string): Connection | undefined =>
  select(db).where(eq(syncConnections.id, id)).get();

export const findConnection = (db: Db, id: string): Connection =>
  peek(db, id) ?? fail(404, 'No such connection');

/** The only place that reads the secret. Hand it to the provider and to nothing else. */
export function readSecret(db: Db, id: string): string {
  const found = db
    .select({ secret: syncConnections.secret })
    .from(syncConnections)
    .where(eq(syncConnections.id, id))
    .get();
  if (!found?.secret) throw new ProviderError('auth');
  return found.secret;
}

/** The only place that writes the secret: for a new connection, or over the one it had. */
export const saveSecret = (
  db: Db,
  { secret, host }: { secret: string; host: string },
  to: { provider: SyncProviderId } | { connectionId: string },
): Promise<string> =>
  guarded(() => {
    if ('provider' in to) {
      const values = { provider: to.provider, name: host, secret };
      return db.insert(syncConnections).values(values).returning(columns).get().id;
    }
    db.transaction((tx) => {
      // Ids mean something at one provider only. The same id elsewhere can be anyone's account.
      if (findConnection(tx, to.connectionId).name !== host) {
        const links = tx
          .update(syncAccountLinks)
          .set({ lastSyncedAt: null })
          .where(eq(syncAccountLinks.connectionId, to.connectionId))
          .returning()
          .all();
        changeState(tx, to.connectionId, () => ({
          checked: {},
          moved: links.map(({ id }) => id),
        }));
      }
      tx.update(syncConnections)
        .set({ secret, name: host, status: 'active', lastError: null })
        .where(eq(syncConnections.id, to.connectionId))
        .run();
      // A sync that still uses the old secret must not have a say any more.
      tx.update(syncRuns)
        .set({
          status: 'failed',
          finishedAt: new Date().toISOString(),
          errors: [{ code: 'interrupted', message: new ProviderError('interrupted').message }],
        })
        .where(
          sql`${syncRuns.connectionId} = ${to.connectionId} and ${syncRuns.status} = 'running'`,
        )
        .run();
    });
    clearLog(db);
    return to.connectionId;
  });

/** Deletes the connection with its secret, links, history and what waits. */
export function removeConnection(db: Db, id: string) {
  findConnection(db, id);
  db.delete(syncConnections).where(eq(syncConnections.id, id)).run();
  clearLog(db);
}

/**
 * SQLite overwrites what is deleted in the file itself (`openDatabase`), but the write-ahead log has
 * copies of its own. A reader can keep it busy; then closing the database clears it.
 */
const clearLog = (db: Db) => db.get(sql`pragma wal_checkpoint(truncate)`);

export function stateOf({ state }: Pick<Connection, 'state'>): ConnectionState {
  const empty = { requests: [], checked: {}, moved: [], waiting: [], handedOver: {} };
  return { ...empty, ...(state as Partial<ConnectionState> | null) };
}

/** Changes the state in one step, from what it is by now. */
export function changeState(
  db: Db,
  id: string,
  change: (state: ConnectionState) => Partial<ConnectionState>,
) {
  db.transaction(
    (tx) => {
      const old = stateOf(findConnection(tx, id));
      const state = { ...old, ...change(old) };
      tx.update(syncConnections).set({ state }).where(eq(syncConnections.id, id)).run();
    },
    // Nobody else may write between the reading and the writing, not another process either.
    { behavior: 'immediate' },
  );
}

const dayMs = 86_400_000;
/** Syncs by hand leave these for the daily one. */
const keptForDaily = 4;

/** Those of the last 24 hours. One in the future, because the clock was put back, is as of now. */
function recentRequests(connection: Connection): string[] {
  const now = Date.now();
  return stateOf(connection)
    .requests.map((time) => Math.min(Date.parse(time), now))
    .filter((time) => now - time < dayMs)
    .sort((a, b) => a - b)
    .map((time) => new Date(time).toISOString());
}

/** Requests in the future only grow old once they are stored as of now. */
export function settleRequests(db: Db, id: string) {
  const connection = findConnection(db, id);
  const now = new Date().toISOString();
  if (stateOf(connection).requests.every((time) => time <= now)) return;
  changeState(db, id, () => ({ requests: recentRequests(connection) }));
}

/**
 * What is left for syncs by hand. The 24 hours move along with the clock, as at the provider, so
 * nothing begins anew at midnight.
 */
export function budgetOf(connection: Connection): SyncBudget {
  const limit = providerOf(connection).requestsPerDay - keptForDaily;
  const requests = recentRequests(connection);
  const left = Math.max(0, limit - requests.length);
  const next = requests[requests.length - limit];
  const freeAt = next ? new Date(Date.parse(next) + dayMs).toISOString() : null;
  return { limit, left, freeAt: left > 0 ? null : freeAt };
}

/** Whether there is a request left. The daily sync may use all that the provider allows. */
export const hasBudget = (connection: Connection, trigger: 'manual' | 'daily') =>
  budgetOf(connection).left > 0 ||
  (trigger === 'daily' &&
    recentRequests(connection).length < providerOf(connection).requestsPerDay);

/** Lets a provider send requests for a connection. Each is stored before it is sent. */
export function accessFor(
  db: Db,
  connectionId: string,
  trigger: 'manual' | 'daily',
  runId?: string,
): Access {
  const count = () =>
    db.transaction(
      (tx) => {
        const connection = peek(tx, connectionId);
        // Deleted in the meantime.
        if (!connection) throw new ProviderError('interrupted');
        if (!hasBudget(connection, trigger)) throw new ProviderError('budget');
        const requests = [...recentRequests(connection), new Date().toISOString()];
        changeState(tx, connectionId, () => ({ requests }));
        if (!runId) return;
        tx.update(syncRuns)
          .set({ requests: sql`${syncRuns.requests} + 1` })
          .where(eq(syncRuns.id, runId))
          .run();
      },
      { behavior: 'immediate' },
    );
  return {
    count,
    http: async (request) => {
      count();
      return sendRequest(request);
    },
  };
}
