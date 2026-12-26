import { useState } from 'react';
import type { ImportBatch } from '@/shared/imports';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { nameOf } from './labels';
import { useDiscard } from './queries';

/** Asks before a waiting import is thrown away. `focus` is where to go once its button is gone. */
export function useThrowAway({
  onDone = async () => {},
  focus = () => null,
}: {
  onDone?: () => Promise<void>;
  focus?: () => HTMLElement | null;
}) {
  const discard = useDiscard(onDone);
  const [asked, setAsked] = useState<ImportBatch>();
  const [isOpen, setIsOpen] = useState(false);
  const dialog = asked && (
    <ConfirmDialog
      open={isOpen}
      onOpenChange={setIsOpen}
      title={`Throw away ${nameOf(asked)}?`}
      description="Nothing from it was saved. You can choose the file again later."
      confirmLabel="Throw away"
      destructive
      pending={discard.isPending}
      finalFocus={() => (discard.isSuccess ? focus() : null)}
      onConfirm={() => discard.mutate(asked.id, { onSuccess: () => setIsOpen(false) })}
    />
  );
  const ask = (batch: ImportBatch) => {
    discard.reset();
    setAsked(batch);
    setIsOpen(true);
  };
  return { ask, dialog };
}
