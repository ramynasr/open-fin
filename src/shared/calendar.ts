import { z } from 'zod';
import { type WeekStart, weekStartDay } from './data.ts';
import { addDays, addMonths, type DateRange, monthKey, periodRange } from './dates.ts';
import { idSchema } from './ids.ts';
import { type Currency, currencies } from './money.ts';
import type { CurrencyProjection, ProjectionEvent } from './projection.ts';
import type { SeriesKind } from './recurring.ts';

/** How far a projection looks ahead: weeks or months. */
export const spans = ['2w', '1m', '2m', '3m', '6m', '12m'] as const;
export type Span = (typeof spans)[number];
export const defaultSpan: Span = '1m';

/**
 * The days of a span, today included. A month ends on the day before the same date, so that
 * today's rent does not come with that of the next month.
 */
export function spanRange(span: Span, today: string): DateRange {
  const count = Number.parseInt(span, 10);
  const next = span.endsWith('w') ? addDays(today, 7 * count) : addMonths(today, count);
  return { from: today, to: addDays(next, -1) };
}

/** Ids as they stand in a URL, with a dot between them. */
export const accountIdsText = z
  .string()
  .transform((text) => [...new Set(text.split('.'))])
  .pipe(z.array(idSchema));

/** `GET /api/calendar/projection` */
export const projectionQuery = z.strictObject({
  span: z.enum(spans).default(defaultSpan),
  /** Without it, every open cash account, or every open account when there is no cash account. */
  account: accountIdsText.optional(),
  /** What is overdue counts as due today, unless it is left out. */
  overdue: z.literal('out').optional(),
});
export type ProjectionQuery = z.infer<typeof projectionQuery>;

/**
 * Something that is still to come. A new `source` needs a member here, whoever reads it on the
 * server, and a line in the web app that says what it is; `project` takes it as it is.
 */
export type ExpectedEvent = ProjectionEvent & { id: string } & (
    | {
        source: 'occurrence';
        name: string;
        occurrenceId: string;
        seriesId: string;
        kind: SeriesKind;
        /** Its series does not say exactly how much it will be. */
        isEstimate: boolean;
        /** The other side of a transfer. */
        otherAccountId: string | null;
      }
    /** A refund that has not come yet. */
    | { source: 'refund'; name: string | null; refundId: string }
    /** One that was entered with a date after today. */
    | { source: 'transaction'; name: string | null; transactionId: string }
    /** A balance that is known for a day after today, when it differs from what leads up to it. */
    | { source: 'balance' }
  );

export interface Projection {
  /** The day it was made for, by the clock of the server. */
  today: string;
  range: DateRange;
  /**
   * The last day for which recurring items have been worked out. When it is before the end of the
   * range, some are missing after it.
   */
  horizon: string;
  /** How many overdue items the accounts have, refunds too, whether or not they are left out. */
  overdue: number;
  /** One for each currency, the default one first. Empty without any account. */
  currencies: CurrencyProjection<ExpectedEvent>[];
}

/** The full weeks that a month touches. */
export function monthGrid(month: string, weekStart: WeekStart): DateRange {
  const { from, to } = periodRange(month);
  /** How many days of its week come before a date. */
  const before = (date: string) => (new Date(date).getUTCDay() - weekStartDay[weekStart] + 7) % 7;
  return { from: addDays(from, -before(from)), to: addDays(to, 6 - before(to)) };
}

/** The months of the usual years; see `isUsualYear`. */
export const firstMonth = '1900-01';
export const lastMonth = '2199-12';

/** `GET /api/calendar/month` */
export const calendarMonthQuery = z.strictObject({
  /** This month when it is left out. Only of a usual year (`isUsualYear`). */
  month: monthKey.optional(),
  /** Without it, every account. */
  account: accountIdsText.optional(),
});
export type CalendarMonthQuery = z.infer<typeof calendarMonthQuery>;

/** `out` is zero or below. */
export interface InAndOut {
  in: number;
  out: number;
}
export const inAndOut = (amounts: readonly number[]): InAndOut => ({
  in: amounts.reduce((sum, amount) => sum + Math.max(amount, 0), 0),
  out: amounts.reduce((sum, amount) => sum + Math.min(amount, 0), 0),
});

interface EntryBase {
  id: string;
  /** Null for a transaction with neither a payee nor any text, and a refund without a payee. */
  name: string | null;
  date: string;
  accountId: string;
  currency: Currency;
  /** As it is for its account, below zero for money out. */
  amount: number;
  /**
   * What of it is in the totals, of a split line by line. Nothing of what was dismissed, and not what
   * moves between two of the accounts in one currency: that is neither in nor out.
   */
  counted: InAndOut;
}
export type CalendarEntry = EntryBase &
  (
    | {
        source: 'occurrence';
        status: 'upcoming' | 'overdue' | 'dismissed';
        seriesId: string;
        kind: SeriesKind;
        isEstimate: boolean;
        /** The other side of a transfer. */
        otherAccountId: string | null;
      }
    | {
        source: 'transaction';
        /** The recurring item it paid. That is not in the calendar for itself as well. */
        paid: { seriesId: string; name: string; dueDate: string } | null;
      }
    /** A refund that has not come yet. Once it has, only its transaction is in the calendar. */
    | { source: 'refund'; status: 'upcoming' | 'overdue' }
  );

/** Money in and out in one currency. */
export interface CalendarTotal extends InAndOut {
  currency: Currency;
}
export interface CalendarDay {
  date: string;
  /** It is in the grid to fill a week, and not in the totals of the month. */
  isOutside: boolean;
  entries: CalendarEntry[];
  totals: CalendarTotal[];
}
export interface CalendarMonth {
  today: string;
  month: string;
  /** Up to where recurring items have been worked out; see `Projection`. */
  horizon: string;
  /** Full weeks, which begin on the day that the preferences say. */
  days: CalendarDay[];
  totals: CalendarTotal[];
}

/** The totals of these entries for each currency that has something to count, the default one first. */
export const totalEntries = (
  entries: readonly Pick<CalendarEntry, 'currency' | 'counted'>[],
): CalendarTotal[] =>
  currencies.flatMap((currency) => {
    const counted = entries.flatMap((entry) =>
      entry.currency === currency ? [entry.counted.in, entry.counted.out] : [],
    );
    return counted.some((amount) => amount !== 0) ? [{ currency, ...inAndOut(counted) }] : [];
  });
