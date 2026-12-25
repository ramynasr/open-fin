import { daysInRange } from '../../../shared/dates.ts';
import { amountFits, type MatchMode } from '../../../shared/recurring.ts';

/** A whole transaction. A split is matched by its total, and never by one of its parts. */
export interface Payment {
  id: string;
  accountId: string;
  payeeId: string | null;
  date: string;
  amount: number;
}

export interface OpenOccurrence {
  id: string;
  seriesId: string;
  accountId: string;
  payeeId: string | null;
  dueDate: string;
  expected: number;
  matchMode: MatchMode;
  /** The most days between the payment and the due date. */
  reach: number;
}

export interface Match {
  transactionId: string;
  occurrenceId: string;
}

export const daysApart = (a: string, b: string) =>
  a <= b ? daysInRange({ from: a, to: b }) - 1 : daysInRange({ from: b, to: a }) - 1;

const compare = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Pairs payments with what they pay: the same payee on the same account, few enough days apart, and
 * an amount that fits. Each payment and each occurrence is used once. The closest dates go first, then
 * the closest amounts, then the oldest occurrence, then the oldest payment. What is still equal goes by
 * id, older first: ids sort in the order they were made. So of two payments on one day that are 5.00
 * too much and 5.00 too little, the one entered first is taken. The order of the rows never matters.
 *
 * `refused` says which series the owner took a payment away from.
 */
export function matchPayments(
  payments: Payment[],
  occurrences: OpenOccurrence[],
  refused: (transactionId: string, seriesId: string) => boolean = () => false,
): Match[] {
  const keyOf = (item: Payment | OpenOccurrence) => `${item.payeeId} ${item.accountId}`;
  const open = Map.groupBy(
    occurrences.filter(({ payeeId }) => payeeId !== null),
    keyOf,
  );
  const candidates = payments.flatMap((payment) =>
    (open.get(keyOf(payment)) ?? []).flatMap((occurrence) => {
      const days = daysApart(payment.date, occurrence.dueDate);
      if (days > occurrence.reach) return [];
      if (!amountFits(occurrence.matchMode, occurrence.expected, payment.amount)) return [];
      if (refused(payment.id, occurrence.seriesId)) return [];
      return { payment, occurrence, days, off: Math.abs(payment.amount - occurrence.expected) };
    }),
  );
  candidates.sort(
    (a, b) =>
      a.days - b.days ||
      a.off - b.off ||
      compare(a.occurrence.dueDate, b.occurrence.dueDate) ||
      compare(a.payment.date, b.payment.date) ||
      compare(a.occurrence.id, b.occurrence.id) ||
      compare(a.payment.id, b.payment.id),
  );

  const used = new Set<string>();
  return candidates.flatMap(({ payment, occurrence }) => {
    if (used.has(payment.id) || used.has(occurrence.id)) return [];
    used.add(payment.id).add(occurrence.id);
    return { transactionId: payment.id, occurrenceId: occurrence.id };
  });
}
