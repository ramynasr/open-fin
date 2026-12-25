import { z } from 'zod';
import { type Filter, filterSchema, filterToParams } from './filters.ts';
import { recordName } from './records.ts';

/**
 * A filter of the register with a name. It is stored as `filterSchema` has it, with the dates as a
 * rule, so that "this month" is always the current one, and so that `storedIds` in
 * `src/server/lib/reassign.ts` finds the ids in it.
 */
export const savedFilterCreate = z.strictObject({
  name: recordName,
  pinned: z.boolean().optional(),
  filter: filterSchema.refine(
    (filter) => Object.keys(filterToParams(filter)).length > 0,
    'This filter finds everything, so there is nothing to save',
  ),
});
export type SavedFilterCreate = z.infer<typeof savedFilterCreate>;

/** Send only what changes. */
export const savedFilterUpdate = savedFilterCreate.partial();
export type SavedFilterUpdate = z.infer<typeof savedFilterUpdate>;

export interface SavedFilter {
  id: string;
  name: string;
  /** Shown above the register. */
  pinned: boolean;
  /** Null when what is stored can no longer be read. */
  filter: Filter | null;
}
