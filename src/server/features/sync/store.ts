import { eq, getTableColumns, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { settings, syncAccountLinks, syncConnections, syncRuns } from '../../../db/schema/index.ts';
import { addDays, today, toIsoDate } from '../../../shared/dates.ts';
import type { SyncBudget, SyncProblem, SyncProviderId, SyncRow } from '../../../shared/sync.ts';
import { fail } from '../../lib/errors.ts';
import type { Posted } from './posted.ts';
import { type Access, guarded, ProviderError } from './provider.ts';
import { providerOf, sendRequest } from './setup.ts';

/** Banks change and add rows some days after the fact, so each sync looks this far back again. */
const OVERLAP_DAYS = 7;

/** A bank may keep no more than a month, and some are short. Its silence about older rows proves nothing. */
export const KEPT_DAYS = 27;

/**
 * The first day that the next sync needs for an account at the bank. That is all of them until a
 * complete answer had rows: a provider that has only just linked the account can answer with none.
 * Later on, answers without rows do not count either: the days they were for are asked for again.
 */
export const nextSince = (
  connection: Pick<Connection, 'provider' | 'state'>,
  { id, lastSyncedAt }: Pick<typeof syncAccountLinks.$inferSelect, 'id' | 'lastSyncedAt'>,
): string => {
  const all = addDays(today(), -providerOf(connection).firstSyncDays);
  if (lastSyncedAt === null) return all;
  const { sentFrom, rowsAt } = stateOf(connection);
  const before = (time: string) => addDays(toIsoDate(new Date(time)), -OVERLAP_DAYS);
  const seen = sentFrom[id] === undefined ? all : before(rowsAt[id] ?? lastSyncedAt);
  // An account can be without rows for years, and a longer time takes more requests.
  const again = [seen, all].sort()[1] as string;
  return [again, before(lastSyncedAt)].sort()[0] as string;
};

const LONGEST_RUN_MS = 5 * 60_000;
/** Whether a run stopped without saying so, for example because the server was stopped. */
export const isCutShort = ({ status, startedAt }: typeof syncRuns.$inferSelect): boolean =>
  status === 'running' && Math.abs(Date.now() - Date.parse(startedAt)) >= LONGEST_RUN_MS;

/** The longest that a hold is taken to last: card networks allow hotels and car rentals about a month. */
export const HOLD_DAYS = 31;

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
  /**
   * What the rows posted on the day of the balance add up to, those that are known already included.
   * Missing when some of them may not have come.
   */
  postedThatDay?: number;
  /**
   * Rows that are as they were. Another purchase must not be taken for one of them. Those that posted
   * are only here beside rows that are new.
   */
  stillThere?: SyncRow[];
  /** The ids of rows that the owner adds beside the transaction they were taken for; see posted.ts. */
  asAnother?: string[];
  /** Only for a complete answer with rows. See `Seen` in vanished.ts. */
  seen?: { reach: string; present: string[] };
}

/** What one sync brought, as long as some of it waits. */
export interface WaitingResult {
  runId: string;
  accounts: WaitingAccount[];
}

/** What `sync_connections.state` holds. */
type ConnectionState = {
  /** When each request of the last 24 hours was sent. */
  requests: string[];
  /** For each link, the reading (`readingOf`) for which the owner agreed with what came. */
  checked: Record<string, string>;
  /** The links that may lead to other accounts now, because the provider is another one. */
  moved: string[];
  /**
   * For each link, the first day of the rows in the complete answers since it was linked to this
   * provider and to its account here. From then on nothing is missing.
   */
  sentFrom: Record<string, string>;
  /** For each link, when the last complete answer with rows was asked for. */
  rowsAt: Record<string, string>;
  /**
   * For each link, the ids of rows of an earlier provider with that of the row that took their place
   * for its day and amount. Each may do so only once, or the next sync drops one that looks the same.
   */
  replacedBy: Record<string, Record<string, string>>;
  /** The results that wait, oldest first. */
  waiting: WaitingResult[];
  /** For each link, the rows that went to the import and that the next sync can bring again. */
  handedOver: Record<string, SyncRow[]>;
  /** What became of the rows of the latest runs. */
  imported: Record<string, { added: number; matched: number; removed?: number }>;
  /**
   * By their id, the pending transactions that the bank no longer has: since which day, and whether the
   * owner is asked about it or said to keep it.
   */
  missing: Record<string, { linkId: string; since: string; is: 'missing' | 'asked' | 'kept' }>;
  /**
   * For each link and host, whether the owner said that money out is above zero there. See signs.ts.
   * Without an answer nothing is imported.
   */
  invertAmounts: Record<string, Record<string, boolean>>;
  /** For each link whose answer the owner changed, the imports from before that. */
  importedOtherwise: Record<string, string[]>;
  /** For each link, those in which a row has the sign from after a change by now, because it posted then. */
  importedBothWays: Record<string, string[]>;
  /** For each link, the undone imports whose rows a sync was already told to bring again. */
  broughtBack: Record<string, string[]>;
  /**
   * What posted for pending transactions that the owner had deleted, and what the bank sent for ones that
   * are in an account of another currency by now, until they decide.
   */
  posted: Posted;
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

const peekSecret = (db: Db, id: string) =>
  db
    .select({ secret: syncConnections.secret })
    .from(syncConnections)
    .where(eq(syncConnections.id, id))
    .get()?.secret;

/** The only place that gives the secret away. Hand it to the provider and to nothing else. */
export function readSecret(db: Db, id: string): string {
  const secret = peekSecret(db, id);
  if (!secret) throw new ProviderError('auth');
  return secret;
}

/** Whether a connection still has this secret, and was not linked again or deleted since. */
export const isCurrentSecret = (db: Db, id: string, secret: string) =>
  peekSecret(db, id) === secret;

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
    inOneStep(db, (tx) => {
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
          sentFrom: {},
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
      noteLeftovers(tx);
    });
    clearLeftovers(db);
    return to.connectionId;
  });

