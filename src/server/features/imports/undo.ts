import { isDeepStrictEqual } from 'node:util';
import { and, eq, gt, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  accountBalanceAnchors as anchors,
  attachments,
  categories,
  importBatches,
  importProfiles,
  importTombstones,
  payees,
  tags,
  transactionExternalIds,
  transactions,
  transactionTags,
} from '../../../db/schema/index.ts';
import type { UndoPlan } from '../../../shared/imports.ts';
import { saveAnchor } from '../../lib/anchors.ts';
import { fail } from '../../lib/errors.ts';
import { emit } from '../../lib/hooks.ts';
import { inIds } from '../../lib/in-ids.ts';
import { type TransactionChanges, updateEach } from '../../lib/transactions.ts';
import { readUsage } from '../../lib/usage.ts';
import { readTransfers, rememberLinks } from '../transactions/links.ts';
import { type BatchChanges, giveKey, inGroups, usual } from './commit.ts';
import { contentKey, keyOf } from './dedupe.ts';
import { contentSource } from './known.ts';
import { findBatch } from './service.ts';

type Batch = typeof importBatches.$inferSelect;
type Row = typeof transactions.$inferSelect;

const { id } = transactions;
const hasParts = sql`exists (select 1 from ${transactions} as part where part.parent_id = ${id})`;
const hasFile = sql`exists (select 1 from ${attachments} where ${attachments.transactionId} = ${id})`;

const idsOf = (db: Db, where: SQL | undefined) =>
  new Set(
    db
      .select({ id })
      .from(transactions)
      .where(where)
      .all()
      .map((row) => row.id),
  );

/** What the batch added, and which of it the owner has worked on since. */
function readAdded(db: Db, batch: Batch) {
  const isOfBatch = eq(transactions.importBatchId, batch.id);
  const rows = db.select().from(transactions).where(isOfBatch).all();
  const hasMore = idsOf(db, and(isOfBatch, or(hasParts, hasFile)));
  const links = readTransfers(
    db,
    rows.map((row) => row.id),
  );
  const given = new Map((batch.changes as BatchChanges).given.map((row) => [row.id, row]));
  const isEdited = (row: Row) => {
    const { status, clearedAt, checkNumber } = given.get(row.id) ?? usual;
    return (
      hasMore.has(row.id) ||
      links.has(row.id) ||
      row.flag !== null ||
      row.planSection !== null ||
      row.status !== status ||
      row.clearedAt !== clearedAt ||
      row.checkNumber !== checkNumber ||
      // Marking everything as reviewed is no work that would be lost.
      row.manualFields.some((field) => field !== 'reviewed') ||
      keyOf(row.fingerprint ?? '') !== contentKey({ ...row, description: row.originalDescription })
    );
  };
  const live = rows.filter((row) => row.deletedAt === null);
  return {
    rows,
    deleted: rows.filter((row) => row.deletedAt !== null),
    edited: live.filter(isEdited),
    untouched: live.filter((row) => !isEdited(row)),
  };
}
type Added = ReturnType<typeof readAdded>;

/**
 * Later imports that build on this one: they changed a transaction that this one added or changed,
 * or gave the balance of the same day. The balance from before is only right once theirs is gone.
 */
function findLater(db: Db, batch: Batch, ids: Set<string>): UndoPlan['blockedBy'] {
  const dayOf = (balance: { accountId: string; date: string }) =>
    `${balance.accountId}|${balance.date}`;
  const days = new Set((batch.changes as BatchChanges).balances.map(dayOf));
  return db
    .select()
    .from(importBatches)
    .where(
      and(
        eq(importBatches.status, 'committed'),
        gt(importBatches.committedAt, batch.committedAt ?? ''),
      ),
    )
    .orderBy(importBatches.committedAt)
    .all()
    .filter(({ changes }) => {
      const { matched, restored, balances } = changes as BatchChanges;
      return (
        [...matched, ...restored].some((row) => ids.has(row.id)) ||
        balances.some((balance) => days.has(dayOf(balance)))
      );
    })
    .map(({ id, fileName, committedAt }) => ({ id, fileName, committedAt }));
}

function examine(db: Db, batch: Batch): { plan: UndoPlan; added: Added } {
  if (batch.status !== 'committed') {
    fail(422, 'This import is not in place, so there is nothing to undo', {
      code: 'not_committed',
    });
  }
  const { matched, restored, balances } = batch.changes as BatchChanges;
  const added = readAdded(db, batch);
  const own = new Set([...added.rows, ...matched, ...restored].map((row) => row.id));
  const plan = {
    removed: added.untouched.length,
    edited: added.edited.length,
    restored: matched.length,
    deletedAgain: restored.length,
    balances: balances.length,
    blockedBy: findLater(db, batch, own),
  };
  return { plan, added };
}

