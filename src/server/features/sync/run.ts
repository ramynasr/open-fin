import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  syncAccountLinks,
  syncConnections,
  syncRuns,
  transactionExternalIds,
} from '../../../db/schema/index.ts';
import { addDays, today, toIsoDate } from '../../../shared/dates.ts';
import type { SyncProblem, SyncRow } from '../../../shared/sync.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import { type Answer, type FetchedAccount, guarded, ProviderError } from './provider.ts';
import {
  dropReplaced,
  fullId,
  idSourceOf,
  type Link,
  mappedLinks,
  noteCurrency,
  noteFailure,
  refuse,
} from './service.ts';
import { isUsable, providerOf } from './setup.ts';
import { asHere, otherwiseOf, readUndoneAgain, signed } from './signs.ts';
import {
  accessFor,
  type Connection,
  changeState,
  clearLeftovers,
  findConnection,
  HOLD_DAYS,
  hasBudget,
  inOneStep,
  isCutShort,
  KEPT_DAYS,
  nextSince,
  readConnections,
  readSecret,
  settleRequests,
  stateOf,
  type WaitingAccount,
  type WaitingResult,
} from './store.ts';
import { pendingOf } from './vanished.ts';

/** The daily work runs again every hour after a failure. That would soon use up the requests. */
export const DAILY_TRIES = 3;

type Trigger = 'manual' | 'daily';
type Run = typeof syncRuns.$inferSelect;

/**
 * Fetches what is new for the accounts that are mapped, and keeps it as a result that waits. A sync
 * that fails is noted in the history and changes nothing else. Returns the finished run, or null when
 * the connection is gone by then.
 */
