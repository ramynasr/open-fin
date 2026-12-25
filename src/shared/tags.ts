import { z } from 'zod';
import { recordColour, recordName } from './records.ts';
import type { TagRef } from './reference.ts';

export const tagCreate = z.strictObject({ name: recordName, colour: recordColour.optional() });
export type TagCreate = z.infer<typeof tagCreate>;

/** Send only what changes. */
export const tagUpdate = z.strictObject({ name: recordName, colour: recordColour }).partial();
export type TagUpdate = z.infer<typeof tagUpdate>;

export interface TagItem extends TagRef {
  /** Transactions with it, on the whole or on a part. A split counts once. */
  usageCount: number;
}
