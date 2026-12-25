import { type FocusEvent, useEffect, useRef } from 'react';

/**
 * Rows of the plan carry the name of their place as `data-place`. A change can put a row in another list
 * or make a new one of it, and the browser then drops the focus.
 */
export const itemPlace = (categoryId: string) => `item ${categoryId}`;

/** What can take the focus in a place: its last button, or what unfolds it. */
export function findPlace(name: string): HTMLElement | null {
  const places = [...document.querySelectorAll<HTMLElement>('[data-place]')].filter(
    ({ dataset }) => dataset.place === name,
  );
  const place = places.find((each) => !each.closest('details:not([open])')) ?? places[0];
  const folded = place?.closest('details:not([open])')?.querySelector('summary');
  return folded ?? [...(place?.querySelectorAll<HTMLElement>('button') ?? [])].at(-1) ?? null;
}

const isInMenu = (element: Element | null) => Boolean(element?.closest('[role=menu]'));

/** Gives the focus back to the place that had it, once a change is done. Spread it around the places. */
export function useKeptPlace(shown: unknown, isBusy: boolean) {
  const last = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only what is shown anew moves a place
  useEffect(() => {
    const { activeElement } = document;
    const isLost = activeElement === document.body || isInMenu(activeElement);
    if (!isBusy && isLost && last.current !== null) findPlace(last.current)?.focus();
  }, [shown, isBusy]);
  return {
    onFocus({ target, currentTarget }: FocusEvent) {
      // The menu of a place is drawn elsewhere, and is still about that place.
      if (!currentTarget.contains(target)) return;
      last.current = target.closest<HTMLElement>('[data-place]')?.dataset.place ?? null;
    },
    onBlur({ target, relatedTarget }: FocusEvent) {
      if (isInMenu(target) || isInMenu(relatedTarget as Element | null)) return;
      const left = last.current;
      setTimeout(() => {
        // What was removed or switched off lost the focus. The owner did not take it away.
        const isLost = !target.isConnected || target.matches(':disabled');
        if (!isLost && last.current === left && !target.contains(document.activeElement)) {
          last.current = null;
        }
      });
    },
  };
}
