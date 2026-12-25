import { and, asc, eq, gt, isNull, not, or, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  payees,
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
import { readTransfers } from '../transactions/links.ts';
import { creditFields, isRefundCredit } from './read.ts';

type Row = typeof transactions.$inferSelect;

/** Those that are the side of a transfer, by a link or by their category. Money moved is no refund. */
export function transfersAmong(db: Db, rows: Pick<Row, 'id' | 'categoryId'>[]): Set<string> {
  const tree = readCategoryTree(db);
  const links = readTransfers(
    db,
    rows.map(({ id }) => id),
  );
  const isMoved = ({ id, categoryId }: (typeof rows)[number]) =>
    links.has(id) || isTransfer(tree, categoryId);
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
 * its amount. Nothing is ever linked by itself. Those of its payee come first, then the closest
 * amount, then the closest day. What is still equal goes by id, older first.
 */
export function suggestCredits(db: Db, refundId: string): RefundCredit[] {
  const refund =
    db.select().from(refunds).where(eq(refunds.id, refundId)).get() ?? fail(404, 'No such refund');
  const { payeeId, accountId, amount, expectedDate } = refund;
  const from = addDays(expectedDate, -suggestedWithinDays);
  const to = addDays(expectedDate, suggestedWithinDays);
  const found = db
    .select({ ...creditFields(payees), payeeId: transactions.payeeId })
    .from(transactions)
    .leftJoin(payees, eq(payees.id, transactions.payeeId))
    .where(
      and(
        eq(transactions.accountId, accountId),
        sql`${transactions.date} between ${from} and ${to}`,
        canBeRefund,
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
  const found = db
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
    .orderBy(sql`abs(julianday(${date}) - julianday(${refund.expectedDate}))`, asc(transactions.id))
    .all();
  const moved = transfersAmong(db, found);
  return found.filter(({ id }) => !moved.has(id)).slice(0, mostFound);
}
