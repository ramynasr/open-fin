import { and, eq, inArray, isNull, lt } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  importBatches,
  syncConnections,
  syncRuns,
  transactionExternalIds,
  transactions,
} from '../../../db/schema/index.ts';
import type { SyncProblem, SyncRow } from '../../../shared/sync.ts';
import { saveAnchor } from '../../lib/anchors.ts';
import { emit } from '../../lib/hooks.ts';
import { checkNotices } from '../../lib/notices.ts';
import { type TransactionChanges, updateEach } from '../../lib/transactions.ts';
import { commitBatch } from '../imports/commit.ts';
import { ownerBalance, review } from '../imports/pipeline.ts';
import { createFromSource, discard, findPreview } from '../imports/service.ts';
import { readLinked } from '../transactions/links.ts';
import { finishHandover, type Handover, nextHandover } from './handover.ts';
import { syncFailure } from './notices.ts';
import { syncDaily } from './run.ts';
import { changeState, findConnection, inOneStep, readConnections, stateOf } from './store.ts';

/*
 * Brings what waits into the ledger, through the same import that a file takes: once the owner has
 * agreed with the first rows of an account, nobody looks at a preview any more.
 */

/** Something else changed the same things meanwhile. What waits is read again then. */
const isOutrun = (error: unknown) => {
  const code = String((error as { code?: unknown } | null)?.code);
  return code === 'handover_outdated' || code.startsWith('SQLITE_BUSY');
};
const isDeleted = (error: unknown) => (error as { status?: unknown } | null)?.status === 404;
const TRIES = 5;
/** More than the page shows. */
const RUNS_KEPT = 30;

/**
 * Imports all that may be imported, the oldest result first. It never throws: what could not be
 * imported goes on waiting, and the owner is told. The next sync tries again.
 */
export async function importWaiting(db: Db, connectionId: string): Promise<void> {
  dropLeftovers(db);
  for (let failures = 0; ; ) {
    try {
      const handover = nextHandover(db, connectionId);
      if (!handover) return;
      await importOne(db, connectionId, handover);
    } catch (error) {
      if (isDeleted(error)) return;
      failures += 1;
      if (isOutrun(error) && failures < TRIES) continue;
      console.error('What a sync brought could not be imported:', error);
      noteFailure(db, connectionId);
      return;
    }
  }
}

async function importOne(db: Db, connectionId: string, handover: Handover) {
  const { runId, idSource, routes, parsed, known } = handover;
  // An import without any rows would only fill the list of imports, once a day.
  if (parsed.rows.length === known.rows) {
    inOneStep(db, (tx) => {
      saveBalances(tx, handover);
      finishHandover(tx, connectionId, handover, null);
    });
    return;
  }
  const batchId = await createFromSource(db, parsed, {
    ...{ source: 'sync', idSource },
    routes: routes.map((route) => ({ ...route, name: null })),
  });
  let corrected: string[] = [];
  let leftOut = 0;
  try {
    const counts = await commitBatch(db, batchId, {
      // This runs in the transaction that saves the import, so both are saved or neither is.
      check: () => {
        const posted = postBlocked(db, batchId, idSource);
        const result = correctRows(db, connectionId, handover);
        corrected = [...posted, ...result.changed];
        leftOut = result.leftOut;
        finishHandover(db, connectionId, handover, batchId);
      },
    });
    // The import skips one that posts with another amount when it is split or linked.
    noteLeftOut(db, runId, leftOut + counts.skipped);
    changeState(db, connectionId, ({ imported }) => {
      const { added = 0, matched = 0 } = imported[runId] ?? {};
      const now = {
        added: added + counts.added,
        matched: matched + counts.matched + counts.duplicate - known.live,
      };
      const others = Object.entries(imported).filter(([id]) => id !== runId);
      return { imported: Object.fromEntries([...others.slice(-RUNS_KEPT), [runId, now]]) };
    });
  } catch (error) {
    dropPreview(db, batchId);
    throw error;
  }
  if (corrected.length > 0) {
    await emit('transactions.changed', { db, transactionIds: corrected, source: 'sync' });
  }
}

/** As an import saves them: never over one that the owner gave for the same day. */
function saveBalances(db: Db, { parsed, routes }: Handover) {
  const accountOf = new Map(routes.map(({ key, accountId }) => [key, accountId]));
  for (const { accountKey, date, balance } of parsed.balances) {
    const accountId = accountOf.get(accountKey);
    if (!accountId || ownerBalance(db, accountId, date)) continue;
    saveAnchor(db, { accountId, date, balance, source: 'sync' });
  }
}

/**
 * The import takes a row whose id it knows for one that is there already and leaves it as it is. But
 * a bank corrects its own rows, under the same id. The transaction follows, unless it no longer is
 * what the bank sent before, or is part of something larger. Then the owner has to decide.
 */