export async function runSync(db: Db, connectionId: string, trigger: Trigger): Promise<Run | null> {
  settleRequests(db, connectionId);
  readUndoneAgain(db, connectionId);
  const connection = findConnection(db, connectionId);
  const provider = providerOf(connection);
  if (!isUsable(provider)) refuse(new ProviderError('demo_only'));
  const links = mappedLinks(db, connectionId);
  if (links.length === 0) {
    fail(422, 'First choose where the transactions of an account go', { code: 'nothing_mapped' });
  }
  if (!hasBudget(connection, trigger)) refuse(new ProviderError('budget'));

  const { id: runId, startedAt } = startRun(db, connectionId, trigger);
  const asked = links.map((link) => {
    const since = nextSince(connection, link);
    return { link, since, reach: reachOf(db, connection, link, since) };
  });
  try {
    await guarded(async () => {
      const answer = await provider.fetchSince(
        readSecret(db, connectionId),
        {
          // One request for all of them. What an account does not need again is dropped below.
          since: asked.map(({ reach }) => reach).sort()[0] as string,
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

/**
 * How far back the bank is asked: also for the pending rows that wait or were imported, as they can stay
 * pending for longer than the days that are asked for again. Otherwise nothing would show that one is gone.
 * And for those that the owner deleted, as a purchase is not one of them while the bank still has it pending.
 */
function reachOf(db: Db, connection: Connection, link: Link, since: string): string {
  const earliest = addDays(today(), -providerOf(connection).firstSyncDays);
  const { waiting, missing } = stateOf(connection);
  const imported = pendingOf(db, connection, link, earliest)
    // The owner decides about these.
    .filter(({ row }) => (missing[row.id]?.is ?? 'missing') === 'missing')
    .map(({ row }) => row.date);
  const pending = waiting
    .flatMap(({ accounts }) => accounts)
    .filter(({ linkId, host }) => linkId === link.id && host === connection.name)
    .flatMap(({ rows }) => rows)
    .filter((row) => row.pending && row.date >= earliest)
    .map(({ date }) => date);
  const holds = addDays(today(), -HOLD_DAYS);
  const deleted = pendingOf(db, connection, link, holds, { deleted: true }).map(
    ({ row }) => row.date,
  );
  return [since, ...pending, ...imported, ...deleted].sort()[0] as string;
}

/** One sync at a time for a connection, also when two copies of the app use the same database. */
function startRun(db: Db, connectionId: string, trigger: Trigger): Run {
  return inOneStep(db, (tx) => {
    const isRunning = and(eq(syncRuns.connectionId, connectionId), eq(syncRuns.status, 'running'));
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
  });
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
  asked: { link: Link; since: string; reach: string }[],
  { accounts, problems }: Answer<FetchedAccount>,
) {
  inOneStep(db, (tx) => {
    if (!isStillRunning(tx, runId)) return;
    const errors: SyncProblem[] = problems.map(({ code, message, affects }) => {
      const about = affects.length === 1 && affects !== 'all' ? affects[0] : undefined;
      return { code, message, ...(about && { remoteId: about }) };
    });
    const connection = findConnection(tx, connectionId);
    const { name: host } = connection;
    const now = mappedLinks(tx, connectionId);
    const { handedOver, waiting: before, ...state } = stateOf(connection);
    const sentFrom = { ...state.sentFrom };
    const rowsAt = { ...state.rowsAt };
    let earlier = before;
    const waiting: WaitingAccount[] = [];
    let isComplete = true;
    let came = 0;
    for (const { link, since, reach } of asked) {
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
      const knownBefore = knownRows(linkId, handedOver, earlier);
      const all = fetched.rows.map((row) => ({
        ...row,
        externalId: fullId(host, remoteId, row.externalId),
      }));
      const late = isAffected ? new Set() : postedLate(tx, connection, current, { reach, all });
      const sent = all
        // The bank can also have moved a row to a day before those that were asked for.
        .filter(
          ({ date, externalId }) =>
            date >= since || knownBefore.has(externalId) || late.has(externalId),
        );
      // No rows at all proves nothing: a bank can lose sight of an account for a while.
      if (!isAffected && fetched.rows.length > 0)
        earlier = withoutOutdated(earlier, { linkId, host, since, reach, sent });
      const known = knownRows(linkId, handedOver, earlier);
      const of = { accountId: current.accountId, source: idSourceOf(connection, host) };
      for (const id of tellApart(tx, of, sent)) known.delete(id);
      const rows = changedRows(sent, known);
      const { balance } = fetched;
      const isDayComplete = !isAffected && balance !== null && balance.date >= since;
      const postedThatDay = fetched.rows
        .filter(({ date, pending }) => date === balance?.date && !pending)
        .reduce((sum, { amount }) => sum + amount, 0);
      waiting.push({
        ...{ linkId, host, currency, since, until: today(), balance, rows },
        ...(isDayComplete && { postedThatDay }),
        stillThere: stillThere({
          sent: all,
          rows,
          before: latestRows(linkId, handedOver, earlier),
          host,
          isAffected,
        }),
        ...(!isAffected &&
          all.length > 0 && { seen: { reach, present: presentOf(tx, current, connection, all) } }),
      });
      // After a problem some rows may be missing, so the next sync starts from the same day.
      if (isAffected) continue;
      // Not a row that the bank moved to a day that was not asked for: others may be missing there.
      const days = sent.map(({ date }) => date).filter((date) => date >= since);
      const [from] = [...days, sentFrom[linkId] ?? []].flat().sort();
      if (from) sentFrom[linkId] = from;
      if (fetched.rows.length > 0) rowsAt[linkId] = startedAt;
      tx.update(syncAccountLinks)
        .set({ lastSyncedAt: startedAt })
        .where(eq(syncAccountLinks.id, linkId))
        .run();
    }
    const status = isComplete ? 'succeeded' : came > 0 ? 'partial' : 'failed';
    finishRun(tx, runId, { status, errors });
    if (waiting.length > 0) {
      changeState(tx, connectionId, () => ({
        waiting: [...earlier, { runId, accounts: waiting }],
        sentFrom,
        rowsAt,
      }));
    }
    // For an account that the owner agreed with while some of its days were still missing.
    for (const { linkId } of waiting) dropReplaced(tx, linkId);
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
 * One transaction can have got the ids of two rows: when an answer lacked a pending row, one that posted
 * with the same amount was taken for it. An answer that has both shows that they are two purchases. Then
 * the transaction keeps the id that came last. This gives back the others, whose rows count as new again.
 */
function tellApart(
  db: Db,
  { accountId, source }: { accountId: string; source: string },
  sent: SyncRow[],
): string[] {
  const known = transactionExternalIds;
  const isOne = and(eq(known.accountId, accountId), eq(known.source, source));
  const idsOf = (ids: string[]) => and(isOne, inIds(known.externalId, ids));
  const found = db
    .select()
    .from(known)
    .where(idsOf(sent.map(({ externalId }) => externalId)))
    .orderBy(asc(known.createdAt))
    .all();
  const others = [...Map.groupBy(found, ({ transactionId }) => transactionId).values()].flatMap(
    (same) => same.slice(0, -1).map(({ externalId }) => externalId),
  );
  if (others.length > 0) db.delete(known).where(idsOf(others)).run();
  return others;
}

/**
 * What is not in `rows`, as nothing about it changed. When an answer may lack some, those it does not
 * have count too, but not a pending one with the amount of a row that posted: that one can be it.
 */
function stillThere({
  sent,
  rows,
  before,
  host,
  isAffected,
}: {
  sent: SyncRow[];
  rows: SyncRow[];
  before: SyncRow[];
  host: string;
  isAffected: boolean;
}): SyncRow[] {
  const changed = new Set(rows.map(({ externalId }) => externalId));
  const isOfUse = ({ pending }: SyncRow) => pending || rows.length > 0;
  const still = sent.filter((row) => isOfUse(row) && !changed.has(row.externalId));
  if (!isAffected) return still;
  const seen = new Set(sent.map(({ externalId }) => externalId));
  const posted = new Set(rows.filter(({ pending }) => !pending).map(({ amount }) => amount));
  const lacking = before.filter(
    (row) =>
      isOfUse(row) &&
      row.externalId.startsWith(`${host}/`) &&
      !seen.has(row.externalId) &&
      !(row.pending && posted.has(row.amount)),
  );
  return [...still, ...lacking];
}

/**
 * What can have posted for a transaction that is pending here and no longer at the bank, whatever its day.
 * After more days than a sync asks for again, a bank can still date it by the day the card was used. Without
 * this, the transaction would be removed as gone, or stay pending with the amount of the hold.
 */
function postedLate(
  db: Db,
  connection: Connection,
  link: Link,
  { reach, all }: { reach: string; all: SyncRow[] },
): Set<string> {
  const formOf = new Map(all.map((row) => [row.externalId, row]));
  const gone = pendingOf(db, connection, link, reach).filter(({ ids }) =>
    ids.every((id) => !formOf.get(id)?.pending),
  );
  if (gone.length === 0) return new Set();
  const own = new Set(gone.flatMap(({ ids }) => ids));
  // Not older ones: they can be of an import that the owner undid. A day less, as banks count days apart.
  const goneIds = gone.map(({ row }) => row.id);
  const isOtherwise = otherwiseOf(db, connection, [link.id], goneIds);
  const isAlike = (sent: SyncRow) => {
    const { date, amount, description } = asHere(connection, link.id, sent);
    return gone.some(
      ({ row }) =>
        date >= addDays(row.date, -1) &&
        (row.amount === signed(amount, isOtherwise.has(row.id)) ||
          row.amount === amount ||
          row.originalDescription === description),
    );
  };
  const posted = all.filter((row) => !row.pending && (own.has(row.externalId) || isAlike(row)));
  const known = transactionExternalIds;
  const isKnown = and(
    eq(known.accountId, link.accountId ?? ''),
    eq(known.source, idSourceOf(connection, connection.name)),
    inIds(
      known.externalId,
      posted.map(({ externalId }) => externalId),
    ),
  );
  const here = new Set(
    db
      .select({ id: known.externalId })
      .from(known)
      .where(isKnown)
      .all()
      .map(({ id }) => id),
  );
  return new Set(
    posted.map(({ externalId }) => externalId).filter((id) => own.has(id) || !here.has(id)),
  );
}

/** The ids that the bank has as pending, and those it has as posted while they are pending here. */
function presentOf(db: Db, link: Link, connection: Connection, rows: SyncRow[]): string[] {
  const held = Object.values(stateOf(connection).posted).map(({ row }) => row.externalId);
  const here = new Set([...pendingOf(db, connection, link, '').flatMap(({ ids }) => ids), ...held]);
  return rows
    .filter(({ pending, externalId }) => pending || here.has(externalId))
    .map(({ externalId }) => externalId);
}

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

type Waiting = WaitingResult[];

/** What each id of a link last was. A row that changed since, such as when it posted, is new. */
function knownRows(linkId: string, handedOver: Record<string, SyncRow[]>, waiting: Waiting) {
  const known = versions(handedOver[linkId] ?? []);
  for (const account of waiting.flatMap(({ accounts }) => accounts)) {
    if (account.linkId !== linkId) continue;
    for (const [id, version] of versions(account.rows)) known.set(id, version);
  }
  return known;
}

/** The same as `knownRows`, as rows. */
function latestRows(linkId: string, handedOver: Record<string, SyncRow[]>, waiting: Waiting) {
  const waits = waiting.flatMap(({ accounts }) =>
    accounts.filter((account) => account.linkId === linkId).flatMap(({ rows }) => rows),
  );
  const all = [...(handedOver[linkId] ?? []), ...waits];
  return [...new Map(all.map((row) => [row.externalId, row])).values()];
}

/** The rows of ids that are new or no longer what they last were, each once. */
function changedRows(rows: SyncRow[], known: Map<string, string>): SyncRow[] {
  const isNew = new Set(
    [...versions(rows)].filter(([id, version]) => known.get(id) !== version).map(([id]) => id),
  );
  const changed = rows.filter(({ externalId }) => isNew.has(externalId));
  return [...new Map(changed.map((row) => [row.externalId + keyOf(row), row])).values()];
}

/**
 * What waits without the rows that a complete answer shows to be out of date: those the bank has in
 * another form by now, and those it no longer has. A pending row usually comes back under another id
 * once it posts.
 */
function withoutOutdated(
  waiting: Waiting,
  {
    linkId,
    host,
    since,
    reach,
    sent,
  }: Pick<WaitingAccount, 'linkId' | 'host' | 'since'> & {
    reach: string;
    sent: SyncRow[];
  },
): Waiting {
  const latest = versions(sent);
  const firstSent = sent.map(({ date }) => date).sort()[0];
  const recently = addDays(today(), -KEPT_DAYS);
  const isCovered = ({ date, pending }: SyncRow) =>
    pending
      ? date >= reach
      : date >= since && (date >= recently || (firstSent !== undefined && date >= firstSent));
  const found = new Set<string>();
  /** From the newest result to the oldest, so that a row which came twice stays where it came last. */
  const checked = waiting.toReversed().map(({ runId, accounts }) => ({
    runId,
    accounts: accounts.map((account) => {
      if (account.linkId !== linkId || account.host !== host) return account;
      const here = versions(account.rows);
      const isLatest = new Set(
        [...here]
          .filter(([id, form]) => !found.has(id) && latest.get(id) === form)
          .map(([id]) => id),
      );
      for (const id of isLatest) found.add(id);
      const rows = account.rows.filter((row) =>
        latest.has(row.externalId) ? isLatest.has(row.externalId) : !isCovered(row),
      );
      return { ...account, rows };
    }),
  }));
  return checked.reverse();
}

/** The daily listener. It fails, and so is called again within the hour, when a sync may be repeated. */
export async function syncDaily({ db, date }: { db: Db; date: string }) {
  clearLeftovers(db);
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
