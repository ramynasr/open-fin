import { eq, getTableColumns, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { syncConnections, syncRuns } from '../../../db/schema/index.ts';
import type { SyncBudget, SyncProviderId, SyncRow } from '../../../shared/sync.ts';
import { fail } from '../../lib/errors.ts';
import { type Access, guarded, ProviderError } from './provider.ts';
import { providerOf, sendRequest } from './setup.ts';

/** Banks change and add rows some days after the fact, so each sync looks this far back again. */
export const OVERLAP_DAYS = 7;

const LONGEST_RUN_MS = 5 * 60_000;
/** Whether a run stopped without saying so, for example because the server was stopped. */
export const isCutShort = ({ status, startedAt }: typeof syncRuns.$inferSelect): boolean =>
  status === 'running' && Math.abs(Date.now() - Date.parse(startedAt)) >= LONGEST_RUN_MS;

/** What a sync brought for one account and nobody has imported yet. */
export interface WaitingAccount {
  linkId: string;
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
  /** For each link, the account for which the owner agreed with what came. */
  checked: Record<string, string>;
  /** The results that wait, oldest first. */
  waiting: { runId: string; accounts: WaitingAccount[] }[];
  /** For each link, the rows that went to the import and that the next sync will bring again. */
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
    forgetDeleted(db);
    if ('provider' in to) {
      const values = { provider: to.provider, name: host, secret };
      return db.insert(syncConnections).values(values).returning(columns).get().id;
    }
    db.transaction((tx) => {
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
  forgetDeleted(db);
  db.delete(syncConnections).where(eq(syncConnections.id, id)).run();
  clearLog(db);
}

/** Makes SQLite overwrite what is deleted. Otherwise the secret stays readable in the file. */
const forgetDeleted = (db: Db) => db.get(sql`pragma secure_delete = on`);
/** The write-ahead log has copies of its own. A reader can keep it busy; the next time clears it. */
const clearLog = (db: Db) => db.get(sql`pragma wal_checkpoint(truncate)`);

export function stateOf({ state }: Pick<Connection, 'state'>): ConnectionState {
  const empty = { requests: [], checked: {}, waiting: [], handedOver: {} };
  return { ...empty, ...(state as Partial<ConnectionState> | null) };
}

/** Changes the state in one step, from what it is by now. */
export function changeState(
  db: Db,
  id: string,
  change: (state: ConnectionState) => Partial<ConnectionState>,
) {
  db.transaction((tx) => {
    const old = stateOf(findConnection(tx, id));
    const state = { ...old, ...change(old) };
    tx.update(syncConnections).set({ state }).where(eq(syncConnections.id, id)).run();
  });
}

const dayMs = 86_400_000;
/** Syncs by hand leave these for the daily one. */
const keptForDaily = 4;

const recentRequests = (connection: Connection) =>
  stateOf(connection)
    // Also those in the future, for when the clock was put back, but not for longer than a day.
    .requests.filter((time) => Math.abs(Date.now() - Date.parse(time)) < dayMs)
    .sort();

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
  const count = () => {
    const connection = peek(db, connectionId);
    // Deleted in the meantime.
    if (!connection) throw new ProviderError('interrupted');
    if (!hasBudget(connection, trigger)) throw new ProviderError('budget');
    const requests = [...recentRequests(connection), new Date().toISOString()];
    changeState(db, connectionId, () => ({ requests }));
    if (!runId) return;
    db.update(syncRuns)
      .set({ requests: sql`${syncRuns.requests} + 1` })
      .where(eq(syncRuns.id, runId))
      .run();
  };
  return {
    count,
    http: async (request) => {
      count();
      return sendRequest(request);
    },
  };
}
