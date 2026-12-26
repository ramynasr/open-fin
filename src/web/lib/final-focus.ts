import type { DialogPopupProps } from '@base-ui/react/dialog';
import { useRef } from 'react';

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

/** Whether the owner has gone on to something outside a dialog that is closing. */
function isTaken(own: Element | null) {
  const { activeElement } = document;
  const dialog = activeElement?.closest('[role$=dialog]');
  // Not in the question that a form asked, which fades out along with it.
  if (dialog) return dialog !== own && dialog.hasAttribute('data-open');
  return activeElement !== document.body && activeElement !== standIn;
}

/**
 * Where the focus goes when a dialog closes, unless something else has it by then. The dialog fades
 * out first, and a menu that was opened meanwhile would close without the focus.
 */
export function useFinalFocus(finalFocus: FinalFocus) {
  const popup = useRef<HTMLDivElement>(null);
  return {
    ref: popup,
    finalFocus:
      typeof finalFocus === 'function'
        ? (...how: Parameters<typeof finalFocus>) =>
            isTaken(popup.current) ? false : finalFocus(...how)
        : finalFocus,
  };
}