export const planUndo = (db: Db, batch: Batch): UndoPlan => examine(db, batch).plan;

/**
 * Takes an import back: what it added goes, and what it matched gets its earlier values back, except
 * where they were changed again since. Added transactions that the owner has worked on need a
 * decision. Rows the owner had deleted are remembered, so that the next import leaves them out.
 */
export async function undoBatch(db: Db, batchId: string, editedToo?: 'keep' | 'remove') {
  const { transactionIds, source } = db.transaction((tx) => {
    const batch = findBatch(tx, batchId);
    const { plan, added } = examine(tx, batch);
    if (plan.blockedBy.length > 0) {
      fail(409, 'A later import builds on this one. Undo that one first.', {
        ...{ code: 'later_import', details: plan.blockedBy },
      });
    }
    if (plan.edited > 0 && !editedToo) {
      fail(409, `You have changed ${plan.edited} of these transactions since`, {
        ...{ code: 'edited_since', details: plan },
      });
    }
    return {
      transactionIds: takeBack(tx, batch, added, editedToo === 'remove'),
      source: batch.source === 'sync' ? ('sync' as const) : ('import' as const),
    };
  });
  if (transactionIds.length > 0) {
    await emit('transactions.changed', { db, transactionIds, source });
  }
}

function takeBack(
  db: Db,
  batch: Batch,
  { deleted, edited, untouched }: Added,
  withEdited: boolean,
): string[] {
  const changes = batch.changes as BatchChanges;
  const removed = [...untouched, ...deleted, ...(withEdited ? edited : [])].map((row) => row.id);
  bury(db, deleted, changes);
  const leftovers = readLeftovers(db, removed, changes);
  db.delete(transactions).where(inIds(transactions.id, removed)).run();
  const known = transactionExternalIds;
  const given = changes.externalIds.map((row) => [row.accountId, row.source, row.externalId]);
  db.delete(known)
    .where(
      sql`(${known.accountId}, ${known.source}, ${known.externalId}) in (select value ->> 0, value ->> 1, value ->> 2 from json_each(${JSON.stringify(given)}))`,
    )
    .run();
  restoreRows(db, changes.matched);

  const isBack = inIds(
    transactions.id,
    changes.restored.map((row) => row.id),
  );
  const live = idsOf(db, and(isBack, isNull(transactions.deletedAt)));
  const deletedAgain = changes.restored.filter((row) => live.has(row.id));
  rememberLinks(
    db,
    deletedAgain.map((row) => row.id),
  );
  updateEach(db, new Map(deletedAgain.map(({ id, deletedAt }) => [id, { deletedAt }])), 'import');
  const accountIds = new Set(
    db
      .select({ id: accounts.id })
      .from(accounts)
      .all()
      .map((account) => account.id),
  );
  inGroups(
    changes.tombstones.filter(({ accountId }) => accountIds.has(accountId)),
    (some) => db.insert(importTombstones).values(some).onConflictDoNothing().run(),
  );

  for (const { accountId, date, balance, before } of changes.balances) {
    const isDay = and(eq(anchors.accountId, accountId), eq(anchors.date, date));
    const now = db.select().from(anchors).where(isDay).get();
    if (now?.balance !== balance || now.includesPending) continue;
    if (before) saveAnchor(db, { accountId, date, ...before });
    else db.delete(anchors).where(isDay).run();
  }
  if (changes.profile) restoreProfile(db, changes.profile);
  removeUnused(db, changes.created, batch.committedAt ?? '');
  for (const { created, committedAt } of leftovers) removeUnused(db, created, committedAt ?? '');
  db.update(importBatches)
    .set({ status: 'undone', undoneAt: new Date().toISOString() })
    .where(eq(importBatches.id, batch.id))
    .run();
  followOthers(db, changes);
  const touched = [...changes.matched, ...changes.restored].map((row) => row.id);
  return [...new Set([...removed, ...touched])];
}

/**
 * Only imports say how far an account is imported and which numbers it has. So both follow from the
 * imports that are still in place, whatever the order they are undone in.
 */
