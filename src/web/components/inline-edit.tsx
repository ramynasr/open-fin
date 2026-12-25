import { cn } from 'cn';
import { type KeyboardEvent, useEffect, useEffectEvent, useRef, useState } from 'react';

interface InlineEditProps {
  /** What the value is, for example "Payee". */
  label: string;
  value: string;
  /** Gets the trimmed value, and only when it changed. */
  onCommit: (value: string) => void;
  /** Shown when the value is empty. */
  placeholder?: string;
  /** Goes back to the old value when the field is left empty. */
  required?: boolean;
  className?: string;
}

const look =
  '-mx-1.5 h-7 w-[calc(100%+0.75rem)] min-w-0 rounded-md px-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset';

/**
 * Text that turns into a field when clicked. Enter or leaving the field saves, and so does a field
 * that disappears, for example because its table row scrolled away. Escape cancels.
 */
export function InlineEdit({
  label,
  value,
  onCommit,
  placeholder = 'Add',
  required = false,
  className,
}: InlineEditProps) {
  const [editing, setEditing] = useState(false);
  const returnFocus = useRef(false);

  if (editing) {
    return (
      <Field
        label={label}
        value={value}
        className={cn(look, 'bg-background', className)}
        onCommit={(next) => {
          if (next !== '' || !required) onCommit(next);
        }}
        onClose={(byKey) => {
          returnFocus.current = byKey;
          setEditing(false);
        }}
      />
    );
  }
  return (
    <button
      type="button"
      ref={(button) => {
        if (!button || !returnFocus.current) return;
        returnFocus.current = false;
        button.focus();
      }}
      aria-label={`Edit ${label}: ${value || 'empty'}`}
      className={cn(
        look,
        'cursor-text truncate hover:bg-muted',
        !value && 'text-muted-foreground',
        className,
      )}
      onClick={() => setEditing(true)}
    >
      {value || placeholder}
    </button>
  );
}

function Field({
  label,
  value,
  className,
  onCommit,
  onClose,
}: Pick<InlineEditProps, 'label' | 'value' | 'className' | 'onCommit'> & {
  onClose: (byKey: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  // A new value may arrive while the field is open, and must not look like an edit.
  const [start] = useState(value);
  const finished = useRef(false);

  function save(typed: string) {
    if (finished.current) return;
    // Saving may move the focus or remove the field, and both would save again.
    finished.current = true;
    const trimmed = typed.trim();
    if (trimmed !== start.trim()) onCommit(trimmed);
  }
  const saveOnRemoval = useEffectEvent(save);

  useEffect(() => {
    const field = ref.current;
    // Strict mode runs the cleanup below once before anyone can type.
    finished.current = false;
    field?.focus();
    field?.select();
    return () => saveOnRemoval(field?.value ?? '');
  }, []);

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Enter while composing accepts the suggestion of an input method.
    if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
    event.preventDefault();
    event.stopPropagation();
    const field = event.currentTarget;
    if (event.key === 'Enter') save(field.value);
    finished.current = true;
    // Focus goes back to the button, unless saving has sent it elsewhere.
    onClose(document.activeElement === field);
  }

  return (
    <input
      ref={ref}
      aria-label={label}
      defaultValue={start}
      className={className}
      onKeyDown={handleKeyDown}
      onBlur={(event) => {
        // Removing the field after a key press also takes focus away from it.
        if (finished.current) return;
        save(event.currentTarget.value);
        onClose(false);
      }}
    />
  );
}
