import { and, eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { syncAccountLinks, syncConnections, syncRuns } from '../../../db/schema/index.ts';
import { addDays, today, toIsoDate } from '../../../shared/dates.ts';
import type { SyncProblem, SyncRow } from '../../../shared/sync.ts';
import { fail } from '../../lib/errors.ts';
import { type Answer, type FetchedAccount, guarded, ProviderError } from './provider.ts';
import { type Link, mappedLinks, noteFailure, refuse } from './service.ts';
import { isUsable, providerOf } from './setup.ts';
import {
  accessFor,
  type Connection,
  changeState,
  findConnection,
  hasBudget,
  OVERLAP_DAYS,
  readConnections,
  readSecret,
  stateOf,
  type WaitingAccount,
} from './store.ts';

/** A run that takes longer was cut short, for example by a restart. */
const LONGEST_RUN_MS = 5 * 60_000;
/** The daily work runs again every hour after a failure. That would soon use up the requests. */
const DAILY_TRIES = 3;

type Trigger = 'manual' | 'daily';
type Run = typeof syncRuns.$inferSelect;

/**
 * Fetches what is new for the accounts that are mapped, and keeps it as a result that waits. A sync
 * that fails is noted in the history and changes nothing else. Returns the finished run, or null when
 * the connection is gone by then.
 */
export async function runSync(db: Db, connectionId: string, trigger: Trigger): Promise<Run | null> {
  const connection = findConnection(db, connectionId);
  const provider = providerOf(connection);
  if (!isUsable(provider)) refuse(new ProviderError('demo_only'));
  const links = mappedLinks(db, connectionId);
  if (links.length === 0) {
    fail(422, 'First choose where the transactions of an account go', { code: 'nothing_mapped' });
  }
  if (!hasBudget(connection, trigger)) refuse(new ProviderError('budget'));

  const { id: runId, startedAt } = startRun(db, connectionId, trigger);
  const since = (link: Link) =>
    link.lastSyncedAt === null
      ? addDays(today(), -provider.firstSyncDays)
      : addDays(toIsoDate(new Date(link.lastSyncedAt)), -OVERLAP_DAYS);
  try {
    await guarded(async () => {
      const answer = await provider.fetchSince(
        readSecret(db, connectionId),
        {
          // One request for all of them. What an account does not need again is dropped below.
          since: links.map(since).sort()[0] as string,
          remoteIds: links.map(({ remoteId }) => remoteId),
        },
        accessFor(db, connectionId, trigger, runId),
      );
      const asked = links.map((link) => ({ link, since: since(link) }));
      saveResult(db, { runId, startedAt, connectionId }, asked, answer);
    });
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    const errors = [{ code: error.code, message: error.message }];
    if (finishRun(db, runId, { status: 'failed', errors })) noteFailure(db, connectionId, error);
  }
  return db.select().from(syncRuns).where(eq(syncRuns.id, runId)).get() ?? null;
}

/** One sync at a time for a connection, also when two copies of the app use the same database. */
function startRun(db: Db, connectionId: string, trigger: Trigger): Run {
  return db.transaction(
    (tx) => {
      const isRunning = and(
        eq(syncRuns.connectionId, connectionId),
        eq(syncRuns.status, 'running'),
      );
      for (const run of tx.select().from(syncRuns).where(isRunning).all()) {
        if (Math.abs(Date.now() - Date.parse(run.startedAt)) < LONGEST_RUN_MS) {
          fail(409, 'This connection is syncing already', { code: 'sync_running' });
        }
        const { code, message } = new ProviderError('interrupted');
        finishRun(tx, run.id, { status: 'failed', errors: [{ code, message }] });
      }
      const values = { connectionId, trigger, startedAt: new Date().toISOString() };
      return tx
        .insert(syncRuns)
        .values({ ...values, status: 'running' })
        .returning()
        .get();
    },
    { behavior: 'immediate' },
  );
}

/** False when the run is over already, because the connection was deleted or linked again. */
function finishRun(
  db: Db,
  id: string,
  result: { status: 'succeeded' | 'partial' | 'failed'; errors: SyncProblem[] },
): boolean {
  const { changes } = db
    .update(syncRuns)
    .set({ ...result, finishedAt: new Date().toISOString() })
    .where(and(eq(syncRuns.id, id), eq(syncRuns.status, 'running')))
    .run();
  return changes > 0;
}

const isStillRunning = (db: Db, id: string) =>
  db.select().from(syncRuns).where(eq(syncRuns.id, id)).get()?.status === 'running';

/** Saves all of an answer, or nothing when the connection was deleted or linked again meanwhile. */
function saveResult(
  db: Db,
  { runId, startedAt, connectionId }: { runId: string; startedAt: string; connectionId: string },
  asked: { link: Link; since: string }[],
  { accounts, problems }: Answer<FetchedAccount>,
) {
  db.transaction((tx) => {
    if (!isStillRunning(tx, runId)) return;
    const errors: SyncProblem[] = problems.map(({ code, message, affects }) => {
      const about = affects.length === 1 && affects !== 'all' ? affects[0] : undefined;
      return { code, message, ...(about && { remoteId: about }) };
    });
    const now = mappedLinks(tx, connectionId);
    const known = knownRows(findConnection(tx, connectionId));
    const waiting: WaitingAccount[] = [];
    let isComplete = true;
    let came = 0;
    for (const { link, since } of asked) {
      const { id: linkId, remoteId, remoteName } = link;
      const fetched = accounts.find((account) => account.remoteId === remoteId);
      const isAffected = problems.some(
        ({ affects }) => affects === 'all' || affects.includes(remoteId),
      );
      if (fetched) came += 1;
      if (!fetched && !isAffected) {
        const message = `Your provider sent nothing about “${remoteName}”.`;
        errors.push({ code: 'missing', message, remoteId });
      }
      if (!fetched || isAffected) isComplete = false;
      // The owner may have mapped it to another account while the answer was on its way.
      const isSame = now.some((one) => one.id === linkId && one.accountId === link.accountId);
      if (!fetched || !isSame) continue;
      const seen = known.get(linkId) ?? new Set();
      const rows = fetched.rows.filter((row) => {
        const key = keyOf(row);
        if (row.date < since || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      waiting.push({ linkId, since, until: today(), balance: fetched.balance, rows });
      // After a problem some rows may be missing, so the next sync starts from the same day.
      if (isAffected) continue;
      tx.update(syncAccountLinks)
        .set({ lastSyncedAt: startedAt })
        .where(eq(syncAccountLinks.id, linkId))
        .run();
    }
    const status = isComplete ? 'succeeded' : came > 0 ? 'partial' : 'failed';
    finishRun(tx, runId, { status, errors });
    if (waiting.length > 0) {
      changeState(tx, connectionId, (state) => ({
        waiting: [...state.waiting, { runId, accounts: waiting }],
      }));
    }
    tx.update(syncConnections)
      .set({
        status: errors.some(({ code }) => code === 'auth') ? 'needs_relink' : 'active',
        lastError: isComplete ? null : (errors[0]?.message ?? null),
        ...(came > 0 && { lastSyncedAt: startedAt }),
      })
      .where(eq(syncConnections.id, connectionId))
      .run();
  });
}

const keyOf = (row: SyncRow) =>
  JSON.stringify([row.externalId, row.date, row.amount, row.description, row.payee, row.pending]);

/** The rows of earlier results. One that changed since, such as when it posted, counts as new. */
function knownRows(connection: Connection): Map<string, Set<string>> {
  const { waiting, handedOver } = stateOf(connection);
  const known = new Map(
    Object.entries(handedOver).map(([linkId, rows]) => [linkId, new Set(rows.map(keyOf))]),
  );
  for (const { linkId, rows } of waiting.flatMap(({ accounts }) => accounts)) {
    const keys = known.get(linkId) ?? new Set();
    for (const row of rows) keys.add(keyOf(row));
    known.set(linkId, keys);
  }
  return known;
}

/** The daily listener. It fails, and so is called again within the hour, when a sync may be repeated. */
export async function syncDaily({ db, date }: { db: Db; date: string }) {
  let failed = 0;
  for (const connection of readConnections(db)) {
    const { id } = connection;
    if (connection.status !== 'active' || !isUsable(providerOf(connection))) continue;
    if (mappedLinks(db, id).length === 0) continue;
    const tries = db
      .select()
      .from(syncRuns)
      .where(and(eq(syncRuns.connectionId, id), eq(syncRuns.trigger, 'daily')))
      .all()
      .filter(({ startedAt }) => toIsoDate(new Date(startedAt)) === date);
    if (tries.length >= DAILY_TRIES || tries.some(({ status }) => status !== 'failed')) continue;
    try {
      const run = await runSync(db, id, 'daily');
      if (run?.status === 'failed' && tries.length + 1 < DAILY_TRIES) failed += 1;
    } catch {
      // Refused before it began: another sync is going on, or no requests are left.
      failed += 1;
    }
  }
  if (failed > 0) throw new Error(`${failed} bank connections could not sync`);
}
