import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import type { AdjustedFilter, WidenedItem } from '@/shared/records';
import { ApiError } from '@/web/lib/api';
import { invalidate } from '@/web/lib/invalidation';
import { useReference } from '@/web/lib/reference';

export type RecordFeature = 'categories' | 'tags' | 'payees';

/** Every feature whose records can refer to a category, tag or payee, and so change with it. */
export const holders = [
  ...(['reference', 'transactions', 'payees', 'rules', 'trackers', 'reports'] as const),
  ...(['plan', 'recurring', 'refunds', 'notifications', 'imports'] as const),
];

const named = z.array(
  z.object({
    use: z.enum(['savedFilters', 'savedReports']),
    name: z.string(),
    findsLess: z.literal(true).optional(),
  }),
) satisfies z.ZodType<AdjustedFilter[]>;
const widened = z.array(
  z.object({ name: z.string(), overlaps: z.boolean(), carriesOn: z.boolean() }),
) satisfies z.ZodType<WidenedItem[]>;
const changeAnswer = z.object({
  adjusted: named.default([]),
  emptied: named.default([]),
  planned: widened.default([]),
});

const useNames = { savedFilters: 'filter', savedReports: 'report' } as const;
const listed = new Intl.ListFormat('en-CA', { type: 'conjunction' });

/** Names the saved filters and reports that a change was not good for, for longer than other messages. */
function tellFilters(filters: AdjustedFilter[], description: string) {
  if (filters.length === 0) return;
  const names = listed.format(
    filters.map(({ use, name }) => `the saved ${useNames[use]} “${name}”`),
  );
  toast.warning(`Have a look at ${names}`, {
    description,
    duration: 20_000,
    closeButton: true,
  });
}

/** Names the planned items that cover more spending since a merge. */
function tellPlan(items: WidenedItem[]) {
  if (items.length === 0) return;
  const names = listed.format(items.map(({ name }) => `“${name}”`));
  const doesOverlap = items.some(({ overlaps }) => overlaps);
  const carrying = items.filter(({ carriesOn }) => carriesOn).map(({ name }) => `“${name}”`);
  const carried =
    carrying.length > 0 &&
    `An item for the same category had ended before. ${listed.format(carrying)} ${carrying.length === 1 ? 'goes' : 'go'} on with what it had left or was over. Check what comes along.`;
  const covered = doesOverlap
    ? 'Two items are now for the same spending. Each transaction counts for one of them. Choose which to keep.'
    : `${items.length === 1 ? 'It covers' : 'They cover'} more spending now, with that of both categories.`;
  toast.warning(`Have a look at ${names} in your plan`, {
    description: carried ? `${covered} ${carried}` : covered,
    duration: 20_000,
    closeButton: true,
  });
}

/** Sends a change to a category, tag or payee: `change.mutate(() => send(…))`. */
export function useRecordChange<Answer = unknown>(
  feature: RecordFeature,
  onDone?: (answer: Answer) => void,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: () => Promise<Answer>) => request(),
    onSuccess: (answer) => {
      onDone?.(answer);
      const {
        adjusted = [],
        emptied = [],
        planned = [],
      } = changeAnswer.safeParse(answer).data ?? {};
      tellFilters(
        adjusted.filter(({ findsLess }) => findsLess),
        'It finds less now, because something that it leaves out became one with something that it found.',
      );
      tellFilters(
        adjusted.filter(({ findsLess }) => !findsLess),
        'What it asks for and what it leaves out became the same, so one of the two is gone from it.',
      );
      tellFilters(
        emptied,
        'It finds nothing now, because what it asks for is under something that it leaves out.',
      );
      tellPlan(planned);
      void invalidate(client, feature, ...holders);
    },
    onError: (error) => {
      // A dialog, which has something to do afterwards, shows the error itself.
      if (!onDone) toast.error(error.message);
    },
  });
}

/** What `useDialogs` hands to the dialog that is shown. */
export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** What the form of a tag or payee takes, for a list to see to its rows afterwards. */
export interface RecordFormProps extends DialogProps {
  onSaved?: () => void;
  onMerged?: () => void;
}

const clash = z.object({ id: z.string(), name: z.string() });

/** The record that has the name already, when that is why a change was refused. */
export function clashIn(error: Error | null) {
  if (!(error instanceof ApiError) || error.code !== 'name_taken') return null;
  return clash.safeParse(error.details).data ?? null;
}

/**
 * Which dialog of a page is open, and for what. `key` starts its form anew each time. What it was
 * about stays while the dialog fades out.
 */
export function useDialogs<Dialog>() {
  // Loaded ahead: a picker that is still loading as its dialog opens cannot take the focus.
  useReference();
  const [state, setState] = useState<{ shown: Dialog | null; isOpen: boolean; key: number }>({
    shown: null,
    isOpen: false,
    key: 0,
  });
  return {
    shown: state.shown,
    key: state.key,
    open: (shown: Dialog) => setState(({ key }) => ({ shown, isOpen: true, key: key + 1 })),
    props: {
      open: state.isOpen,
      onOpenChange: (isOpen: boolean) => setState((current) => ({ ...current, isOpen })),
    },
  };
}
