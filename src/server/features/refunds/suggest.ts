import { and, asc, eq, gt, isNull, not, notInArray, or, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  payees,
  refundRejections,
  expectedRefunds as refunds,
  transactions,
} from '../../../db/schema/index.ts';
import { addDays, daysInRange } from '../../../shared/dates.ts';
import { foldText } from '../../../shared/names.ts';
import {
  mostFound,
  mostSuggestions,
  type RefundCredit,
  suggestedWithinDays,
} from '../../../shared/refunds.ts';
import { isTransfer, readCategoryTree } from '../../lib/category-tree.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import { readLinked } from '../transactions/links.ts';
import { creditFields, isRefundCredit } from './read.ts';

type Row = typeof transactions.$inferSelect;

/**
 * Those that are the side of a transfer, by a link or by their category. Money moved is no refund. A
 * split is one when a part of it is linked, or when all of its parts have such a category.
 */
export function transfersAmong(db: Db, rows: Pick<Row, 'id' | 'categoryId'>[]): Set<string> {
  const tree = readCategoryTree(db);
  const ids = rows.map(({ id }) => id);
  const linked = readLinked(db, ids);
  const { parentId, categoryId, deletedAt } = transactions;
  const parts = db
    .select({ parentId, categoryId })
    .from(transactions)
    .where(and(inIds(parentId, ids), isNull(deletedAt)))
    .all();
  const partsOf = Map.groupBy(parts, (part) => part.parentId);
  const isMoved = (row: (typeof rows)[number]) =>
    linked.has(row.id) ||
    (partsOf.get(row.id) ?? [row]).every((line) => isTransfer(tree, line.categoryId));
  return new Set(rows.filter(isMoved).map(({ id }) => id));
}

/** Whole transactions with money in that are nothing else yet. Those of transfers are still among them. */
const canBeRefund = and(
  gt(transactions.amount, 0),
  isNull(transactions.parentId),
  isNull(transactions.deletedAt),
  isNull(transactions.recurringOccurrenceId),
  not(isRefundCredit),
);

const daysApart = (a: string, b: string) =>
  daysInRange(a < b ? { from: a, to: b } : { from: b, to: a }) - 1;

/**
 * Credits that could be this refund: in its account, near its day, and from its payee or of exactly
 * its amount. One that the owner unlinked from it does not come back. Nothing is ever linked by itself. Those of its payee come first, then the closest
 * amount, then the closest day. What is still equal goes by id, older first.
 */
export function suggestCredits(db: Db, refundId: string): RefundCredit[] {
  const refund =
    db.select().from(refunds).where(eq(refunds.id, refundId)).get() ?? fail(404, 'No such refund');
  const { payeeId, accountId, amount, expectedDate } = refund;
  const from = addDays(expectedDate, -suggestedWithinDays);
  const to = addDays(expectedDate, suggestedWithinDays);
  const refused = db
    .select({ id: refundRejections.transactionId })
    .from(refundRejections)
    .where(eq(refundRejections.refundId, refundId));
  const found = db
    .select({ ...creditFields(payees), payeeId: transactions.payeeId })
    .from(transactions)
    .leftJoin(payees, eq(payees.id, transactions.payeeId))
    .where(
      and(
        eq(transactions.accountId, accountId),
        sql`${transactions.date} between ${from} and ${to}`,
        canBeRefund,
        notInArray(transactions.id, refused),
        or(
          eq(transactions.amount, amount),
          payeeId ? eq(transactions.payeeId, payeeId) : undefined,
        ),
      ),
    )
    .all();
  const moved = transfersAmong(db, found);
  const isFrom = (credit: (typeof found)[number]) => payeeId !== null && credit.payeeId === payeeId;
  return found
    .filter(({ id }) => !moved.has(id))
    .toSorted(
      (a, b) =>
        Number(isFrom(b)) - Number(isFrom(a)) ||
        Math.abs(a.amount - amount) - Math.abs(b.amount - amount) ||
        daysApart(a.date, expectedDate) - daysApart(b.date, expectedDate) ||
        (a.id < b.id ? -1 : 1),
    )
    .slice(0, mostSuggestions)
    .map(({ payeeId: _, ...credit }) => credit);
}

/**
 * For a credit that no suggestion has: every one in the currency of the refund, whatever its account,
 * day and amount, that has this text. The closest day comes first.
 */
export function findCredits(db: Db, refundId: string, text: string): RefundCredit[] {
  const { refund, currency } =
    db
      .select({ refund: refunds, currency: accounts.currency })
      .from(refunds)
      .innerJoin(accounts, eq(accounts.id, refunds.accountId))
      .where(eq(refunds.id, refundId))
      .get() ?? fail(404, 'No such refund');
  const wanted = foldText(text);
  const { originalDescription, notes, date } = transactions;
  const nearest = db
    .select(creditFields(payees))
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(payees, eq(payees.id, transactions.payeeId))
    .where(
      and(
        canBeRefund,
        eq(accounts.currency, currency),
        or(
          ...[payees.name, originalDescription, notes].map(
            (column) => sql`instr(fold(${column}), ${wanted}) > 0`,
          ),
        ),
      ),
    )
    .orderBy(
      sql`abs(julianday(${date}) - julianday(${refund.expectedDate}))`,
      asc(transactions.id),
    );
  // Only a few are transfers, so mostly the first group is enough. Each search goes through the records
  // again, so where it is not, the next group is much larger.
  const free: RefundCredit[] = [];
  let [start, size] = [0, 2 * mostFound];
  for (let isLast = false; !isLast && free.length < mostFound; size *= 16) {
    const group = nearest.limit(size).offset(start).all();
    const moved = transfersAmong(db, group);
    free.push(...group.filter(({ id }) => !moved.has(id)));
    isLast = group.length < size;
    start += size;
  }
  return free.slice(0, mostFound);
}