/** Deletes the connection with its secret, links, history and what waits. */
export function removeConnection(db: Db, id: string) {
  inOneStep(db, (tx) => {
    findConnection(tx, id);
    tx.delete(syncConnections).where(eq(syncConnections.id, id)).run();
    noteLeftovers(tx);
  });
  clearLeftovers(db);
}

const leftoversKey = 'sync.leftovers';
/** Saved along with the change itself, so that a kill right after it does not leave the job undone. */
const noteLeftovers = (db: Db) =>
  db.insert(settings).values({ key: leftoversKey, value: true }).onConflictDoNothing().run();

/**
 * Takes the last copies of an old secret out of the files. SQLite overwrites a row that is deleted or
 * replaced (`secure_delete`), but not the copy that stays in a page when a row that grew was moved to
 * another one, so the file is written anew. The write-ahead log has copies of its own. It is called
 * again when the server starts and once a day, for when this was cut short or another program was
 * reading the file.
 */
export function clearLeftovers(db: Db) {
  const isDue = db.select().from(settings).where(eq(settings.key, leftoversKey)).get();
  if (!isDue) return;
  try {
    db.run(sql`vacuum`);
    const { busy } = db.get<{ busy: number }>(sql`pragma wal_checkpoint(truncate)`);
    if (busy) throw new Error('The write-ahead log is in use');
    db.delete(settings).where(eq(settings.key, leftoversKey)).run();
  } catch {
    // The change itself is saved, so it must not look as if it had failed.
    console.warn(
      'The access of an earlier bank connection may still be in the database file. Open Fin tries again when it starts, and once a day.',
    );
  }
}

/**
 * Runs a change that reads before it writes. Nobody else may write in between, not another process
 * either: SQLite would refuse such a change at its first write, instead of waiting.
 */
export const inOneStep = <T>(db: Db, change: (tx: Db) => T): T =>
  db.transaction(change, { behavior: 'immediate' });

export function stateOf({ state }: Pick<Connection, 'state'>): ConnectionState {
  const empty = {
    ...{ requests: [], checked: {}, moved: [], waiting: [] },
    ...{ sentFrom: {}, rowsAt: {}, replacedBy: {}, handedOver: {}, imported: {}, missing: {} },
    ...{ posted: {}, invertAmounts: {}, importedOtherwise: {}, importedBothWays: {} },
    ...{ broughtBack: {} },
  };
  return { ...empty, ...(state as Partial<ConnectionState> | null) };
}

/** Changes the state in one step, from what it is by now. */
export function changeState(
  db: Db,
  id: string,
  change: (state: ConnectionState) => Partial<ConnectionState>,
) {
  inOneStep(db, (tx) => {
    const old = stateOf(findConnection(tx, id));
    const state = { ...old, ...change(old) };
    tx.update(syncConnections).set({ state }).where(eq(syncConnections.id, id)).run();
  });
}

/** Says something in the history of a sync, once. */
export function addProblem(db: Db, runId: string, problem: SyncProblem) {
  const run = db.select().from(syncRuns).where(eq(syncRuns.id, runId)).get();
  if (!run) return;
  const others = run.errors.filter(({ message }) => message !== problem.message);
  db.update(syncRuns)
    .set({ errors: [...others, problem] })
    .where(eq(syncRuns.id, runId))
    .run();
}

export function noteLeftOut(db: Db, runId: string, leftOut: number) {
  if (leftOut === 0) return;
  const message = `Your bank changed the amount of ${leftOut === 1 ? 'a transaction' : `${leftOut} transactions`} that you have changed, split or linked since. ${leftOut === 1 ? 'It stays' : 'They stay'} as you left ${leftOut === 1 ? 'it' : 'them'}.`;
  addProblem(db, runId, { code: 'changed', message });
}

const dayMs = 86_400_000;
/** Syncs by hand leave these for the daily one. */
const keptForDaily = 4;

/** Those of the last 24 hours. One in the future, because the clock was put back, is as of now. */
function recentOf(requests: string[]): string[] {
  const now = Date.now();
  return requests
    .map((time) => Math.min(Date.parse(time), now))
    .filter((time) => now - time < dayMs)
    .sort((a, b) => a - b)
    .map((time) => new Date(time).toISOString());
}

const recentRequests = (connection: Connection) => recentOf(stateOf(connection).requests);

/** Requests in the future only grow old once they are stored as of now. */
export function settleRequests(db: Db, id: string) {
  const now = new Date().toISOString();
  if (stateOf(findConnection(db, id)).requests.every((time) => time <= now)) return;
  changeState(db, id, ({ requests }) => ({ requests: recentOf(requests) }));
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
    inOneStep(db, (tx) => {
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
    });
  return {
    count,
    http: async (request) => {
      count();
      return sendRequest(request);
    },
  };
}