function followOthers(db: Db, { reached, keys }: BatchChanges) {
  const listOf = <T>(name: 'reached' | 'keys') =>
    sql`json_extract(${importBatches.changes}, ${`$.${name}`})`.mapWith((text: string): T[] =>
      JSON.parse(text),
    );
  const others = db
    .select({
      reached: listOf<BatchChanges['reached'][number]>('reached'),
      keys: listOf<BatchChanges['keys'][number]>('keys'),
    })
    .from(importBatches)
    .where(eq(importBatches.status, 'committed'))
    .orderBy(importBatches.committedAt)
    .all();
  for (const { accountId } of reached) {
    const days = others.flatMap((other) =>
      other.reached.filter((own) => own.accountId === accountId).map(({ date }) => date),
    );
    db.update(accounts)
      .set({ importedThrough: days.sort().at(-1) ?? null })
      .where(eq(accounts.id, accountId))
      .run();
  }
  for (const { key, accountId } of keys) {
    const all = db.select().from(accounts).all();
    const own = all.find((account) => account.id === accountId);
    // It went to another account since, by an import that is still in place.
    if (!own?.importKeys.includes(key)) continue;
    const isAlike = (id: string) =>
      all.some((account) => account.id === id && account.currency === own.currency);
    const last = others
      .flatMap((other) => other.keys)
      .findLast((other) => other.key === key && isAlike(other.accountId));
    if (last) giveKey(db, key, last.accountId);
    else {
      const importKeys = own.importKeys.filter((known) => known !== key);
      db.update(accounts).set({ importKeys }).where(eq(accounts.id, accountId)).run();
    }
  }
}

/**
 * Remembers what the owner deleted, before what an import knows it by goes: added rows that go for
 * good, and matched ones that lose what this import gave them.
 */
function bury(db: Db, deleted: Row[], { matched, externalIds }: BatchChanges) {
  const matchedIds = matched.map((row) => row.id);
  const isGone = and(inIds(transactions.id, matchedIds), isNotNull(transactions.deletedAt));
  const alsoDeleted = db.select().from(transactions).where(isGone).all();
  const after = new Map(matched.map((row) => [row.id, row.after]));

  const known = transactionExternalIds;
  const ids = deleted.map((row) => row.id);
  const isKnown = inIds(known.transactionId, ids);
  const stored = db.select().from(known).where(isKnown).orderBy(known.createdAt).all();
  const byRow = Map.groupBy([...stored, ...externalIds], ({ transactionId }) => transactionId);

  const tombstones = [
    ...deleted.map((row) => ({ row, fingerprint: row.fingerprint })),
    ...alsoDeleted.map((row) => {
      const isGiven = after.get(row.id)?.fingerprint === row.fingerprint;
      return { row, fingerprint: isGiven ? row.fingerprint : null };
    }),
  ].flatMap(({ row, fingerprint }) => {
    const own = byRow.get(row.id) ?? [];
    const [content, bankIds] = [
      own.filter(({ source }) => source === contentSource),
      own.filter(({ source }) => source !== contentSource),
    ];
    const prints = [
      ...(fingerprint ? [fingerprint] : []),
      ...content.map(({ externalId }) => externalId),
    ];
    // One for each time the bank reported it, with all that says so. As two, one deleted row would
    // hide two equal purchases.
    return Array.from({ length: Math.max(prints.length, bankIds.length) }, (_, index) => {
      const { accountId = row.accountId, source, externalId } = bankIds[index] ?? {};
      return { accountId, source, externalId, fingerprint: prints[index] };
    });
  });
  inGroups(tombstones, (some) => db.insert(importTombstones).values(some).run());
}

/** Fields that come back through the write helper, which sees to all that follows from them. */
const plainFields = [
  ...(['date', 'amount', 'payeeId', 'categoryId', 'notes', 'checkNumber'] as const),
  ...(['originalDescription', 'fingerprint'] as const),
];

