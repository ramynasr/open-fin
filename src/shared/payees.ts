import { z } from 'zod';
import { idSchema } from './ids.ts';
import { recordName } from './records.ts';
import type { PayeeRef } from './reference.ts';

/** Send only what changes. */
export const payeeUpdate = z
  .strictObject({ name: recordName, defaultCategoryId: idSchema.nullable() })
  .partial();
export type PayeeUpdate = z.infer<typeof payeeUpdate>;

export interface PayeeItem extends PayeeRef {
  /** The date of the latest transaction, or null without any. */
  lastUsed: string | null;
}
