import { cn } from 'cn';
import {
  type ComponentProps,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
  useRef,
  useState,
} from 'react';
import { Button } from '@/web/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/web/components/ui/dialog';
import { SheetContent } from '@/web/components/ui/sheet';
import { useOnePress } from '@/web/lib/use-one-press';
import { ConfirmDialog } from './confirm-dialog';

export interface FormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  /**
   * Takes `form.handleSubmit(save)`. Close the dialog yourself once the record is saved. A function of
   * your own returns the promise of `handleSubmit`: until that is done, no second press counts.
   */
  onSubmit: (event: FormEvent<HTMLFormElement>) => void | Promise<void>;
  submitLabel?: string;
  /** For a form that removes something. */
  destructive?: boolean;
  /**
   * While saving, the dialog can be neither closed nor submitted. It is held from the press on, but a
   * form that waits for something before it sends the record adds `form.formState.isSubmitting`, to
   * show that too.
   */
  pending?: boolean;
  /** Until there is something to submit, for example while the dialog still loads. */
  submitDisabled?: boolean;
  /** Asks before closing would lose changes. Takes `form.formState.isDirty`. */
  dirty?: boolean;
  /** Problems that belong to no single field, for example what the server refused. */
  errors?: readonly string[];
  /** `sheet` opens a panel at the side, for long forms and for editing beside a list. */
  variant?: 'dialog' | 'sheet';
  /** How wide it gets on screens with room for it. */
  size?: 'sm' | 'md' | 'lg';
  /** Buttons at the start of the footer, for example "Delete". */
  extraActions?: ReactNode;
  /** Where the focus goes on opening. Without it, or for null, to the first thing that takes it. */
  initialFocus?: () => HTMLElement | null;
  /**
   * Where the focus goes on closing, for when the opener may be gone. Null: back to the opener. False:
   * nowhere, as something that is not there yet is about to take it.
   */
  finalFocus?: () => HTMLElement | null | false;
  children: ReactNode;
}

const widths = {
  dialog: { sm: 'sm:max-w-sm', md: 'sm:max-w-md', lg: 'sm:max-w-2xl' },
  sheet: {
    sm: 'data-[side=right]:sm:max-w-md',
    md: 'data-[side=right]:sm:max-w-lg',
    lg: 'data-[side=right]:sm:max-w-3xl',
  },
};

/**
 * A form in a dialog or side panel. The body scrolls; the title and buttons stay in view.
 *
 * The fields are made anew each time it opens. To empty the form while it stays open, for example
 * after "Save and add another", call `form.reset(values)` and give the fields another `key`: a
 * field with text it cannot read does not see a reset from nothing to nothing. Then put the focus in
 * the first field, because the one that had it is gone. The gallery's "Form" section shows how.
 */
export function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  onSubmit,
  submitLabel = 'Save',
  destructive = false,
  pending = false,
  submitDisabled = false,
  dirty = false,
  errors = [],
  variant = 'dialog',
  size = 'md',
  extraActions,
  initialFocus,
  finalFocus,
  children,
}: FormDialogProps) {
  const [confirming, setConfirming] = useState(false);
  const { press, isAtWork } = useOnePress();
  // What is on its way to the server can no longer be dropped.
  if (pending && confirming) setConfirming(false);

  function requestClose() {
    if (pending || isAtWork()) return;
    if (dirty) setConfirming(true);
    else onOpenChange(false);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // React passes the event on to a form around the component that opened the dialog.
    event.stopPropagation();
    // The form can still be pressed while the dialog fades out.
    if (open && !pending && !submitDisabled) press(() => onSubmit(event));
  }

  const form = (
    <PressedForm onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-1.5 border-b px-5 py-4 pr-12">
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {errors.length > 0 && (
          <ul
            role="alert"
            className="space-y-1 rounded-lg border border-destructive/50 px-3 py-2 text-destructive"
          >
            {errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        )}
        {children}
      </div>
      <div
        data-bottom-bar
        className="flex flex-wrap justify-end gap-2 border-t bg-muted/50 px-5 py-3"
      >
        {extraActions && <div className="mr-auto flex gap-2">{extraActions}</div>}
        <Button variant="outline" disabled={pending} onClick={requestClose}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant={destructive ? 'destructive' : 'default'}
          disabled={pending || submitDisabled}
          // It has the focus when it was pressed, and keeps it for when saving fails.
          focusableWhenDisabled={pending}
          className="data-disabled:opacity-50"
        >
          {pending ? 'Saving…' : submitLabel}
        </Button>
      </div>
    </PressedForm>
  );

  // Both are the same Base UI dialog underneath, so one root and one title serve either look.
  const [Content, look] =
    variant === 'sheet'
      ? [SheetContent, 'data-[side=right]:w-full']
      : [DialogContent, 'flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden'];
  return (
    <Dialog
      open={open}
      onOpenChange={(next, { reason, event }) => {
        // The second click of a double click lands outside the dialog that the first one opened.
        if (reason === 'outside-press' && event instanceof window.MouseEvent && event.detail > 1)
          return;
        if (next) onOpenChange(true);
        else requestClose();
      }}
    >
      <Content
        initialFocus={initialFocus && (() => initialFocus() ?? true)}
        finalFocus={finalFocus}
        className={cn('gap-0 p-0', look, widths[variant][size])}
      >
        {form}
      </Content>
      <ConfirmDialog
        open={open && confirming}
        onOpenChange={setConfirming}
        title="Discard your changes?"
        description="What you entered here has not been saved."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        destructive
        onConfirm={() => {
          setConfirming(false);
          onOpenChange(false);
        }}
      />
    </Dialog>
  );
}

/**
 * Leaves out the second click of a double click that opened the dialog, when the dialog is under it
 * by then. It would press whatever happens to be there, which may be a button that deletes.
 */
function PressedForm(props: ComponentProps<'form'>) {
  const wasPressed = useRef(false);
  function guard(event: MouseEvent) {
    if (event.detail <= 1) wasPressed.current = true;
    if (wasPressed.current) return;
    event.preventDefault();
    event.stopPropagation();
  }
  return <form onMouseDownCapture={guard} onClickCapture={guard} {...props} />;
}
