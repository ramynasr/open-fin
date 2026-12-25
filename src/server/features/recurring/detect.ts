import { and, asc, eq, gte, isNotNull, isNull, lte, ne, not, notInArray, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  categories,
  recurringDismissals as dismissals,
  payees,
  recurringSeries as series,
  transactions,
  transfers,
} from '../../../db/schema/index.ts';
import { addDays, addMonths } from '../../../shared/dates.ts';
import { nextOccurrences } from '../../../shared/recurrence.ts';
import {
  amountFits,
  type DetectedSeries,
  type SeriesKind,
  seriesKinds,
} from '../../../shared/recurring.ts';
import { isRefundCredit } from '../refunds/read.ts';
import { findPatterns, type Pattern } from './patterns.ts';

/** Long enough for something that comes once a year to be seen three times, also when it is late. */
const monthsBack = 37;
/** Money out that is always the same is called a subscription when it is less than this. */
const smallAmount = 5_000;

const isOut = (key: 'excludeFromPlan' | 'excludeFromReports') =>
  sql`(${transactions[key]} or ${accounts[key]})`;

/**
 * Whole transactions that pay nothing yet, by date. Not on closed accounts, where nothing more will
 * come, nor on loans, where the lender adds interest that nobody pays by itself. Money that arrives
 * from another account is left out, because a transfer is seen from the account it leaves.
 */
const readUnlinked = (db: Db, today: string) =>
  db
    .select({
      date: transactions.date,
      amount: transactions.amount,
      payeeId: payees.id,
      payeeName: payees.name,
      accountId: accounts.id,
      currency: accounts.currency,
      categoryId: transactions.categoryId,
      categoryKind: categories.kind,
      excludeFromPlan: sql`(${isOut('excludeFromPlan')} or ${isOut('excludeFromReports')})`.mapWith(
        Boolean,
      ),
      excludeFromReports: isOut('excludeFromReports').mapWith(Boolean),
    })
    .from(transactions)
    .innerJoin(payees, eq(payees.id, transactions.payeeId))
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(
      and(
        gte(transactions.date, addMonths(today, -monthsBack)),
        lte(transactions.date, today),
        ne(transactions.amount, 0),
        isNull(transactions.recurringOccurrenceId),
        not(isRefundCredit),
        isNull(transactions.parentId),
        isNull(transactions.deletedAt),
        isNull(accounts.closedAt),
        ne(accounts.kind, 'loan'),
        // The side that arrives, also when the owner gave it another category.
        notInArray(transactions.id, db.select({ id: transfers.inTransactionId }).from(transfers)),
      ),
    )
    .orderBy(asc(transactions.date), asc(transactions.id))
    .all()
    .filter(({ amount, categoryKind }) => amount < 0 || categoryKind !== 'transfer');
type Unlinked = ReturnType<typeof readUnlinked>[number];

type Origin = Pick<Unlinked, 'payeeId' | 'accountId' | 'amount'>;
/** Payments that can be of one series: with one payee, on one account and in one direction. */
const originOf = ({ payeeId, accountId, amount }: Origin) =>
  `${payeeId}:${accountId}:${amount > 0 ? 'in' : 'out'}`;

/** Together with `any`, for an amount that changes each time, this is what a dismissal remembers. */
const keyOf = (payment: Origin, { amount, isSteady }: Pattern<Unlinked>) =>
  `${originOf(payment)}:${isSteady ? amount : 'any'}`;

const { compare } = new Intl.Collator('en-CA', { numeric: true });

/**
 * What seems to repeat, less what a series is about, also one that has ended, and what was dismissed.
 * Either covers amounts as far off as matching allows. One payment that is covered is enough: a price
 * that has gone up a lot since, or varies by now, brings nothing back.
 */
export function detectSeries(db: Db, today: string): DetectedSeries[] {
  const covered = Map.groupBy(readCovered(db), ({ origin }) => origin);
  const groups = Map.groupBy(readUnlinked(db, today), originOf);
  return [...groups]
    .flatMap(([origin, payments]) => {
      const known = covered.get(origin) ?? [];
      return findPatterns(payments, today)
        .filter(
          (pattern) =>
            !known.some(
              ({ amount }) =>
                amount === null ||
                pattern.payments.some((each) => amountFits('auto', amount, each.amount)),
            ),
        )
        .flatMap((pattern) => describe(pattern, payments, today) ?? []);
    })
    .sort(
      (a, b) =>
        seriesKinds.indexOf(a.kind) - seriesKinds.indexOf(b.kind) ||
        compare(a.payeeName, b.payeeName) ||
        (a.key < b.key ? -1 : 1),
    );
}

/** The amounts that nothing is proposed for. Null is every amount. */
function readCovered(db: Db): { origin: string; amount: number | null }[] {
  const { payeeId, accountId, amount, matchMode } = series;
  const ofSeries = db
    .select({ payeeId, accountId, amount, matchMode })
    .from(series)
    .where(isNotNull(payeeId))
    .all()
    .map((each) => ({
      origin: originOf({ ...each, payeeId: each.payeeId ?? '' }),
      amount: each.matchMode === 'any' ? null : each.amount,
    }));
  const dismissed = db
    .select()
    .from(dismissals)
    .all()
    .map(({ signature }) => {
      const end = signature.lastIndexOf(':');
      const last = signature.slice(end + 1);
      return { origin: signature.slice(0, end), amount: last === 'any' ? null : Number(last) };
    });
  return [...ofSeries, ...dismissed];
}

function describe(
  pattern: Pattern<Unlinked>,
  all: Unlinked[],
  today: string,
): DetectedSeries | null {
  const { amount, isSteady, schedule, startDate, paidUntil, payments } = pattern;
  const last = payments.at(-1);
  // What is due today or soon can be paid already.
  const unpaidFrom = paidUntil < today ? today : addDays(paidUntil, 1);
  const [nextDate] = nextOccurrences({ schedule, startDate, endDate: null }, unpaidFrom, 1);
  if (!last || !nextDate) return null;

  // Other payments to the same payee that are about as high would be taken for this one.
  const isMistakable = all.some(
    (each) => !payments.includes(each) && amountFits('auto', amount, each.amount),
  );
  const isAlwaysThis = payments.every((each) => each.amount === amount);
  return {
    key: keyOf(last, pattern),
    payeeName: last.payeeName,
    kind: kindOf(last, isSteady),
    amount,
    currency: last.currency,
    accountId: last.accountId,
    categoryId: last.categoryId,
    schedule,
    startDate,
    matchMode: !isSteady ? 'any' : isMistakable && isAlwaysThis ? 'exact' : 'auto',
    excludeFromPlan: last.excludeFromPlan,
    excludeFromReports: last.excludeFromReports,
    count: payments.length,
    lastDate: last.date,
    nextDate,
  };
}

function kindOf({ amount, categoryKind }: Unlinked, isSteady: boolean): SeriesKind {
  if (amount > 0) return 'income';
  if (categoryKind === 'transfer') return 'transfer';
  return isSteady && -amount < smallAmount ? 'subscription' : 'bill';
}

/** Never to propose this again. */
export const dismissDetected = (db: Db, key: string) =>
  db.insert(dismissals).values({ signature: key }).onConflictDoNothing().run();

export const restoreDetected = (db: Db, key: string) =>
  db.delete(dismissals).where(eq(dismissals.signature, key)).run();
