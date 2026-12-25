import { cn } from 'cn';
import { type KeyboardEvent, useRef, useState } from 'react';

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

function focusAndSelect(field: HTMLInputElement | null) {
  field?.focus();
  field?.select();
}

/** Text that turns into a field when clicked. Enter or leaving the field saves; Escape cancels. */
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

  function finish(next: string | null) {
    setEditing(false);
    const trimmed = next?.trim();
    if (trimmed === undefined || trimmed === value || (required && trimmed === '')) return;
    onCommit(trimmed);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Enter while composing accepts the suggestion of an input method.
    if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
    event.preventDefault();
    event.stopPropagation();
    returnFocus.current = true;
    finish(event.key === 'Enter' ? event.currentTarget.value : null);
  }

  const look = cn(
    '-mx-1.5 h-7 w-[calc(100%+0.75rem)] min-w-0 rounded-md px-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
    className,
  );
  if (editing) {
    return (
      <input
        ref={focusAndSelect}
        aria-label={label}
        defaultValue={value}
        className={cn(look, 'bg-background')}
        onKeyDown={handleKeyDown}
        onBlur={(event) => {
          // Removing the field after a key press also takes focus away from it.
          if (!returnFocus.current) finish(event.currentTarget.value);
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
      className={cn(look, 'cursor-text truncate hover:bg-muted', !value && 'text-muted-foreground')}
      onClick={() => setEditing(true)}
    >
      {value || placeholder}
    </button>
  );
}
