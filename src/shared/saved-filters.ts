import { z } from 'zod';
import { filterToParams, tooMuchFor } from './filters.ts';
import { recordName } from './records.ts';
import { type RegisterFilter, registerFilterSchema } from './transactions.ts';

/**
 * A filter of the register with a name. It is stored as `registerFilterSchema` has it, with the
 * dates as a rule, so that "this month" is always the current one, and so that `storedIds` in
 * `src/server/lib/reassign.ts` finds the ids in it.
 */
export const savedFilterCreate = z.strictObject({
  name: recordName,
  pinned: z.boolean().optional(),
  filter: registerFilterSchema
    .refine(
      ({ view, ...filter }) => view || Object.keys(filterToParams(filter)).length > 0,
      'This filter finds everything, so there is nothing to save',
    )
    // It could be saved, but never applied.
    .superRefine((filter, context) => {
      const message = tooMuchFor(filter);
      if (message) context.addIssue({ code: 'custom', message });
    }),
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
  filter: RegisterFilter | null;
}
