import { type ReactNode, useId } from 'react';

interface FieldProps {
  label: string;
  hint?: ReactNode;
  error?: string;
  /**
   * Takes the props that tie the control to its label and note. A picker names itself for screen
   * readers, so it needs none of them.
   */
  children: ReactNode | ((control: ControlProps) => ReactNode);
}

interface ControlProps {
  id: string;
  'aria-describedby': string | undefined;
  'aria-invalid': boolean;
}

export function Field({ label, hint, error, children }: FieldProps) {
  const id = useId();
  const noteId = `${id}note`;
  const hasNote = Boolean(hint || error);
  return (
    <div className="min-w-0 space-y-1.5">
      {typeof children === 'function' ? (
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
        {typeof children === 'function'
          ? children({
              id,
              'aria-describedby': hasNote ? noteId : undefined,
              'aria-invalid': Boolean(error),
            })
          : children}
      </div>
      {hasNote && (
        <div id={noteId} className="space-y-1 text-xs text-muted-foreground">
          {error && <p className="text-destructive">{error}</p>}
          {hint && <p>{hint}</p>}
        </div>
      )}
    </div>
  );
}
