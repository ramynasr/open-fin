import { type ChangeEvent, useEffect, useRef, useState } from 'react';

interface TypedValue<T> {
  value: T | null;
  onChange: (value: T | null) => void;
  format: (value: T) => string;
  /** Null when the text is not clearly a value. */
  parse: (text: string) => T | null;
  /** What to tell someone whose text cannot be read. */
  hint: string;
}

/**
 * For a field where a value such as an amount or a date is typed as text. The text stays as typed
 * until the field is left. While it cannot be read the value is null, and the browser refuses to
 * submit the form around it, so that a typing mistake is never saved as an empty field.
 */
export function useTypedValue<T>({ value, onChange, format, parse, hint }: TypedValue<T>) {
  const ref = useRef<HTMLInputElement>(null);
  const fresh = () => ({ value, text: value === null ? '' : format(value), wasLeft: false });
  const [state, setState] = useState(fresh);
  // A value that did not come from typing replaces the text.
  if (state.value !== value) setState(fresh);

  const isUnreadable = value === null && state.text.trim() !== '';
  useEffect(() => ref.current?.setCustomValidity(isUnreadable ? hint : ''), [isUnreadable, hint]);

  return {
    ref,
    value: state.text,
    'aria-invalid': isUnreadable && state.wasLeft,
    onChange(event: ChangeEvent<HTMLInputElement>) {
      const text = event.target.value;
      const next = parse(text);
      setState({ ...state, value: next, text });
      if (next !== value) onChange(next);
    },
    onBlur: () => setState(value === null ? { ...state, wasLeft: true } : fresh),
  };
}
