import { useEffect, useRef } from 'react';
import { focusInstead } from '@/web/lib/final-focus';

/** For when nothing nearer is left to take the focus. */
export const findPage = () => document.querySelector('main');
export const focusPage = () => findPage()?.focus();

/**
 * Moves the focus to `target` when the element that had it is removed along with one of `items`,
 * because the browser would drop it. Spread the result on the element around the items; focus in a
 * dialog opened from there counts too.
 */
export function useKeptFocus(items: readonly unknown[], target: () => HTMLElement | null) {
  const isInside = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a change of the items removes one
  useEffect(() => {
    if (isInside.current && document.activeElement === document.body) focusInstead(target());
  }, [items]);
  return {
    onFocus: () => {
      isInside.current = true;
    },
    onBlur: () => {
      isInside.current = false;
    },
  };
}
