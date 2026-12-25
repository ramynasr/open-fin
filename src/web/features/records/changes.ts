import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import { ApiError } from '@/web/lib/api';
import { invalidate } from '@/web/lib/invalidation';
import { useReference } from '@/web/lib/reference';

export type RecordFeature = 'categories' | 'tags' | 'payees';

/** Every feature whose records can refer to a category, tag or payee, and so change with it. */
export const holders = [
  ...(['reference', 'transactions', 'payees', 'rules', 'trackers', 'reports'] as const),
  ...(['plan', 'recurring', 'refunds', 'notifications', 'imports'] as const),
];

/** Sends a change to a category, tag or payee: `change.mutate(() => send(…))`. */
export function useRecordChange(feature: RecordFeature, onDone?: () => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: () => Promise<unknown>) => request(),
    onSuccess: () => {
      onDone?.();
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
  onSaved?: (name: string) => void;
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
