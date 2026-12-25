import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { accounts, categories, tags, transactions } from '../../../db/schema/index.ts';
import type {
  PartInput,
  TransactionCreate,
  TransactionUpdate,
  TransferLink,
} from '../../../shared/transactions.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import { payeeIdFor } from '../../lib/payees.ts';
import {
  createTransaction,
  refuseOutdated,
  setParts,
  updateTransactions,
} from '../../lib/transactions.ts';
import { transferLine, turnTransfer } from '../transfers/link.ts';
import { dropStaleLinks, readSides, readTransfers, rememberLinks, withParts } from './links.ts';

/** Turns the name of the payee into its id, and refuses ids of records that do not exist. */
export function resolve<T extends TransactionUpdate>(db: Db, { payeeName, ...values }: T) {
  const { accountId, tagIds = [], addTagIds = [], parts = [] } = values;
  if (accountId && !db.select().from(accounts).where(eq(accounts.id, accountId)).get()) {
    fail(422, 'That account no longer exists');
  }
  const chosen = new Set([values, ...parts].flatMap(({ categoryId }) => categoryId ?? []));
  const found = db.select().from(categories).where(inIds(categories.id, chosen)).all();
  if (found.length < chosen.size) fail(422, 'That category no longer exists');
  const wanted = new Set([
    ...tagIds,
    ...addTagIds,
    ...parts.flatMap((part) => [...(part.tagIds ?? []), ...(part.addTagIds ?? [])]),
  ]);
  if (db.select().from(tags).where(inIds(tags.id, wanted)).all().length < wanted.size) {
    fail(422, 'One of the tags no longer exists');
  }
  const payeeId = payeeName && payeeIdFor(db, payeeName);
  return { ...values, ...(payeeId !== undefined && { payeeId }) };
}

/** Adds what the owner entered. Returns its id, and those of the other sides of transfers. */
export const addTransaction = (db: Db, values: TransactionCreate): string[] =>
  db.transaction((tx) => {
    const { date, accountId, amount } = values;
    const { transfer, parts = [], ...rest } = resolve(tx, values);
    if (transfer && parts.length > 0) fail(422, 'Link the parts of a split, not the whole');
    const given = { reviewed: true, ...rest, date, accountId, amount };
    const { id } = createTransaction(
      tx,
      { ...given, parts: parts.map(({ transfer: _, ...part }) => part) },
      'manual',
    );
    const linked = transfer ? transferLine(tx, id, transfer) : linkParts(tx, id, parts);
    return [...new Set([id, ...linked])];
  });

/**
 * Makes the owner's changes to one transaction. All values are taken as they should end up, so an
 * exclusion sent together with a transfer category wins over the one that the category brings.
 * Returns the transactions that changed: also the other sides of transfers.
 */
export function changeTransaction(db: Db, id: string, changes: TransactionUpdate): string[] {
  return db.transaction((tx) => {
    const row = findTransaction(tx, id);
    const { amountBefore, partsBefore, ...wanted } = changes;
    // First, because anything else that is wrong may come from that.
    if (amountBefore !== undefined && partsBefore) {
      refuseOutdated(tx, id, { amount: amountBefore, parts: partsBefore });
    }
    const linked = readLinked(tx, id);
    keepLinks(row, linked, wanted);
    const { parts, transfer, excludeFromPlan, excludeFromReports, ...rest } = resolve(tx, wanted);
    const changed = [
      ...(parts ? replaceParts(tx, id, parts, rest.amount) : []),
      ...updateTransactions(tx, [id], rest, 'manual'),
      ...updateTransactions(tx, [id], { excludeFromPlan, excludeFromReports }, 'manual'),
      ...linked.flatMap((side) => mirrorAmount(tx, side)),
      ...(changes.date && changes.date !== row.date ? moveOtherSides(tx, id, changes.date) : []),
      ...(transfer ? transferLine(tx, id, transfer) : []),
    ];
    return [...new Set(changed)];
  });
}

/**
 * The exclusions of existing parts come after their category, as in `changeTransaction`, and the
 * transfers last.
 */
function replaceParts(db: Db, id: string, parts: PartInput[], amount?: number): string[] {
  const wanted = parts.map(({ transfer: _, ...part }) => {
    // A new part takes its exclusions along with its category, like a new transaction.
    if (!part.id) return part;
    const { excludeFromPlan: __, excludeFromReports: ___, ...rest } = part;
    return rest;
  });
  setParts(db, id, wanted, 'manual', { amount });
  for (const { id: partId, excludeFromPlan, excludeFromReports } of parts) {
    if (!partId) continue;
    updateTransactions(db, [partId], { excludeFromPlan, excludeFromReports }, 'manual');
  }
  return [id, ...linkParts(db, id, parts)];
}