/** Puts back the values that are still those the import gave. */
function restoreRows(db: Db, matched: BatchChanges['matched']) {
  const ids = matched.map((row) => row.id);
  const isOne = inIds(transactions.id, ids);
  const rows = new Map(
    db
      .select()
      .from(transactions)
      .where(isOne)
      .all()
      .map((row) => [row.id, row]),
  );
  const linked = readTransfers(db, ids);
  const split = idsOf(db, and(isOne, hasParts));
  const changes = new Map<string, TransactionChanges>();
  const uncategorised: string[] = [];
  const clearing: { id: string; values: Pick<Row, 'status' | 'clearedAt'> }[] = [];
  for (const { id, before, after } of matched) {
    const row = rows.get(id);
    if (!row) continue;
    const isSame = (field: keyof Row) => !(field in after) || row[field] === after[field];
    const fields = plainFields.filter((field) => field in after && isSame(field));
    // By now the parts add up to the amount, and the other side of a transfer has the same one and
    // the same day.
    const kept = new Set<string>([
      ...(linked.has(id) || split.has(id) ? ['amount'] : []),
      ...(linked.has(id) ? ['date'] : []),
      // Someone chose it again.
      ...(isSame('categorySource') ? [] : ['categoryId']),
    ]);
    const back = fields.filter((field) => !kept.has(field));
    changes.set(id, Object.fromEntries(back.map((field) => [field, before[field] ?? null])));
    if (back.includes('categoryId')) uncategorised.push(id);
    // The status and the day it cleared only make sense together.
    if (('status' in after || 'clearedAt' in after) && isSame('status') && isSame('clearedAt')) {
      const { status, clearedAt } = { ...row, ...before };
      clearing.push({ id, values: { status, clearedAt } });
    }
  }
  updateEach(db, changes, 'import', { keepProvenance: true });
  // Two things the helper is there to prevent, so they do not go through it. It keeps the day a row
  // cleared when the row goes back to pending, and here that day has to be as it was. And it lets
  // nobody say who chose a category: the import only filled in empty ones, so now nobody did.
  for (const { id, values } of clearing) {
    db.update(transactions).set(values).where(eq(transactions.id, id)).run();
  }
  db.update(transactions)
    .set({ categorySource: null })
    .where(and(inIds(transactions.id, uncategorised), isNull(transactions.categoryId)))
    .run();
}

/** A wrong mapping is a good reason to undo, so the next file must not be read with it unasked. */
function restoreProfile(db: Db, { id, saved, before }: NonNullable<BatchChanges['profile']>) {
  const isIt = eq(importProfiles.id, id);
  const now = db.select().from(importProfiles).where(isIt).get();
  if (!now || !isDeepStrictEqual([now.mapping, now.answers], [saved.mapping, saved.answers]))
    return;
  if (before) db.update(importProfiles).set(before).where(isIt).run();
  else db.delete(importProfiles).where(isIt).run();
}

/**
 * Records that an import added which was undone before this one. They stayed because rows of this one
 * had them, so they go when nothing else has them either.
 */
function readLeftovers(db: Db, removed: string[], { matched }: BatchChanges) {
  const isRemoved = inIds(transactions.id, removed);
  const rows = db
    .select({ payeeId: transactions.payeeId, categoryId: transactions.categoryId })
    .from(transactions)
    .where(or(isRemoved, inIds(transactions.parentId, removed)))
    .all();
  const parents = new Map(
    db
      .select()
      .from(categories)
      .all()
      .map(({ id, parentId }) => [id, parentId]),
  );
  const used = new Set<string>();
  for (const { payeeId, categoryId } of [...rows, ...matched.map((row) => row.after)]) {
    if (payeeId) used.add(payeeId);
    for (let id = categoryId; id && !used.has(id); id = parents.get(id)) used.add(id);
  }
  const isTagged = inIds(transactionTags.transactionId, removed);
  for (const { tagId } of db.select().from(transactionTags).where(isTagged).all()) used.add(tagId);

  const created = sql`json_extract(${importBatches.changes}, '$.created')`.mapWith(
    (text: string): BatchChanges['created'] => JSON.parse(text),
  );
  const isUsed = (id: string) => used.has(id);
  return db
    .select({ created, committedAt: importBatches.committedAt })
    .from(importBatches)
    .where(eq(importBatches.status, 'undone'))
    .all()
    .map(({ created: { payees, categories, tags }, committedAt }) => ({
      created: {
        payees: payees.filter(isUsed),
        categories: categories.filter(isUsed),
        tags: tags.filter(isUsed),
      },
      committedAt,
    }));
}

/** Deletes the payees, categories and tags that the import added and nothing uses now. */
function removeUnused(db: Db, created: BatchChanges['created'], createdAt: string) {
  const remove = (
    kind: Parameters<typeof readUsage>[1],
    table: typeof payees | typeof categories | typeof tags,
    ids: string[],
  ) => {
    for (const id of ids) {
      // After a merge, the list can have the id of a record that the import did not add.
      const isIt = and(eq(table.id, id), eq(table.createdAt, createdAt));
      if (Object.values(readUsage(db, kind, id)).some((count) => count > 0)) continue;
      try {
        db.delete(table).where(isIt).run();
      } catch (error) {
        // The database refuses when a deleted transaction or a sub-category has it. Then it stays.
        if (!String((error as Error).cause ?? error).includes('FOREIGN KEY')) throw error;
      }
    }
  };
  remove('payee', payees, created.payees);
  // The deepest level was added last.
  remove('category', categories, created.categories.toReversed());
  remove('tag', tags, created.tags);
}
