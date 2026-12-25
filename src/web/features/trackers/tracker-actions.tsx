import { type ReactNode, useRef } from 'react';
import type { Tracker } from '@/shared/trackers';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { type DialogProps, useDialogs } from '@/web/features/records/changes';
import { useReference } from '@/web/lib/reference';
import { useDeleteTracker } from './queries';
import { TrackerForm } from './tracker-form';

type Asked = { name: 'add' } | { name: 'edit' | 'delete'; tracker: Tracker };

/** The dialogs that add, edit and delete a tracker. Show `dialogs` once on the page. */
export function useTrackerDialogs({
  onDeleted,
  afterDelete,
}: {
  onDeleted?: () => Promise<void>;
  /** Where the focus goes after a deletion, which takes what opened the dialog along. */
  afterDelete: () => HTMLElement | null;
}): { ask: (asked: Asked) => void; dialogs: ReactNode } {
  const { shown, key, open, props } = useDialogs<Asked>();
  const { data: reference } = useReference();
  const isForm = shown?.name === 'add' || shown?.name === 'edit';
  return {
    ask: open,
    dialogs: (
      <>
        {isForm && reference && (
          <TrackerForm
            key={key}
            {...props}
            reference={reference}
            tracker={shown.name === 'edit' ? shown.tracker : undefined}
          />
        )}
        {shown?.name === 'delete' && (
          <DeleteDialog
            key={key}
            {...props}
            tracker={shown.tracker}
            onDeleted={onDeleted}
            finalFocus={afterDelete}
          />
        )}
      </>
    ),
  };
}

function DeleteDialog({
  tracker,
  onDeleted,
  finalFocus,
  ...dialog
}: DialogProps & {
  tracker: Tracker;
  onDeleted?: () => Promise<void>;
  finalFocus: () => HTMLElement | null;
}) {
  const isDeleted = useRef(false);
  const remove = useDeleteTracker(tracker, async () => {
    isDeleted.current = true;
    dialog.onOpenChange(false);
    await onDeleted?.();
  });
  return (
    <ConfirmDialog
      {...dialog}
      title={`Delete ${tracker.name}?`}
      description="Only the tracker goes. Your transactions stay as they are."
      confirmLabel="Delete tracker"
      destructive
      pending={remove.isPending}
      onConfirm={() => remove.mutate()}
      // Back to the button that opened it, unless that is gone with the tracker.
      finalFocus={() => (isDeleted.current ? finalFocus() : null)}
    />
  );
}
