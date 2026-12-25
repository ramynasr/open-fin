import { type ReactNode, useState } from 'react';

interface HeldProps<T> {
  initial: T;
  /** Told about every change, before the field gets it back. */
  onChange: (value: T) => void;
  children: (value: T, onChange: (value: T) => void) => ReactNode;
}

/** For tests: keeps the value of the field inside it, like a form does. */
export function Held<T>({ initial, onChange, children }: HeldProps<T>) {
  const [value, setValue] = useState(initial);
  return children(value, (next) => {
    onChange(next);
    setValue(next);
  });
}
