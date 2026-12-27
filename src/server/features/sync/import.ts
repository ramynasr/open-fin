import { and, eq, inArray, isNull, lt } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  importBatches,
  syncConnections,
  syncRuns,
  transactionExternalIds,
  transactions,
} from '../../../db/schema/index.ts';
import { toIsoDate } from '../../../shared/dates.ts';
import type { SyncRow } from '../../../shared/sync.ts';
import { saveAnchor } from '../../lib/anchors.ts';
import { fail } from '../../lib/errors.ts';
import { emit } from '../../lib/hooks.ts';
import { checkNotices } from '../../lib/notices.ts';
import { type TransactionChanges, updateEach } from '../../lib/transactions.ts';
import { commitBatch } from '../imports/commit.ts';
import { contentKey, keyOf } from '../imports/dedupe.ts';
import { contentSource } from '../imports/known.ts';
import { ownerBalance, type ReviewedRow } from '../imports/pipeline.ts';
import { createFromSource, discard } from '../imports/service.ts';
import { saveTombstones } from '../imports/tombstones.ts';
import { readLinked } from '../transactions/links.ts';
import { finishHandover, type Handover, nextHandover } from './handover.ts';
import { syncFailure } from './notices.ts';
import {
  findInOtherCurrency,
  hasOtherCurrency,
  hasParts,
  holdPosted,
  nextPrint,
  settleRestored,
} from './posted.ts';
import { syncDaily } from './run.ts';
import { asHere, noteOtherwise, noteTurned, signed } from './signs.ts';
import {
  addProblem,
  changeState,
  findConnection,
  inOneStep,
  noteLeftOut,
  readConnections,
  stateOf,
} from './store.ts';
import { namesOf, noteVanished } from './vanished.ts';

/*
 * Brings what waits into the ledger, through the same import that a file takes: once the owner has
 * agreed with the first rows of an account, nobody looks at a preview any more.
 */

type Transaction = typeof transactions.$inferSelect;

/** Something else changed the same things meanwhile. What waits is read again then. */
const isOutrun = (error: unknown) => {
  const code = String((error as { code?: unknown } | null)?.code);
  return code === 'handover_outdated' || code.startsWith('SQLITE_BUSY');
};
const isDeleted = (error: unknown) => (error as { status?: unknown } | null)?.status === 404;
const TRIES = 5;
/** More than the page shows. */
const RUNS_KEPT = 30;
const NAMES_SAID = 5;

/**
 * Imports all that may be imported, the oldest result first. It never throws: what could not be
 * imported goes on waiting, and the owner is told. The next sync tries again.
 */
