import { type ReactNode, useId } from 'react';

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
export function FormField({ label, hint, error, children }: FieldProps) {
  const id = useId();
  const noteId = `${id}note`;
  return (
    <div className="min-w-0 space-y-1.5">
      <label htmlFor={id} className="block font-medium">
        {label}
      </label>
      {children({ id, 'aria-describedby': noteId, 'aria-invalid': Boolean(error) })}
      <div id={noteId} className="space-y-1 text-xs text-muted-foreground empty:hidden">
        {error && <p className="text-destructive">{error}</p>}
        {hint && <p>{hint}</p>}
      </div>
    </div>
  );
}
