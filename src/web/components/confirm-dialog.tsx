import { type ReactNode, useId, useState } from 'react';
import { Button } from '@/web/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/web/components/ui/dialog';
import { Input } from '@/web/components/ui/input';
import { useOnePress } from '@/web/lib/use-one-press';

interface ConfirmDialogProps extends ConfirmFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Where the focus goes on closing, for when the opener may be gone. Null: back to the opener. */
  finalFocus?: () => HTMLElement | null;
}

interface ConfirmFormProps {
  title: string;
  description?: ReactNode;
  /** Goes below the description, for a choice that is part of the question. */
  children?: ReactNode;
  /** Says what will happen, for example "Delete account". */
  confirmLabel: string;
  cancelLabel?: string;
  /** For actions that remove something. */
  destructive?: boolean;
  /** Locks the button until this name is typed, for actions that cannot be undone. */
  typeToConfirm?: string;
  pending?: boolean;
  onConfirm: () => void;
}

/** Asks before an action. The caller closes it, when the action is done if that takes time. */
export function ConfirmDialog({ open, onOpenChange, finalFocus, ...form }: ConfirmDialogProps) {
  const { press, isAtWork } = useOnePress();
  const change = (next: boolean) => {
    if (!form.pending && !isAtWork()) onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent finalFocus={finalFocus} role="alertdialog" showCloseButton={false}>
        {/* Unmounts with the dialog, so that a typed name never carries over to the next one. */}
        <ConfirmForm
          {...form}
          open={open}
          onConfirm={() => press(form.onConfirm)}
          onCancel={() => change(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function ConfirmForm({
  open,
  title,
  description,
  children,
  confirmLabel,
  cancelLabel = 'Cancel',
  destructive = false,
  typeToConfirm,
  pending = false,
  onConfirm,
  onCancel,
}: ConfirmFormProps & { open: boolean; onCancel: () => void }) {
  const fieldId = useId();
  const [typed, setTyped] = useState('');
  const locked = pending || (typeToConfirm !== undefined && typed.trim() !== typeToConfirm.trim());
  return (
    <form
      className="grid grid-cols-1 gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        // The form can still be pressed while the dialog fades out.
        if (open && !locked) onConfirm();
      }}
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
      {children}
      {typeToConfirm !== undefined && (
        <div className="space-y-1.5">
          <label htmlFor={fieldId}>
            Type <strong>{typeToConfirm}</strong> to confirm
          </label>
          <Input
            id={fieldId}
            autoComplete="off"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </div>
      )}
      <DialogFooter data-bottom-bar>
        <Button variant="outline" disabled={pending} onClick={onCancel}>
          {cancelLabel}
        </Button>
        <Button type="submit" variant={destructive ? 'destructive' : 'default'} disabled={locked}>
          {pending ? 'Working…' : confirmLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}
