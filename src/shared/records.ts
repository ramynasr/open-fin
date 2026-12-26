import { z } from 'zod';
import { idSchema } from './ids.ts';
import { colourNames } from './lists.ts';

/* What categories, tags and payees have in common on their settings pages. */

export const recordName = z
  .string()
  .trim()
  .min(1, 'Enter a name')
  .max(80, 'Use at most 80 characters');

/** Null has none of its own. */
export const recordColour = z.enum(colourNames).nullable();

/** `fromIds` disappear, and everything that used them uses `toId`. */
export const mergeRequest = z
  .strictObject({ fromIds: z.array(idSchema).min(1), toId: idSchema })
  .refine(({ fromIds, toId }) => !fromIds.includes(toId), 'A record cannot be merged into itself');
export type MergeRequest = z.infer<typeof mergeRequest>;

/**
 * A saved filter or report that left out what a merge put into what it asks for, and lost that part.
 * The answer to a merge, and to a deletion with a replacement, names them for the owner to look at. It
 * is a 204 when there are none. Moving a category changes no filter, and names in `emptied` those that
 * find nothing any more.
 */
export interface AdjustedFilter {
  use: 'savedFilters' | 'savedReports';
  name: string;
  /** No part is gone, but it leaves out what went into something that it leaves out. */
  findsLess?: true;
}

/**
 * A planned item that covers more since a category took the place of another. The answer to a merge, and
 * to a deletion with a replacement, names them in `planned` for the owner to look at.
 */
export interface WidenedItem {
  name: string;
  /** Another item is planned for some of the same spending in the same months. */
  overlaps: boolean;
  /** It goes on with what is left of an item that had ended, or what that was over. */
  carriesOn: boolean;
}

/** How many records of each sort refer to one directly, not through what is under it. */
export interface Usage {
  /** A split counts once, and deleted ones not at all. */
  transactions: number;
  /** Deleted ones, which can come back. */
  inBin: number;
  /** Payees with this default category. */
  payees: number;
  rules: number;
  trackers: number;
  /** Items of the plan. */
  planned: number;
  recurring: number;
  refunds: number;
  savedFilters: number;
  savedReports: number;
  notifications: number;
}

/**
 * How many transactions in the bin the owner was told of that have the record. They come back without it,
 * so it stays when there are more.
 */
export const recordDelete = z.strictObject({
  inBin: z.coerce.number().int().min(0).default(0),
});

export const isUsed = (usage: Usage): boolean => Object.values(usage).some((count) => count > 0);
