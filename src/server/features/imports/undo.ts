import { createHash } from 'node:crypto';
import { and, eq, gt, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  accountBalanceAnchors as anchors,
  attachments,
  categories,
  importBatches,
  importTombstones,
  payeeAliases,
  payees,
  tags,
  transactionExternalIds,
  transactions,
  transactionTags,
} from '../../../db/schema/index.ts';
import { setAsideBy } from '../../../shared/goals.ts';
import type { ImportUndo, UndoPlan } from '../../../shared/imports.ts';
import { exclusionFields, type ManualField } from '../../../shared/lists.ts';
import { saveAnchor } from '../../lib/anchors.ts';
import { fail } from '../../lib/errors.ts';
import { entriesNaming } from '../../lib/goals.ts';
import { emit } from '../../lib/hooks.ts';
import { inIds } from '../../lib/in-ids.ts';
import { type OwnChanges, updateEach } from '../../lib/transactions.ts';
import { usedRecords } from '../../lib/usage.ts';
import { contentsAttachedTo, deleteUnused } from '../attachments/storage.ts';
import { linksToLose } from '../recurring/settle.ts';
import { refundsNaming } from '../refunds/read.ts';
import { readLinked, readTransfers, rememberLinks, withParts } from '../transactions/links.ts';
import { type BatchChanges, giveKey, usual } from './commit.ts';
import { contentKey, keyOf } from './dedupe.ts';
import { removedRow } from './known.ts';
import { findBatch, planRelearning, readLessons, relearnProfile } from './service.ts';
import { readAccountIds, readKnownIds, saveTombstones, tombstonesOf } from './tombstones.ts';
import { readWork } from './work.ts';

type Batch = typeof importBatches.$inferSelect;
type Row = typeof transactions.$inferSelect;
type Balance = BatchChanges['balances'][number];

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
  const ids = rows.map((row) => row.id);
  const isDeleted = new Set(rows.flatMap((row) => (row.deletedAt === null ? [] : row.id)));
  // What the owner made of a deleted one is there again once that is restored. So the other side of its
  // transfer counts as linked too, or the link would go with that.
  const kept = readTransfers(db, withParts(db, [...isDeleted]), { withDeleted: true });
  const links = new Set([
    ...readLinked(db, ids),
    ...readLinked(db, [...isDeleted], { withDeleted: true }),
    ...[...kept.values()].map(({ transactionId }) => transactionId),
  ]);
  const named = new Set([
    ...[...entriesNaming(db, ids).keys(), ...refundsNaming(db, ids).keys()],
    ...linksToLose(db, ids).keys(),
  ]);
  const given = new Map((batch.changes as BatchChanges).given.map((row) => [row.id, row]));
  const made = new Map((batch.changes as BatchChanges).made?.map(({ id, work }) => [id, work]));
  const vanished = new Map(
    (batch.changes as BatchChanges).vanished?.map((row) => [row.id, row.fingerprint]),
  );
  const madeIds = [...made.keys()];
  const work = new Map([
    ...readWork(
      db,
      madeIds.filter((one) => !isDeleted.has(one)),
    ),
    ...readWork(
      db,
      madeIds.filter((one) => isDeleted.has(one)),
      { asRestored: true },
    ),
  ]);
  /** A sync takes it from a pending row that it deletes, as the bank no longer has that. */
  const printOf = ({ id, fingerprint }: Row) =>
    fingerprint ?? (isDeleted.has(id) ? vanished.get(id) : null) ?? '';
  const isEdited = (row: Row) => {
    // One that came with parts, a flag or a transfer is as it was added, or it is not.
    if (made.has(row.id)) return named.has(row.id) || work.get(row.id) !== made.get(row.id);
    const { status, clearedAt, checkNumber } = given.get(row.id) ?? usual;
    return (
      hasMore.has(row.id) ||
      links.has(row.id) ||
      named.has(row.id) ||
      row.flag !== null ||
      row.planSection !== null ||
      row.status !== status ||
      row.clearedAt !== clearedAt ||
      row.checkNumber !== checkNumber ||
      // Marking everything as reviewed is no work that would be lost.
      row.manualFields.some((field) => field !== 'reviewed') ||
      keyOf(printOf(row)) !== contentKey({ ...row, description: row.originalDescription })
    );
  };
  const edited = rows.filter(isEdited);
  const isWork = new Set(edited);
  const others = rows.filter((row) => !isWork.has(row));
  return {
    ...{ rows, edited },
    deleted: others.filter((row) => row.deletedAt !== null),
    untouched: others.filter((row) => row.deletedAt === null),
  };
}
type Added = ReturnType<typeof readAdded>;

