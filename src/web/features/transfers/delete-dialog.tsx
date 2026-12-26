import { Button } from '@/web/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/web/components/ui/dialog';

interface DeleteTransferDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The accounts of the other sides. A split can have several. */
  accountNames: string[];
  pending: boolean;
  onDelete: (all: boolean) => void;
}

/** Asks whether the other side of a transfer goes too. Do not ask when it cannot. */
export function DeleteTransferDialog({
  open,
  onOpenChange,
  accountNames,
  pending,
  onDelete,
}: DeleteTransferDialogProps) {
  const names = [...new Set(accountNames)].join(' and ');
  const sides = accountNames.length === 1 ? 'the other side' : 'the other sides';
  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent role="alertdialog" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Delete {sides} too?</DialogTitle>
          <DialogDescription>
            This is linked to a transfer in {names}. If you delete only this, {sides} will stay and
            no longer be linked. You can undo it right after, or restore it from the bin later.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter data-bottom-bar>
          <Button variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="outline" disabled={pending} onClick={() => onDelete(false)}>
            Delete only this
          </Button>
          <Button variant="destructive" disabled={pending} onClick={() => onDelete(true)}>
            {accountNames.length === 1 ? 'Delete both sides' : 'Delete all sides'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
