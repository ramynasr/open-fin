import { and, eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { syncAccountLinks, syncConnections, syncRuns } from '../../../db/schema/index.ts';
import { today, toIsoDate } from '../../../shared/dates.ts';
import type { SyncProblem, SyncRow } from '../../../shared/sync.ts';
import { fail } from '../../lib/errors.ts';
import { type Answer, type FetchedAccount, guarded, ProviderError } from './provider.ts';
import { type Link, mappedLinks, noteCurrency, noteFailure, refuse } from './service.ts';
import { isUsable, providerOf } from './setup.ts';
import {
  accessFor,
  type Connection,
  changeState,
  findConnection,
  hasBudget,
  isCutShort,
  nextSince,
  readConnections,
  readSecret,
  settleRequests,
  stateOf,
  type WaitingAccount,
} from './store.ts';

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
  settleRequests(db, connectionId);
  const connection = findConnection(db, connectionId);
  const provider = providerOf(connection);
  if (!isUsable(provider)) refuse(new ProviderError('demo_only'));
  const links = mappedLinks(db, connectionId);
  if (links.length === 0) {
    fail(422, 'First choose where the transactions of an account go', { code: 'nothing_mapped' });
  }
  if (!hasBudget(connection, trigger)) refuse(new ProviderError('budget'));

  const { id: runId, startedAt } = startRun(db, connectionId, trigger);
  const asked = links.map((link) => ({ link, since: nextSince(connection, link) }));
  try {
    await guarded(async () => {
      const answer = await provider.fetchSince(
        readSecret(db, connectionId),
        {
          // One request for all of them. What an account does not need again is dropped below.
          since: asked.map(({ since }) => since).sort()[0] as string,
          remoteIds: links.map(({ remoteId }) => remoteId),
        },
        accessFor(db, connectionId, trigger, runId),
      );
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
        if (!isCutShort(run)) {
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
    const connection = findConnection(tx, connectionId);
    const { name: host } = connection;
    const now = mappedLinks(tx, connectionId);
    const known = knownRows(connection);
    const waiting: WaitingAccount[] = [];
    /** For each link that is complete, the first day for which this answer is all there is. */
    const complete = new Map<string, string>();
    let isComplete = true;
    let came = 0;
    for (const { link, since } of asked) {
      const { id: linkId, remoteId, remoteName } = link;
      const fetched = accounts.find((account) => account.remoteId === remoteId);
      const isAffected = problems.some(
        ({ affects }) => affects === 'all' || affects.includes(remoteId),
      );
      if (!fetched && !isAffected) {
        const message = `Your provider sent nothing about “${remoteName}”.`;
        errors.push({ code: 'missing', message, remoteId });
      }
      if (!fetched || isAffected) isComplete = false;
      if (!fetched) continue;
      // The owner may have mapped it to another account while the answer was on its way.
      const current = now.find((one) => one.id === linkId && one.accountId === link.accountId);
      const { currency } = fetched;
      if (current) noteCurrency(tx, current, currency);
      if (current && current.account.currency !== currency) {
        isComplete = false;
        const { account } = current;
        const message = `“${remoteName}” is in ${currency} at your bank now, and “${account.name}” is in ${account.currency}. Nothing was saved for it. Choose its account again.`;
        errors.push({ code: 'currency', message, remoteId });
        continue;
      }
      came += 1;
      if (!current) continue;
      const rows = changedRows(
        fetched.rows
          .filter(({ date }) => date >= since)
          .map((row) => ({ ...row, externalId: fullId(host, remoteId, row.externalId) })),
        known.get(linkId),
      );
      const { balance } = fetched;
      waiting.push({ linkId, host, currency, since, until: today(), balance, rows });
      // After a problem some rows may be missing, so the next sync starts from the same day.
      if (isAffected) continue;
      complete.set(linkId, since);
      tx.update(syncAccountLinks)
        .set({ lastSyncedAt: startedAt })
        .where(eq(syncAccountLinks.id, linkId))
        .run();
    }
    const status = isComplete ? 'succeeded' : came > 0 ? 'partial' : 'failed';
    finishRun(tx, runId, { status, errors });
    if (waiting.length > 0) {
      changeState(tx, connectionId, (state) => ({
        waiting: [...withoutOldHost(state.waiting, host, complete), { runId, accounts: waiting }],
      }));
    }
    const failure = errors.find(({ code }) => code !== 'notice');
    tx.update(syncConnections)
      .set({
        status: errors.some(({ code }) => code === 'auth') ? 'needs_relink' : 'active',
        lastError: failure?.message ?? null,
        ...(came > 0 && { lastSyncedAt: startedAt }),
      })
      .where(eq(syncConnections.id, connectionId))
      .run();
  });
}

/**
 * The provider's id of a row is unique within one account at the bank only. The account here can get
 * the rows of several, one after the other.
 */
export const fullId = (host: string, remoteId: string, id: string) =>
  `${host}/${encodeURIComponent(remoteId)}/${id}`;

const keyOf = (row: SyncRow) =>
  JSON.stringify([row.date, row.amount, row.description, row.payee, row.pending]);

/** All that is said about each id, in a form to compare. */
const versions = (rows: SyncRow[]) =>
  new Map(
    [...Map.groupBy(rows, ({ externalId }) => externalId)].map(([id, same]) => [
      id,
      JSON.stringify([...new Set(same.map(keyOf))].sort()),
    ]),
  );

/** What each id last was, for each link. A row that changed since, such as when it posted, is new. */
function knownRows(connection: Connection): Map<string, Map<string, string>> {
  const { waiting, handedOver } = stateOf(connection);
  const known = new Map(
    Object.entries(handedOver).map(([linkId, rows]) => [linkId, versions(rows)]),
  );
  for (const { linkId, rows } of waiting.flatMap(({ accounts }) => accounts)) {
    const latest = known.get(linkId) ?? new Map<string, string>();
    for (const [id, version] of versions(rows)) latest.set(id, version);
    known.set(linkId, latest);
  }
  return known;
}

/** The rows of ids that are new or no longer what they last were, each once. */
function changedRows(rows: SyncRow[], known = new Map<string, string>()): SyncRow[] {
  const isNew = new Set(
    [...versions(rows)].filter(([id, version]) => known.get(id) !== version).map(([id]) => id),
  );
  const changed = rows.filter(({ externalId }) => isNew.has(externalId));
  return [...new Map(changed.map((row) => [row.externalId + keyOf(row), row])).values()];
}

/** What an earlier provider sent for the same days would come twice, because its ids are others. */
const withoutOldHost = (
  waiting: { runId: string; accounts: WaitingAccount[] }[],
  host: string,
  complete: Map<string, string>,
) =>
  waiting.map(({ runId, accounts }) => ({
    runId,
    accounts: accounts.flatMap((account) => {
      const since = complete.get(account.linkId);
      if (account.host === host || since === undefined) return [account];
      const rows = account.rows.filter(({ date }) => date < since);
      return rows.length > 0 ? [{ ...account, rows, balance: null }] : [];
    }),
  }));

/** The daily listener. It fails, and so is called again within the hour, when a sync may be repeated. */
export async function syncDaily({ db, date }: { db: Db; date: string }) {
  let failed = 0;
  for (const connection of readConnections(db)) {
    const { id } = connection;
    settleRequests(db, id);
    if (connection.status !== 'active' || !isUsable(providerOf(connection))) continue;
    if (mappedLinks(db, id).length === 0) continue;
    const tries = db
      .select()
      .from(syncRuns)
      .where(and(eq(syncRuns.connectionId, id), eq(syncRuns.trigger, 'daily')))
      .all()
      .filter(({ startedAt }) => toIsoDate(new Date(startedAt)) === date);
    const isDone = ({ status }: Run) => status === 'succeeded' || status === 'partial';
    if (tries.length >= DAILY_TRIES || tries.some(isDone)) continue;
    try {
      const run = await runSync(db, id, 'daily');
      if (run?.status === 'failed' && tries.length + 1 < DAILY_TRIES) failed += 1;
    } catch {
      // Refused before it began: no requests are left, or another sync is going on. The latter can
      // also be one that a restart cut short, which counts as over after a while.
      failed += 1;
    }
  }
  if (failed > 0) throw new Error(`${failed} bank connections could not sync`);
}
