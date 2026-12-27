import { z } from 'zod';
import { idSchema } from './ids.ts';

/** How many days apart the two sides of a suggested transfer can be. */
export const suggestedWithin = 5;

const amount = z.int('Enter an amount');

/** The category a line had, and who chose it. */
const lineBefore = z.strictObject({
  id: idSchema,
  categoryId: idSchema.nullable(),
  /** `manual` also when the owner chose to have none. */
  chosenBy: z.enum(['manual', 'rule', 'import']).nullable(),
  /** The category it had once it was linked. */
  givenId: idSchema.nullable(),
});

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

/**
 * What `POST /api/transfers` answers, and `POST /api/transfers/undo` takes to make it as if the two
 * had never been linked. Unlinking is something else: that remembers that they do not belong together.
 */
export const transferUndo = z.strictObject({
  /** The link that was made. Another one of the same two lines is not what this takes back. */
  transferId: idSchema,
  lines: z.tuple([lineBefore, lineBefore]),
  /** The pair had been turned down. */
  isRejected: z.boolean(),
});
export type TransferUndo = z.infer<typeof transferUndo>;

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
  /** The line that needs another side, when it is stored already. */
  lineId: idSchema.optional(),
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

/** What could be the other side of a line. */
export interface TransferCandidate extends TransferSide {
  /** The owner said that these two do not belong together, or unlinked them. They still can be linked. */
  isRejected: boolean;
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