export async function importWaiting(db: Db, connectionId: string): Promise<void> {
  dropLeftovers(db);
  for (let failures = 0; ; ) {
    try {
      const transactionIds = settleRestored(db, connectionId);
      if (transactionIds.length > 0) {
        await emit('transactions.changed', { db, transactionIds, source: 'sync' });
      }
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
  const { runId, idSource, routes, parsed, known, eitherSign, asAnother, asked } = handover;
  // An import without any rows would only fill the list of imports, once a day.
  if (parsed.rows.length === known.rows) {
    inOneStep(db, (tx) => {
      saveBalances(tx, handover);
      finishHandover(tx, connectionId, handover, null);
    });
    await clearVanished(db, connectionId, handover);
    return;
  }
  const batchId = await createFromSource(db, parsed, {
    ...{ source: 'sync', idSource, eitherSign, asAnother, asked },
    routes: routes.map((route) => ({ ...route, name: null })),
  });
  let own: ReturnType<typeof saveOwn> = { corrected: [], leftOut: 0, notes: [] };
  try {
    noteOtherwise(db, connectionId, handover, batchId);
    const held = holdPosted(db, connectionId, handover, batchId);
    if (held.deleted + held.otherCurrency > 0) {
      dropPreview(db, batchId);
      // What is left goes on without them.
      for (const message of sayHeld(held)) addProblem(db, runId, { code: 'notice', message });
      return;
    }
    const counts = await commitBatch(db, batchId, {
      alongside: (tx, reviewed) => {
        own = saveOwn(tx, connectionId, handover, batchId, reviewed);
      },
    });
    // The import skips one that posts with another amount when it is split or linked.
    noteLeftOut(db, runId, own.leftOut + counts.skipped - known.leftOut);
    for (const message of own.notes) addProblem(db, runId, { code: 'notice', message });
    countImported(db, connectionId, runId, {
      ...{ added: counts.added, removed: 0 },
      matched: counts.matched + counts.duplicate - known.live,
    });
  } catch (error) {
    dropPreview(db, batchId);
    throw error;
  }
  if (own.corrected.length > 0) {
    await emit('transactions.changed', { db, transactionIds: own.corrected, source: 'sync' });
  }
  await clearVanished(db, connectionId, handover);
}

/**
 * What a sync changes itself, in the transaction `tx` that saves its import: both are saved or neither
 * is. The import knows nothing of it, so undoing that takes none of it back: the ids of the bank stay
 * known, a transaction keeps what was corrected here, and the rows do not come again.
 */
function saveOwn(
  tx: Db,
  connectionId: string,
  handover: Handover,
  batchId: string,
  reviewed: ReviewedRow[],
) {
  // Moved to another currency just now, by another copy of the app: that is a question for the owner.
  if (findInOtherCurrency(tx, findConnection(tx, connectionId), handover, reviewed).size > 0) {
    fail(409, 'A transaction was moved since.', { code: 'handover_outdated' });
  }
  noteIds(tx, reviewed, handover.idSource);
  const posted = postBlocked(tx, reviewed, handover.idSource);
  const corrections = correctRows(tx, connectionId, handover, reviewed);
  const settled = settleAmounts(tx, connectionId, handover, reviewed);
  finishHandover(tx, connectionId, handover, batchId);
  return {
    corrected: [...posted, ...corrections.changed, ...settled.changed],
    leftOut: corrections.leftOut,
    notes: [...corrections.notes, ...settled.notes],
  };
}

/** What the run says of rows that wait for the owner's answer. */
function sayHeld({ deleted, otherCurrency }: ReturnType<typeof holdPosted>): string[] {
  const of = (count: number) =>
    count === 1 ? ['a transaction', 'it'] : [`${count} transactions`, 'them'];
  const [what, them] = of(deleted);
  const [moved, those] = of(otherCurrency);
  return [
    ...(deleted > 0
      ? [
          `Your bank posted ${what} that you had deleted while pending. Say above whether to add ${them}.`,
        ]
      : []),
    ...(otherCurrency > 0
      ? [
          `Your bank posted or corrected ${moved} that you had moved to an account in another currency. Nothing was changed there. Say above whether to add ${those}.`,
        ]
      : []),
  ];
}

function countImported(
  db: Db,
  connectionId: string,
  runId: string,
  more: Record<'added' | 'matched' | 'removed', number>,
) {
  changeState(db, connectionId, ({ imported }) => {
    const { added = 0, matched = 0, removed = 0 } = imported[runId] ?? {};
    const now = {
      added: added + more.added,
      matched: matched + more.matched,
      removed: removed + more.removed,
    };
    const others = Object.entries(imported).filter(([id]) => id !== runId);
    return { imported: Object.fromEntries([...others.slice(-RUNS_KEPT), [runId, now]]) };
  });
}

/** After the import, because one that posted is no longer pending then. */
async function clearVanished(db: Db, connectionId: string, { runId, seen }: Handover) {
  const run = db.select().from(syncRuns).where(eq(syncRuns.id, runId)).get();
  if (!run || seen.length === 0) return;
  const day = toIsoDate(new Date(run.startedAt));
  const { removedIds, names, asked } = noteVanished(db, connectionId, seen, day);
  if (asked > 0) {
    const [those, them] =
      asked === 1 ? ['a pending transaction', 'it'] : [`${asked} pending transactions`, 'them'];
    const message = `Your bank no longer has ${those} that you have worked on. Say above whether to keep ${them}.`;
    addProblem(db, runId, { code: 'notice', message });
  }
  if (removedIds.length === 0) return;
  countImported(db, connectionId, runId, { added: 0, matched: 0, removed: names.length });
  const message = `Removed, because your bank no longer has ${names.length === 1 ? 'it' : 'them'} as pending: ${sayNames(names)}.`;
  addProblem(db, runId, { code: 'notice', message });
  await emit('transactions.changed', { db, transactionIds: removedIds, source: 'sync' });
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
function correctRows(
  db: Db,
  connectionId: string,
  { parsed, routes, idSource }: Handover,
  reviewed: ReviewedRow[],
) {
  const connection = findConnection(db, connectionId);
  const { handedOver, importedOtherwise } = stateOf(connection);
  const accountOf = new Map(routes.map(({ key, accountId }) => [key, accountId]));
  // With nothing alike but the id, the import adds it as another purchase by itself.
  const isAdded = new Set(
    reviewed.flatMap(({ row, action }) => (action === 'add' ? [row.externalId] : [])),
  );
  const once = [...Map.groupBy(parsed.rows, ({ externalId }) => externalId).values()].flatMap(
    (same) => (same.length === 1 ? same : []),
  );
  const changedRows = once.flatMap((row) => {
    if (isAdded.has(row.externalId)) return [];
    const sent = only(handedOver[row.accountKey]?.filter((one) => isSameId(one, row)) ?? []);
    const was = sent && asHere(connection, row.accountKey, sent);
    if (!was || (was.amount === row.amount && was.date === row.date)) return [];
    // One that posts is matched by the import, with all that changed.
    return was.pending === row.pending ? [{ row, was }] : [];
  });
  const wanted: { id: string; changes: TransactionChanges }[] = [];
  const correctedRows: Transaction[] = [];
  let leftOut = 0;
  let renamed = 0;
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
    if (!found || hasOtherCurrency(db, found, row.accountKey)) continue;
    const { id, accountId, amount, date } = found;
    // From before the owner changed how amounts are read, and it stays as it was read then. One that
    // posted since, or that the owner turned round, is as the others.
    const isOtherwise =
      amount !== was.amount &&
      importedOtherwise[row.accountKey]?.includes(found.importBatchId ?? '');
    const [before, after] = [was.amount, row.amount].map((one) => signed(one, isOtherwise));
    if (before === undefined || after === undefined) continue;
    if (amount === after || before === after) continue;
    const isWhole = amount === before && !readLinked(db, [id]).has(id) && !hasParts(db, id);
    if (!isWhole) {
      leftOut += 1;
      if (row.pending && amount !== before) noteContent(db, id, { ...row, accountId });
    }
    // With another text too, the bank may have used the id again for something else.
    else if (row.description !== was.description) renamed += 1;
    else {
      const moves = date === was.date && row.date !== was.date;
      const changes = { amount: after, ...(moves && { date: row.date }) };
      correctedRows.push(found);
      wanted.push({ id, changes: { ...changes, ...printOf(db, found, changes) } });
    }
  }
  const notes: string[] = [];
  if (correctedRows.length > 0) {
    const isOne = correctedRows.length === 1;
    notes.push(
      `Your bank corrected the amount of ${sayNames(namesOf(db, correctedRows))}. ${isOne ? 'It has' : 'They have'} the new amount here too, and ${isOne ? 'keeps' : 'keep'} it when you undo the import of this sync.`,
    );
  }
  if (renamed > 0) {
    const isOne = renamed === 1;
    notes.push(
      `Your bank changed both the amount and the text of ${isOne ? 'a transaction' : `${renamed} transactions`}. ${isOne ? 'It' : 'They'} may stand for another purchase now, so nothing was changed here. Check ${isOne ? 'it' : 'them'} at your bank.`,
    );
  }
  return { changed: updateEach(db, wanted, 'import'), leftOut, notes };
}

/**
 * The import gives a pending transaction the amount of the row that posts for it. When the owner had
 * given it another one, the bank only has a say if it changed its own since. The sync says so either way.
 */
function settleAmounts(
  db: Db,
  connectionId: string,
  { routes }: Handover,
  reviewed: ReviewedRow[],
): { changed: string[]; notes: string[] } {
  const connection = findConnection(db, connectionId);
  const { handedOver, importedOtherwise } = stateOf(connection);
  const linkOf = new Map(routes.map(({ key, accountId }) => [accountId, key]));
  const notes: string[] = [];
  const kept: { id: string; changes: TransactionChanges }[] = [];
  for (const { row, verdict, action } of reviewed) {
    const existing = verdict?.existing;
    if (action !== 'match' || !existing?.pending || row.pending) continue;
    const { accountId, amount, clearedAt } = row;
    if (!accountId || amount === null || existing.amount === amount) continue;
    const found = db.select().from(transactions).where(eq(transactions.id, existing.id)).get();
    if (!found) continue;
    const ids = new Set(existing.externalIds.map((id) => id.slice(id.indexOf('|') + 1)));
    const linkId = linkOf.get(accountId) ?? '';
    const last = handedOver[linkId]?.findLast(
      ({ externalId, pending }) => pending && ids.has(externalId),
    );
    const was = last && asHere(connection, linkId, last);
    const sent = was?.amount;
    // After some days only the content that the import stored tells what the bank sent.
    const contents = new Set(existing.fingerprints.map(keyOf));
    // `correctRows` noted the content of an amount that came after that of the owner.
    const posted = { ...found, amount, description: found.originalDescription };
    const asPosted = contentKey(was ? { ...was, accountId, amount } : posted);
    const isLater = contents.has(asPosted) && keyOf(found.fingerprint ?? '') !== asPosted;
    const wasSent = (amount: number) =>
      sent === undefined
        ? contents.has(contentKey({ ...found, amount, description: found.originalDescription }))
        : sent === amount;
    const [name] = namesOf(db, [found]);
    const isOtherwise = importedOtherwise[linkId]?.includes(found.importBatchId ?? '');
    if (isOtherwise && (existing.amount === -amount || wasSent(-existing.amount))) {
      noteTurned(db, connectionId, linkId, found);
      notes.push(`Your bank posted ${name}. Its amount is read the way you chose since.`);
      continue;
    }
    if (wasSent(existing.amount)) continue;
    if (wasSent(amount) && !isLater) {
      // One that is no longer pending keeps its amount in the import.
      kept.push({ id: existing.id, changes: { status: 'cleared', clearedAt } });
      notes.push(
        `Your bank posted ${name} with the amount it had while pending. You had given it another one, and yours stays.`,
      );
    } else {
      notes.push(
        `Your bank posted ${name} with a new amount. It takes the place of the one you had given it.`,
      );
    }
  }
  return { changed: updateEach(db, kept, 'import'), notes };
}

const sayNames = (names: string[]) => {
  const more = names.length - NAMES_SAID;
  return `${names.slice(0, NAMES_SAID).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
};

/**
 * The import knows a transaction by its content, too. Without the new one, it would look as if the owner
 * had changed the amount, and undoing the import would ask about it. The old one is kept beside it.
 */
function printOf(
  db: Db,
  was: Transaction,
  changes: Pick<Transaction, 'amount'> & Partial<Transaction>,
) {
  const { fingerprint, id: transactionId, accountId } = was;
  const keyFor = (row: Transaction) => contentKey({ ...row, description: row.originalDescription });
  // Otherwise the owner did change it, for example its day.
  if (!fingerprint || keyOf(fingerprint) !== keyFor(was)) return {};
  const known = transactionExternalIds;
  const old = { accountId, source: contentSource, externalId: fingerprint, transactionId };
  db.insert(known).values(old).onConflictDoNothing().run();
  return { fingerprint: nextPrint(db, keyFor({ ...was, ...changes })) };
}

/** Has a transaction known by the content of a row, too. */
function noteContent(
  db: Db,
  transactionId: string,
  row: Pick<SyncRow, 'date' | 'amount' | 'description'> & { accountId: string },
) {
  const { accountId } = row;
  const externalId = nextPrint(db, contentKey(row));
  db.insert(transactionExternalIds)
    .values({ accountId, source: contentSource, externalId, transactionId })
    .onConflictDoNothing()
    .run();
}

/**
 * The import leaves one alone that it knows by its content, and does not note its id. After a move to
 * another host that is so for all that both sent. Without the id of the new one, the next purchase with
 * the same amount would be taken for it, some days later, and never be added.
 */
function noteIds(db: Db, reviewed: ReviewedRow[], source: string) {
  for (const { row, verdict, proposal } of reviewed) {
    const { accountId, externalId } = row;
    const { existing, tombstone } = verdict ?? {};
    // The same for one that the owner deleted: the next equal purchase would be left out as deleted.
    const isIt = proposal === 'duplicate' || (proposal === 'deleted' && !verdict?.isOther);
    if (!isIt || !accountId || !externalId) continue;
    // Also when it is gone for good.
    if (tombstone && tombstone.externalIds.length === 0) {
      saveTombstones(db, [{ rowId: tombstone.id, accountId, source, externalId }]);
    }
    if (!existing || existing.externalIds.length > 0) continue;
    db.insert(transactionExternalIds)
      .values({ accountId, source, externalId, transactionId: existing.id })
      .onConflictDoNothing()
      .run();
  }
}

/**
 * The import leaves one alone that posts with another amount when it is split or linked. It keeps its
 * amount, but it is no longer pending: otherwise the next purchase at the same shop would be taken for
 * it, and never be added. One that the owner deleted stays deleted when it posts under its own id, and
 * is over then, too: they are not asked about a later purchase.
 */
function postBlocked(db: Db, reviewed: ReviewedRow[], source: string): string[] {
  const blocked = reviewed.flatMap(({ row, verdict, proposal, action }) => {
    const existing = verdict?.existing;
    if (!existing?.pending || row.pending) return [];
    const isBlocked = proposal === 'match' && action === 'skip';
    // Of one in another currency not even a deleted one changes.
    if (verdict?.inOtherCurrency) return [];
    const isOwn = existing.externalIds.includes(`${row.accountId}|${row.externalId}`);
    return isBlocked || (existing.deleted && isOwn) ? [{ row, id: existing.id }] : [];
  });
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
