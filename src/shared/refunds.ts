import { z } from 'zod';
import { isoDate } from './dates.ts';
import { idSchema } from './ids.ts';
import { type Currency, moneySchema } from './money.ts';

/** How many days from the expected date a credit can be to be suggested. */
export const suggestedWithinDays = 90;
export const mostSuggestions = 5;
export const mostFound = 20;

const refundFields = z.strictObject({
  /** Finds the payee with this name, or adds one. */
  payeeName: z
    .string()
    .trim()
    .min(1, 'Enter who it comes from')
    .max(200, 'Use at most 200 characters'),
  /** What should come in, in the currency of the account. */
  amount: moneySchema.positive('Enter an amount above zero'),
  /** Where it should arrive. */
  accountId: z.uuid('Choose an account'),
  /** A mistyped year such as 0202 is more likely than a refund that old. */
  expectedDate: isoDate.refine((day) => day >= '1900-01-01', 'Choose a day after 1899'),
  categoryId: idSchema.nullable(),
  notes: z
    .string()
    .trim()
    .max(2000, 'Use at most 2000 characters')
    .transform((text) => text || null)
    .nullable(),
});

/** Of the refund as it was shown. When it is another by now, the answer is a 409 `refund_changed`. */
const version = z.string();

/** `POST /api/refunds` */
export const refundCreate = refundFields.partial({ categoryId: true, notes: true });
export type RefundCreate = z.infer<typeof refundCreate>;

/**
 * `PATCH /api/refunds/:id`: only what changes, while it is still expected. An account in another
 * currency needs the amount along with it.
 */
export const refundUpdate = refundFields.partial().extend({ version });
export type RefundUpdate = z.infer<typeof refundUpdate>;

/** `GET /api/refunds/:id/credits`: every credit that can be linked and has this in its payee or notes. */
export const creditQuery = z.strictObject({ text: z.string().trim().min(1).max(200) });

/** `POST /api/refunds/:id/link`: this credit is the refund. */
export const refundLink = z.strictObject({
  transactionId: idSchema,
  version,
  /**
   * Files the credit under the category of the refund as well, unless it has one by then. That is the
   * owner's choice from then on, so taking the link away leaves it.
   */
  fileCredit: z.boolean().default(false),
});
export type RefundLink = z.infer<typeof refundLink>;

/** `POST /api/refunds/:id/unlink` */
export const refundUnlink = z.strictObject({
  version,
  /** Takes back a link that was just made, so the credit can still be suggested. */
  isUndo: z.boolean().default(false),
});
export type RefundUnlink = z.infer<typeof refundUnlink>;

/** `DELETE /api/refunds/:id` */
export const refundDelete = z.strictObject({ version });

/** Money in that is, or could be, a refund. */
export interface RefundCredit {
  id: string;
  date: string;
  amount: number;
  accountId: string;
  payeeName: string | null;
  /** What the bank wrote. */
  originalDescription: string | null;
  /** Null for none, and for a split, whose parts have their own. */
  categoryId: string | null;
  isSplit: boolean;
}

export interface Refund {
  id: string;
  /** Null once the payee has been deleted. */
  payeeName: string | null;
  accountId: string;
  /** That of the account. */
  currency: Currency;
  categoryId: string | null;
  amount: number;
  expectedDate: string;
  notes: string | null;
  /** Received is one with a credit that is still there. */
  status: 'expected' | 'received';
  /** Still expected after its day. */
  overdue: boolean;
  credit: RefundCredit | null;
  /** The credit was filed as a transfer since it was linked, so no report counts it. */
  isLeftOut: boolean;
  /** Stands for all of it but the credit's own details. */
  version: string;
}

/** `GET /api/refunds`: what is expected first, the earliest on top, then what came, the latest on top. */
export interface RefundList {
  /** By the clock of the server. */
  today: string;
  refunds: Refund[];
}
