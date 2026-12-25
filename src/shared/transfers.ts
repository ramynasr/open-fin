import { z } from 'zod';
import { idSchema } from './ids.ts';

/** How many days apart the two sides of a suggested transfer can be. */
export const suggestedWithin = 5;

const amount = z.int('Enter an amount');

/**
 * What makes a transaction, or a part of a split, one side of a transfer. A line is either of them.
 */
export const transferInput = z.union([
  /** The other side is there already. */
  z.strictObject({ lineId: idSchema }),
  /**
   * Adds the other side to this account. Between two currencies it needs an `amount` of its own, with
   * the sign it has there; in one currency it is always the opposite amount.
   */
  z.strictObject({ accountId: idSchema, amount: amount.optional() }),
]);
export type TransferInput = z.infer<typeof transferInput>;

/** `POST /api/transfers` links two lines that are there already, in any order. */
export const transferCreate = z.strictObject({ lineIds: z.tuple([idSchema, idSchema]) });

const pair = { outLineId: idSchema, inLineId: idSchema };
/** `POST /api/transfers/rejections`, and `/rejections/undo` to take it back. */
export const transferRejection = z.strictObject(pair);
export type TransferRejection = z.infer<typeof transferRejection>;

/** `GET /api/transfers/candidates`: what could be the other side of this amount on this day. */
export const candidateQuery = z.object({
  /** The account to look in, and the one the money comes from or goes to. */
  accountId: idSchema,
  ownAccountId: idSchema,
  amount: z.coerce.number().pipe(amount),
  date: z.iso.date(),
});
export type CandidateQuery = z.infer<typeof candidateQuery>;

/** A transaction or a part of a split that is, or could be, one side of a transfer. */
export interface TransferSide {
  id: string;
  /** The whole transaction, also when this is a part of it. */
  transactionId: string;
  accountId: string;
  date: string;
  amount: number;
  /** The payee, or else the text of the bank. */
  name: string | null;
  categoryId: string | null;
}

export interface TransferSuggestion {
  out: TransferSide;
  in: TransferSide;
}

/** `GET /api/transfers/suggestions`, the latest first. */
export interface TransferSuggestions {
  /** All there are, also when there are too many to give at once. */
  count: number;
  items: TransferSuggestion[];
}