/** Links the parts that are to be sides of transfers, once all of them are there. */
function linkParts(db: Db, id: string, parts: PartInput[]): string[] {
  if (!parts.some(({ transfer }) => transfer)) return [];
  const given = new Set(parts.map((part) => part.id));
  const { id: partId, parentId } = transactions;
  // Ids sort in the order they were made, which is that of the parts that came without one.
  const added = db
    .select({ id: partId })
    .from(transactions)
    .where(eq(parentId, id))
    .orderBy(partId)
    .all()
    .filter((part) => !given.has(part.id))
    .values();
  return parts.flatMap(({ id: known, transfer }) => {
    const lineId = known ?? added.next().value?.id;
    return transfer && lineId ? transferLine(db, lineId, transfer) : [];
  });
}

interface LinkedLine {
  id: string;
  amount: number;
  link: TransferLink;
  /** Both sides are in one currency, so their amounts are each other's opposite. */
  isMirrored: boolean;
}

/** The transaction or the parts of it that are linked, as they are before a change. */
function readLinked(db: Db, id: string): LinkedLine[] {
  const links = readTransfers(db, withParts(db, [id]));
  if (links.size === 0) return [];
  const others = [...links.values()].map(({ transactionId, partId }) => partId ?? transactionId);
  const sides = readSides(db, [...links.keys(), ...others]);
  return [...links].flatMap(([ownId, link]) => {
    const [own, other] = [sides.get(ownId), sides.get(link.partId ?? link.transactionId)];
    if (!own || !other) return [];
    return [{ id: ownId, amount: own.amount, link, isMirrored: own.currency === other.currency }];
  });
}

/**
 * Refuses what the other side of a transfer cannot follow. Amounts it can, unless the other side is
 * a part of a split: that would no longer add up, so it is changed there.
 */
function keepLinks(
  row: { id: string; accountId: string },
  linked: LinkedLine[],
  { accountId, amount, parts, transfer }: TransactionUpdate,
) {
  if (linked.length === 0) return;
  const refuse = (message: string) => fail(422, message, { code: 'linked_transfer' });
  if (accountId !== undefined && accountId !== row.accountId) {
    refuse('Unlink the transfer before you move this to another account');
  }
  for (const side of linked) {
    const isWhole = side.id === row.id;
    if (isWhole && (parts?.length || transfer)) refuse('Unlink the transfer first');
    const part = parts?.find(({ id }) => id === side.id);
    if (part?.transfer) refuse('Unlink the transfer of this part first');
    if (!isWhole && parts && !part) refuse('Unlink the transfer before you remove this part');
    const next = isWhole ? amount : part?.amount;
    if (next === undefined || next === side.amount) continue;
    if (next === 0) refuse('A side of a transfer has an amount');
    if (!side.isMirrored && next < 0 !== side.amount < 0) {
      refuse('One side of a transfer is money out and the other money in');
    }
    if (side.isMirrored && side.link.partId) {
      refuse('The other side is a part of a split, so change the amount there');
    }
  }
}

/** Gives the other side the opposite of what the amount is by now. */
function mirrorAmount(db: Db, { id, amount: before, link, isMirrored }: LinkedLine): string[] {
  if (!isMirrored) return [];
  const own = db.select().from(transactions).where(eq(transactions.id, id)).get();
  if (!own || own.amount === before) return [];
  if (own.amount < 0 !== before < 0) turnTransfer(db, link.id);
  return updateTransactions(db, [link.transactionId], { amount: -own.amount }, 'manual');
}

/**
 * Moves the other sides to the same day. One in a split takes the whole split along, and with it the
 * other sides of its other parts.
 */
function moveOtherSides(db: Db, id: string, date: string): string[] {
  const reached = new Set([id]);
  for (const next of reached) {
    for (const { transactionId } of readTransfers(db, withParts(db, [next])).values()) {
      reached.add(transactionId);
    }
  }
  return updateTransactions(db, [...reached], { date }, 'manual');
}

/** The parts of a split stay as they are: they do not count while the split is deleted. */
export function removeTransaction(db: Db, id: string): string[] {
  findTransaction(db, id);
  return db.transaction((tx) => {
    rememberLinks(tx, [id]);
    return updateTransactions(tx, [id], { deletedAt: new Date().toISOString() }, 'manual');
  });
}

/**
 * Brings back deleted transactions. `unlinkedIds` names those that come back without their transfer,
 * because its sides no longer belong together.
 */
export function restoreTransactions(
  db: Db,
  ids: string[],
): { changedIds: string[]; unlinkedIds: string[] } {
  return db.transaction((tx) => {
    const unlinked = dropStaleLinks(tx, ids);
    const changedIds = updateTransactions(tx, ids, { deletedAt: null }, 'manual');
    return { changedIds, unlinkedIds: [...unlinked] };
  });
}

function findTransaction(db: Db, id: string) {
  const { deletedAt, parentId } = transactions;
  return (
    db
      .select()
      .from(transactions)
      .where(and(eq(transactions.id, id), isNull(parentId), isNull(deletedAt)))
      .get() ?? fail(404, 'No such transaction')
  );
}