function correctRows(db: Db, connectionId: string, { parsed, routes, idSource }: Handover) {
  const { handedOver } = stateOf(findConnection(db, connectionId));
  const accountOf = new Map(routes.map(({ key, accountId }) => [key, accountId]));
  const once = [...Map.groupBy(parsed.rows, ({ externalId }) => externalId).values()].flatMap(
    (same) => (same.length === 1 ? same : []),
  );
  const changedRows = once.flatMap((row) => {
    const was = only(handedOver[row.accountKey]?.filter((one) => isSameId(one, row)) ?? []);
    if (!was || (was.amount === row.amount && was.date === row.date)) return [];
    // One that posts is matched by the import, with all that changed.
    return was.pending === row.pending ? [{ row, was }] : [];
  });
  const wanted: { id: string; changes: TransactionChanges }[] = [];
  let leftOut = 0;
  for (const { row, was } of changedRows) {
    const known = transactionExternalIds;
    const found = db
      .select({ row: transactions })
      .from(known)
      .innerJoin(transactions, eq(transactions.id, known.transactionId))
      .where(
        and(
          eq(known.accountId, accountOf.get(row.accountKey) ?? ''),
          eq(known.source, idSource),
          eq(known.externalId, row.externalId),
          isNull(transactions.deletedAt),
        ),
      )
      .get()?.row;
    if (!found) continue;
    const { id, amount, date } = found;
    if (amount === row.amount) continue;
    // With another text too, the bank may have used the id again for something else.
    const isWhole =
      row.description === was.description &&
      amount === was.amount &&
      !readLinked(db, [id]).has(id) &&
      !hasParts(db, id);
    if (!isWhole) leftOut += 1;
    else {
      const moves = date === was.date && row.date !== was.date;
      wanted.push({ id, changes: { amount: row.amount, ...(moves && { date: row.date }) } });
    }
  }
  return { changed: updateEach(db, wanted, 'import'), leftOut };
}

/**
 * The import leaves one alone that posts with another amount when it is split or linked. It keeps its
 * amount, but it is no longer pending: otherwise the next purchase at the same shop would be taken for
 * it, and never be added.
 */
function postBlocked(db: Db, batchId: string, source: string): string[] {
  const blocked = review(db, findPreview(db, batchId).state).flatMap(
    ({ row, verdict, proposal, action }) => {
      const existing = verdict?.existing;
      const isPosting = proposal === 'match' && action === 'skip' && !row.pending;
      return isPosting && existing?.pending ? [{ row, id: existing.id }] : [];
    },
  );
  for (const { row, id: transactionId } of blocked) {
    const { accountId, externalId } = row;
    if (!externalId) continue;
    db.insert(transactionExternalIds)
      .values({ accountId, source, externalId, transactionId })
      .onConflictDoNothing()
      .run();
  }
  const changes = blocked.map(({ row, id }) => ({
    ...{ id, changes: { status: 'cleared' as const, clearedAt: row.clearedAt } },
  }));
  return updateEach(db, changes, 'import');
}

const only = <T>(list: T[]) => (list.length === 1 ? list[0] : undefined);
const isSameId = (one: SyncRow, { externalId }: { externalId: string }) =>
  one.externalId === externalId;
const hasParts = (db: Db, id: string) =>
  db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.parentId, id), isNull(transactions.deletedAt)))
    .get() !== undefined;

function noteLeftOut(db: Db, runId: string, leftOut: number) {
  if (leftOut === 0) return;
  const message = `Your bank changed the amount of ${leftOut === 1 ? 'a transaction' : `${leftOut} transactions`} that you have changed, split or linked since. ${leftOut === 1 ? 'It stays' : 'They stay'} as you left ${leftOut === 1 ? 'it' : 'them'}.`;
  addProblem(db, runId, { code: 'changed', message });
}

function addProblem(db: Db, runId: string, problem: SyncProblem) {
  const run = db.select().from(syncRuns).where(eq(syncRuns.id, runId)).get();
  if (!run) return;
  const others = run.errors.filter(({ message }) => message !== problem.message);
  db.update(syncRuns)
    .set({ errors: [...others, problem] })
    .where(eq(syncRuns.id, runId))
    .run();
}

/** The next sync takes this back, and tries to import again. */
function noteFailure(db: Db, connectionId: string) {
  const lastError =
    'What your bank sent could not be added to your accounts. It waits here, and the next sync tries again.';
  db.update(syncConnections).set({ lastError }).where(eq(syncConnections.id, connectionId)).run();
}

function dropPreview(db: Db, batchId: string) {
  try {
    discard(db, batchId);
  } catch {
    // It is gone, which is all that matters.
  }
}

/** Previews that a server left behind when it was stopped. Nobody looks at those, and they are old. */
function dropLeftovers(db: Db) {
  const before = new Date(Date.now() - 10 * 60_000).toISOString();
  const isLeft = and(
    eq(importBatches.source, 'sync'),
    eq(importBatches.status, 'preview'),
    lt(importBatches.createdAt, before),
  );
  const ids = db.select({ id: importBatches.id }).from(importBatches).where(isLeft).all();
  if (ids.length === 0) return;
  db.update(importBatches)
    .set({ status: 'discarded', preview: null })
    .where(
      inArray(
        importBatches.id,
        ids.map(({ id }) => id),
      ),
    )
    .run();
}

/** The daily listener. What some connections sent is imported also when another one failed. */
export async function syncAndImportDaily(today: { db: Db; date: string }) {
  try {
    await syncDaily(today);
  } finally {
    for (const { id } of readConnections(today.db)) await importWaiting(today.db, id);
    // It can be a later try of the same day, after the daily look for notices.
    checkNotices(today.db, { only: [syncFailure.id] });
  }
}