/** The rows that the batch brought back and that are still here, and whether they are as they were. */
function readRestored(db: Db, { restored }: BatchChanges) {
  const ids = restored.map((row) => row.id);
  const live = idsOf(db, and(inIds(id, ids), isNull(transactions.deletedAt)));
  const work = readWork(db, ids);
  const here = restored.filter((row) => live.has(row.id));
  return {
    edited: here.filter((row) => work.get(row.id) !== row.work),
    untouched: here.filter((row) => work.get(row.id) === row.work),
  };
}
type Restored = ReturnType<typeof readRestored>;

const dayOf = (balance: { accountId: string; date: string }) =>
  `${balance.accountId}|${balance.date}`;

/**
 * The days that still have the balance of this import, each with what was known before it. One that a
 * sync or the owner gave since is not of this import, also when it says the same.
 */
function readInForce(db: Db, batch: Batch): Pick<Balance, 'accountId' | 'date' | 'before'>[] {
  const source = batch.source === 'sync' ? 'sync' : 'import';
  const days = Map.groupBy((batch.changes as BatchChanges).balances, dayOf);
  // Two statements can have had one for the same day: the last one counts, and the first knows what
  // was there before.
  return [...days.values()].flatMap((given) => {
    const [first, last] = [given[0], given.at(-1)];
    if (!first || !last) return [];
    const { accountId, date, before } = first;
    const isDay = and(eq(anchors.accountId, accountId), eq(anchors.date, date));
    const now = db.select().from(anchors).where(isDay).get();
    const isOwn = now?.balance === last.balance && now.source === source;
    return isOwn ? [{ accountId, date, before }] : [];
  });
}

/**
 * Later imports that build on this one: they changed a transaction that this one added or changed,
 * or gave the balance of the same day. The balance from before is only right once theirs is gone.
 */
