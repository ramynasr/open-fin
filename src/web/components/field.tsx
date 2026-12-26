import { type ReactNode, useId, useState } from 'react';
import { FieldRefusal } from '@/web/lib/use-typed-value';

export interface ControlProps {
  id: string;
  'aria-describedby': string | undefined;
  'aria-invalid': boolean;
}

export interface FieldProps {
  label: string;
  hint?: ReactNode;
  /** What is wrong with it. False, null and empty text are no error. */
  error?: ReactNode;
  /**
   * A function that gives the control the props that tie it to its label and note. A picker names
   * itself for screen readers, so it needs none of them and goes in as it is.
   */
  children: ReactNode | ((control: ControlProps) => ReactNode);
}

/** A control in a form with its label, a hint, and what is wrong with it. */
export function Field({ label, hint, error: problem, children }: FieldProps) {
  const id = useId();
  const [refusal, setRefusal] = useState<string | null>(null);
  // To the form, text that cannot be read is nothing. That there is something wrong with it says more.
  const error = refusal ?? problem;
  const noteId = `${id}note`;
  const isTied = typeof children === 'function';
  const hasNote = Boolean(hint || error);
  return (
    <div className="min-w-0 space-y-1.5">
      {isTied ? (
        <label htmlFor={id} className="block font-medium">
          {label}
        </label>
      ) : (
        <div aria-hidden className="font-medium">
          {label}
        </div>
      )}
      {/* Pickers bring hidden inputs along, which must not add to the space below. */}
      <div>
        <FieldRefusal value={setRefusal}>
          {isTied
            ? children({
                id,
                'aria-describedby': hasNote ? noteId : undefined,
                'aria-invalid': Boolean(error),
              })
            : children}
        </FieldRefusal>
      </div>
      {hasNote && (
        <div id={noteId} className="space-y-1 text-xs text-muted-foreground">
          {error && (
            <div role="alert" className="text-destructive">
              {error}
            </div>
          )}
          {hint && <div>{hint}</div>}
        </div>
      )}
    </div>
  );
}
