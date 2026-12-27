import { type ReactNode, useLayoutEffect, useRef } from 'react';

/**
 * The fields of a form, locked while it is saved: what is typed by then would be lost. `FormDialog`
 * does this for its own. A locked field loses the focus, and it would leave the dialog; so the focus
 * waits here and goes back once the fields can be used again.
 */
export function FormFields({ locked, children }: { locked: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const before = useRef<Element>(null);
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (locked) {
      if (!isLeftBehind(focused, box.current)) return;
      before.current = focused;
      box.current?.focus({ preventScroll: true });
      return;
    }
    // Whoever went on to something else meanwhile stays there.
    const isWaiting = focused === box.current || focused === document.body;
    if (isWaiting && before.current instanceof HTMLElement) before.current.focus();
    before.current = null;
  }, [locked]);
  return (
    <div ref={box} tabIndex={-1} className="outline-none">
      {/* A switch or checkbox is no control of the browser, so only "inert" stops it. */}
      <fieldset disabled={locked} inert={locked} className="min-w-0 space-y-4">
        {children}
      </fieldset>
    </div>
  );
}

/**
 * Whether what has the focus loses it to the lock: a field, or a button of the form that cannot be
 * used by now. A button that keeps it while disabled does not, nor does a question that the form asks.
 */
const isLeftBehind = (focused: Element | null, box: HTMLElement | null) =>
  !!box?.contains(focused) ||
  (focused instanceof HTMLButtonElement &&
    focused.disabled &&
    focused.form === box?.closest('form'));