function findLater(db: Db, batch: Batch, ids: Set<string>): UndoPlan['blockedBy'] {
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

function examine(db: Db, batch: Batch) {
  if (batch.status !== 'committed') {
    fail(422, 'This import is not in place, so there is nothing to undo', {
      code: 'not_committed',
    });
  }
  const { matched, restored, profile } = batch.changes as BatchChanges;
  const added = readAdded(db, batch);
  const back = readRestored(db, batch.changes as BatchChanges);
  const balances = readInForce(db, batch);
  const edited = [...added.edited, ...back.edited].map((row) => row.id);
  const work = [...readWork(db, edited)].sort(([a], [b]) => (a < b ? -1 : 1));
  const entries = [...entriesNaming(db, edited).values()].flat();
  const withdrawals = entries.filter((entry) => setAsideBy(entry) < 0).length;
  // One that was brought back goes on remembering its link.
  const payments = [
    ...linksToLose(
      db,
      added.edited.map((row) => row.id),
    ),
  ].sort(([a], [b]) => (a < b ? -1 : 1));
  const own = new Set([...added.rows, ...matched, ...restored].map((row) => row.id));
  const plan: UndoPlan = {
    removed: added.untouched.length + added.deleted.length,
    edited: edited.length,
    editedPlan: createHash('sha256')
      .update(JSON.stringify([work, payments]))
      .digest('hex'),
    goalEntries: { withdrawals, contributions: entries.length - withdrawals },
    refunds: [...refundsNaming(db, edited).values()].flat().length,
    payments: payments.length,
    restored: matched.length,
    deletedAgain: back.untouched.length,
    balances: balances.length,
    way: profile && planRelearning(db, profile.id, batch.id),
    blockedBy: findLater(db, batch, own),
  };
  return { plan, added, back, balances };
}

export const planUndo = (db: Db, batch: Batch): UndoPlan => examine(db, batch).plan;

/**
 * Takes an import back: what it added goes, and what it matched gets its earlier values back, except
 * where they were changed again since. Transactions that it added or brought back and that the owner
 * has worked on need a decision, which is about them as the owner saw them. Rows the owner had
 * deleted are remembered, so that the next import leaves them out.
 */
export async function undoBatch(db: Db, batchId: string, choice: ImportUndo = {}): Promise<void> {
  const files = contentsAttachedTo(db, eq(transactions.importBatchId, batchId));
  const { transactionIds, source } = db.transaction((tx) => {
    const batch = findBatch(tx, batchId);
    const { plan, added, back, balances } = examine(tx, batch);
    if (plan.blockedBy.length > 0) {
      fail(409, 'A later import builds on this one. Undo that one first.', {
        ...{ code: 'later_import', details: plan.blockedBy },
      });
    }
    const [isChosen, wantsRemoved] = [
      'edited' in choice && choice.expect === plan.editedPlan,
      'edited' in choice && choice.edited === 'remove',
    ];
    if (plan.edited > 0 && !isChosen) {
      fail(409, `You have changed ${plan.edited} of these transactions since`, {
        ...{ code: 'edited_since', details: plan },
      });
    }
    return {
      transactionIds: takeBack(tx, batch, added, back, balances, wantsRemoved),
      source: batch.source === 'sync' ? ('sync' as const) : ('import' as const),
    };
  });
  deleteUnused(db, files);
  if (transactionIds.length > 0) {
    await emit('transactions.changed', { db, transactionIds, source });
  }
}

function takeBack(
  db: Db,
  batch: Batch,
  { deleted, edited, untouched }: Added,
  back: Restored,
  balances: ReturnType<typeof readInForce>,
  withEdited: boolean,
): string[] {
  const changes = batch.changes as BatchChanges;
  const kept = withEdited ? 0 : edited.length + back.edited.length;
  const removed = [...untouched, ...deleted, ...(withEdited ? edited : [])].map((row) => row.id);
  const buried = withEdited ? [...deleted, ...edited.filter((row) => row.deletedAt)] : deleted;
  bury(db, buried, changes, new Set(withEdited ? [] : edited.map((row) => row.id)));
  const isBuried = new Set(buried.map((row) => row.id));
  const live = removed.filter((one) => !isBuried.has(one));
  passOn(db, live, changes);
  const leftovers = readLeftovers(db, removed, changes);
  db.delete(transactions).where(inIds(transactions.id, removed)).run();
  const known = transactionExternalIds;
  // Its transaction can be gone for good, and another one that was added for it since has the id now.
  const given = changes.externalIds.map((row) => [
    ...[row.accountId, row.source, row.externalId, row.transactionId],
  ]);
  db.delete(known)
    .where(
      sql`(${known.accountId}, ${known.source}, ${known.externalId}, ${known.transactionId}) in (select value ->> 0, value ->> 1, value ->> 2, value ->> 3 from json_each(${JSON.stringify(given)}))`,
    )
    .run();
  restoreRows(db, changes.matched);

  const deletedAgain = [...back.untouched, ...(withEdited ? back.edited : [])];
  rememberLinks(
    db,
    deletedAgain.map((row) => row.id),
  );
  updateEach(
    db,
    deletedAgain.map(({ id, deletedAt }) => ({ id, changes: { deletedAt } })),
    'import',
  );
  for (const { accountId, date, before } of balances) {
    const isDay = and(eq(anchors.accountId, accountId), eq(anchors.date, date));
    if (before) saveAnchor(db, { accountId, date, ...before });
    else db.delete(anchors).where(isDay).run();
  }
  removeUnused(db, changes.created, batch.committedAt ?? '');
  for (const { created, committedAt } of leftovers) removeUnused(db, created, committedAt ?? '');
  db.update(importBatches)
    .set({
      ...{ status: 'undone', undoneAt: new Date().toISOString() },
      changes: { ...changes, kept } satisfies BatchChanges,
    })
    .where(eq(importBatches.id, batch.id))
    .run();
  if (changes.profile) {
    const { id } = changes.profile;
    relearnProfile(db, id, readLessons(db, id));
  }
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
 * good, and matched ones that lose what this import gave them. A row that was gone before, and was
 * added again by this import, is one with what was known of it then, unless it stays.
 */
function bury(
  db: Db,
  deleted: Row[],
  { matched, externalIds, unburied }: BatchChanges,
  staying: Set<string>,
) {
  const matchedIds = matched.map((row) => row.id);
  const isGone = and(inIds(transactions.id, matchedIds), isNotNull(transactions.deletedAt));
  const alsoDeleted = db.select().from(transactions).where(isGone).all();
  const after = new Map(matched.map((row) => [row.id, row.after]));

  const accountIds = readAccountIds(db);
  const gone = new Set(deleted.map((row) => row.id));
  const heirs = findHeirs(
    db,
    unburied.map(({ transactionId }) => transactionId),
  );
  const earlier = unburied
    .filter(({ transactionId }) => !staying.has(transactionId))
    .flatMap(({ transactionId, tombstones }) => {
      const heir = heirs.get(transactionId);
      if (heir?.isHere) {
        handOver(db, heir.id, tombstones);
        return [];
      }
      const rowId = heir?.id ?? (gone.has(transactionId) ? transactionId : null);
      return tombstones.map((tombstone) => (rowId ? { ...tombstone, rowId } : tombstone));
    })
    .filter(({ accountId }) => accountIds.has(accountId));

  const tombstones = tombstonesOf(
    db,
    [
      ...deleted.map((row) => ({ row, fingerprint: row.fingerprint })),
      ...alsoDeleted.map((row) => {
        const isGiven = after.get(row.id)?.fingerprint === row.fingerprint;
        return { row, fingerprint: isGiven ? row.fingerprint : null };
      }),
    ],
    // A matched one stays in the bin with its own ids, and loses only what this import gave it.
    [...readKnownIds(db, [...gone]), ...externalIds],
  );
  saveTombstones(db, [...earlier, ...tombstones]);
}

/**
 * One that was restored from the bin can still have what an import that was undone meanwhile had known it
 * by. When it goes, that is of the purchase that it was added again for, and otherwise of none.
 */
function passOn(db: Db, live: string[], { unburied }: BatchChanges) {
  const isLive = new Set(live);
  for (const { transactionId, tombstones } of unburied) {
    const [first] = tombstones;
    if (!first || !isLive.has(transactionId)) continue;
    db.update(importTombstones)
      .set({ rowId: first.rowId ?? first.id })
      .where(eq(importTombstones.rowId, transactionId))
      .run();
  }
  db.delete(importTombstones).where(inIds(importTombstones.rowId, live)).run();
}

/**
 * Leaves what was known of a purchase to the import that added it last, whose undo then brings that
 * back with what it knows itself. It is all of one row, as that is one purchase.
 */
function handOver(
  db: Db,
  heirId: string,
  tombstones: BatchChanges['unburied'][number]['tombstones'],
) {
  const isAdded = sql`exists (select 1 from json_each(${importBatches.changes}, '$.unburied') where value ->> 'transactionId' = ${heirId})`;
  for (const { id, changes } of db.select().from(importBatches).where(isAdded).all()) {
    const { unburied, ...rest } = changes as BatchChanges;
    const next = unburied.map((one) => {
      const [own] = one.tombstones;
      if (one.transactionId !== heirId || !own) return one;
      const rowId = own.rowId ?? own.id;
      return {
        ...one,
        tombstones: [...one.tombstones, ...tombstones.map((earlier) => ({ ...earlier, rowId }))],
      };
    });
    db.update(importBatches)
      .set({ changes: { ...rest, unburied: next } satisfies BatchChanges })
      .where(eq(importBatches.id, id))
      .run();
  }
}

/**
 * For those of these that the owner deleted for good since: the transaction that stands for the same
 * purchase by now. That is one that a later import added again, or the last one that went. What was
 * known before has to go with it, because two would hide two purchases.
 */
function findHeirs(db: Db, ids: string[]): Map<string, { id: string; isHere: boolean }> {
  const here = idsOf(db, inIds(id, ids));
  const purged = ids.filter((one) => !here.has(one));
  if (purged.length === 0) return new Map();
  const heirOf = readHeirs(db, readUnburied(db));
  return new Map(purged.map((one) => [one, heirOf(one) ?? { id: one, isHere: false }]));
}

/** What each import noted of rows that it added for ones that were gone. */
function readUnburied(db: Db): BatchChanges['unburied'] {
  const unburied = sql`json_extract(${importBatches.changes}, '$.unburied')`.mapWith(
    (text: string): BatchChanges['unburied'] => JSON.parse(text),
  );
  return db
    .select({ unburied })
    .from(importBatches)
    .where(sql`json_array_length(${importBatches.changes}, '$.unburied') > 0`)
    .all()
    .flatMap((batch) => batch.unburied);
}

/**
 * Gives the transaction that stands by now for the purchase of one that an import added, which can be that
 * one. Undefined when nothing is left of any. `unburied` is what all the imports noted.
 */
export function readHeirs(db: Db, unburied: BatchChanges['unburied']) {
  const links = unburied.flatMap(({ transactionId, tombstones }) => {
    const before = new Set(tombstones.map(({ id, rowId }) => rowId ?? id));
    return [...before].map((from) => ({ from, to: transactionId }));
  });
  const next = Map.groupBy(links, ({ from }) => from);
  const isHere = idsOf(
    db,
    inIds(
      id,
      links.map(({ to }) => to),
    ),
  );
  const isRemembered = new Set(
    db
      .select({ rowId: removedRow })
      .from(importTombstones)
      .all()
      .map(({ rowId }) => rowId),
  );
  // An import that was undone can have taken the one it added along, which then is none.
  const heirOf = (one: string): { id: string; isHere: boolean } | undefined => {
    if (isHere.has(one)) return { id: one, isHere: true };
    for (const { to } of next.get(one) ?? []) {
      const heir = heirOf(to);
      if (heir) return heir;
    }
    return isRemembered.has(one) ? { id: one, isHere: false } : undefined;
  };
  return heirOf;
}

/** Fields that come back through the write helper, which sees to all that follows from them. */
const plainFields = [
  ...(['date', 'amount', 'payeeId', 'categoryId', 'notes', 'checkNumber'] as const),
  ...(['originalDescription', 'fingerprint', 'reviewed'] as const),
];
/** These say together which exclusions come from the category. */
const exclusions = [...exclusionFields, 'derivedExclusions'] as const;

/** Columns that stay when the owner has set them by hand, whatever they hold. */
const byHand = {
  ...{ payeeId: 'payee', categoryId: 'category', notes: 'notes', reviewed: 'reviewed' },
} satisfies Partial<Record<keyof Row, ManualField>>;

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
  const linked = readLinked(db, ids);
  const split = idsOf(db, and(isOne, hasParts));
  const changes: OwnChanges[] = [];
  const uncategorised: string[] = [];
  const direct: { id: string; values: Partial<Row> }[] = [];
  for (const { id, before, after, tags } of matched) {
    const row = rows.get(id);
    if (!row) continue;
    const isSame = (field: keyof Row) =>
      !(field in after) || JSON.stringify(row[field]) === JSON.stringify(after[field]);
    const fields = plainFields.filter((field) => field in after && isSame(field));
    // By now the parts add up to the amount, and the other side of a transfer has the same one and
    // the same day.
    const kept = new Set<string>([
      ...(linked.has(id) || split.has(id) ? ['amount'] : []),
      ...(linked.has(id) ? ['date'] : []),
      // The owner chose it again. The import only filled in what nobody had chosen.
      ...(isSame('categorySource') ? [] : ['categoryId']),
      ...Object.entries(byHand)
        .filter(([, field]) => row.manualFields.includes(field))
        .map(([column]) => column),
    ]);
    const back = fields.filter((field) => !kept.has(field));
    const had = new Set(tags?.before);
    const removeTagIds = row.manualFields.includes('tags')
      ? []
      : (tags?.added ?? []).filter((tagId) => !had.has(tagId));
    const values = Object.fromEntries(back.map((field) => [field, before[field] ?? null]));
    changes.push({ id, changes: { ...values, removeTagIds } });
    if (back.includes('categoryId')) uncategorised.push(id);
    // The status and the day it cleared only make sense together.
    if (('status' in after || 'clearedAt' in after) && isSame('status') && isSame('clearedAt')) {
      const { status, clearedAt } = { ...row, ...before };
      direct.push({ id, values: { status, clearedAt } });
    }
    const isCategoryBack = !('categoryId' in after) || back.includes('categoryId');
    if (
      exclusions.some((field) => field in after) &&
      exclusionFields.every((field) => !row.manualFields.includes(field)) &&
      isCategoryBack &&
      !split.has(id)
    ) {
      const { excludeFromPlan, excludeFromReports, derivedExclusions } = { ...row, ...before };
      direct.push({ id, values: { excludeFromPlan, excludeFromReports, derivedExclusions } });
    }
  }
  updateEach(db, changes, 'import', { keepProvenance: true });
  // Three things the helper is there to prevent, so they do not go through it. It keeps the day a row
  // cleared when the row goes back to pending, and here that day has to be as it was. It takes an
  // exclusion that is given for a choice, and here it may be that of the category again. And it lets
  // nobody say who chose a category: the import only filled in empty ones, so now nobody did.
  for (const { id, values } of direct) {
    db.update(transactions).set(values).where(eq(transactions.id, id)).run();
  }
  db.update(transactions)
    .set({ categorySource: null })
    .where(and(inIds(transactions.id, uncategorised), isNull(transactions.categoryId)))
    .run();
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

/**
 * Deletes the payees, categories and tags that the import added and nothing uses now, except those
 * that the owner has worked on since. An import can have added thousands, so each step is one query
 * for all of them.
 */
function removeUnused(db: Db, created: BatchChanges['created'], createdAt: string) {
  const unusedOf = (kind: Parameters<typeof usedRecords>[1], ids: string[]) => {
    if (ids.length === 0) return [];
    const used = usedRecords(db, kind, ids);
    return ids.filter((id) => !used.has(id));
  };
  const remove = (table: typeof payees | typeof categories | typeof tags, ids: string[]) => {
    if (ids.length === 0) return;
    // After a merge, the list can have the id of a record that the import did not add.
    const isAsAdded = and(eq(table.createdAt, createdAt), eq(table.updatedAt, createdAt));
    db.delete(table)
      .where(and(inIds(table.id, ids), isAsAdded))
      .run();
  };

  const unusedPayees = unusedOf('payee', created.payees);
  // Another payee that was merged into one is work too.
  const isMerged = inIds(payeeAliases.payeeId, unusedPayees);
  const merged = new Set(
    db
      .select()
      .from(payeeAliases)
      .where(isMerged)
      .all()
      .map(({ payeeId }) => payeeId),
  );
  remove(
    payees,
    unusedPayees.filter((id) => !merged.has(id)),
  );
  // After the payees, which can have a usual category.
  remove(categories, removable(db, unusedOf('category', created.categories), createdAt));
  remove(tags, unusedOf('tag', created.tags));
}

/** Of these categories, those under which nothing would be left. */
function removable(db: Db, ids: string[], createdAt: string): string[] {
  if (ids.length === 0) return [];
  const all = db.select().from(categories).all();
  const byId = new Map(all.map((category) => [category.id, category]));
  const under = Map.groupBy(all, ({ parentId }) => parentId);
  const going = new Set<string>();
  // The deepest level was added last.
  for (const id of ids.toReversed()) {
    const category = byId.get(id);
    const isAsAdded = category?.createdAt === createdAt && category.updatedAt === createdAt;
    if (isAsAdded && (under.get(id) ?? []).every((child) => going.has(child.id))) going.add(id);
  }
  return [...going];
}
