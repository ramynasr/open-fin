import { z } from 'zod';
import { addDays, addMonths, type DateRange } from './dates.ts';
import { idSchema } from './ids.ts';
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
  /** How many overdue items the accounts have, whether or not they are left out. */
  overdue: number;
  /** One for each currency, the default one first. Empty without any account. */
  currencies: CurrencyProjection<ExpectedEvent>[];
}
