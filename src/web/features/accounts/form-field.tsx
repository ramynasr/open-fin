import { type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react';
import { FieldRefusal } from '@/web/lib/use-typed-value';

interface FieldProps {
  label: string;
  hint?: ReactNode;
  error?: string;
  /** Takes the props that tie the control to its label, hint and error. */
  children: (control: {
    id: string;
    'aria-describedby': string;
    'aria-invalid': boolean;
  }) => ReactNode;
}

/** A labelled control in a form, with room for a hint and for what is wrong with it. */
export function FormField({ label, hint, error: problem, children }: FieldProps) {
  const id = useId();
  const [refusal, setRefusal] = useState<string | null>(null);
  const error = refusal ?? problem;
  const noteId = `${id}note`;
  return (
    <div className="min-w-0 space-y-1.5">
      <label htmlFor={id} className="block font-medium">
        {label}
      </label>
      <FieldRefusal value={setRefusal}>
        {children({ id, 'aria-describedby': noteId, 'aria-invalid': Boolean(error) })}
      </FieldRefusal>
      <div id={noteId} className="space-y-1 text-xs text-muted-foreground empty:hidden">
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {hint && <p>{hint}</p>}
      </div>
    </div>
  );
}

/**
 * The fields of a form, locked while it is saved. A locked field loses the focus, and it would
 * leave the dialog; so the focus waits here and goes back once the fields can be used again.
 */
export function FormFields({ locked, children }: { locked: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const before = useRef<Element>(null);
  useLayoutEffect(() => {
    if (locked) {
      before.current = document.activeElement;
      box.current?.focus({ preventScroll: true });
    } else if (before.current instanceof HTMLElement) {
      before.current.focus();
      before.current = null;
    }
  }, [locked]);
  return (
    <div ref={box} tabIndex={-1} className="outline-none">
      <fieldset disabled={locked} className="min-w-0 space-y-4">
        {children}
      </fieldset>
    </div>
  );
}
