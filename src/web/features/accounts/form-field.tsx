import { type ReactNode, useLayoutEffect, useRef } from 'react';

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
