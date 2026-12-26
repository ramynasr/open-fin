import { z } from 'zod';
import { idSchema } from './ids.ts';
import type { PayeeRef } from './reference.ts';

export const longestPayeeName = 200;

/** The name of a payee, wherever one is made or changed. `missing` is what to say without one. */
export const payeeNameSchema = (missing: string) =>
  z
    .string()
    .trim()
    .min(1, missing)
    .max(longestPayeeName, `Use at most ${longestPayeeName} characters`);

/** Send only what changes. */
export const payeeUpdate = z
  .strictObject({ name: payeeNameSchema('Enter a name'), defaultCategoryId: idSchema.nullable() })
  .partial();
export type PayeeUpdate = z.infer<typeof payeeUpdate>;

/** Payees without transactions, except in the bin, to delete together. */
export const payeesDelete = z.strictObject({
  ids: z.array(idSchema).min(1),
  /** The owner was told that nothing uses them, so none goes when that is no longer so. */
  onlyUnused: z.boolean().default(false),
  /** Those the owner was told are still used elsewhere. None goes when another one is by now. */
  usedIds: z.array(idSchema).optional(),
  /** As in `payeeDelete`, of all of them together. None goes when there are more. */
  inBin: z.int().min(0).default(0),
});
export type PayeesDelete = z.infer<typeof payeesDelete>;

/**
 * How many transactions in the bin the owner was told of that have the payee. They come back without it,
 * so it stays when there are more.
 */
export const payeeDelete = z.strictObject({
  inBin: z.coerce.number().int().min(0).default(0),
});

export interface PayeeItem extends PayeeRef {
  /** How many transactions in the bin have it. They are not in `usageCount`. */
  inBin: number;
  /** Whether anything has it: a transaction, also a deleted one, a rule, something recurring, … */
  isUsed: boolean;
  /** The date of the latest transaction, or null without any. */
  lastUsed: string | null;
}
