import type { DialogPopupProps } from '@base-ui/react/dialog';
import { type RefObject, useRef } from 'react';

type FinalFocus = DialogPopupProps['finalFocus'];

let standIn: Element | null = null;

/**
 * Gives the focus to something because what had it is gone, and not because the owner went there: a
 * dialog that closes can still move it on.
 */
export function focusInstead(target: HTMLElement | null | undefined, options?: FocusOptions) {
  target?.focus(options);
  if (!target || document.activeElement !== target) return;
  standIn = target;
  target.addEventListener(
    'blur',
    () => {
      standIn = null;
    },
    { once: true },
  );
}

/** Whether the owner has gone on to something outside a dialog or a menu that is closing. */
function isTaken(own: Element | null, opener?: Element | null) {
  const { activeElement } = document;
  if (own?.contains(activeElement) || (opener && activeElement === opener)) return false;
  const dialog = activeElement?.closest('[role$=dialog]');
  // The question that a form asked, from inside it, fades out along with it. Any other dialog that is
  // closing was opened later, and gives the focus back itself.
  if (dialog) return dialog.hasAttribute('data-open') || !dialog.hasAttribute('data-nested');
  return activeElement !== document.body && activeElement !== standIn;
}

/**
 * Where the focus goes when a dialog or a menu closes, unless something else has it by then. It fades
 * out first, and a menu that was opened meanwhile would close without the focus.
 *
 * `opener` is the button of a menu, when the focus goes elsewhere: pressing it again closes the menu, and
 * leaves the focus on it.
 */
export function useFinalFocus(finalFocus: FinalFocus, opener?: RefObject<Element | null>) {
  const popup = useRef<Element>(null);
  return {
    // Kept once it is gone, as that is when it is asked for.
    ref: (element: Element | null) => {
      if (element) popup.current = element;
    },
    finalFocus:
      typeof finalFocus === 'function'
        ? (...how: Parameters<typeof finalFocus>) =>
            isTaken(popup.current, opener?.current) ? false : finalFocus(...how)
        : finalFocus,
  };
}
