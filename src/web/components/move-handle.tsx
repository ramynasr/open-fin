import { GripVertical } from 'lucide-react';
import { type KeyboardEvent, type PointerEvent, useRef } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '@/web/components/ui/button';

interface MoveHandleProps {
  /** What is moved, for the name of the button: "Move Savings". */
  name: string;
  /** The place in the list, from 0. */
  position: number;
  /** How many the list has. */
  count: number;
  /** Shows it at another place, which `onSave` then stores. */
  onPlace: (position: number) => void;
  /** Shows it in the place of the row under the pointer: the element with this `data-row`. */
  onPlaceAt: (rowId: string) => void;
  onSave: () => void;
  /**
   * Takes hold of the active row, for a table whose `keyHelp` says so. The handle is then no Tab stop,
   * and Escape gives the focus back to the table.
   */
  shortcut?: string;
  /** Called when a drag begins. Returns what puts it back. */
  onGrab: () => () => void;
}

/**
 * Drags a row of a table or list to another place, or moves it with the arrow keys, and with Home and
 * End to either end. Escape ends a drag.
 */
export function MoveHandle(props: MoveHandleProps) {
  const button = useRef<HTMLButtonElement>(null);
  const latest = useRef(props);
  latest.current = props;

  /** Draws the move at once, so that the next event finds the rows where they are by then. */
  function show(place: () => void): boolean {
    const before = latest.current.position;
    flushSync(place);
    return latest.current.position !== before;
  }

  /**
   * After a drag, so that a key pressed next to scroll the page does not move the row again. A click on
   * the handle takes hold of it once more.
   */
  function letGo() {
    const table = props.shortcut && button.current?.closest('table');
    if (table) table.focus({ preventScroll: true });
    else button.current?.blur();
  }

  function move(event: KeyboardEvent) {
    // Ctrl and Home, for example, scroll the page.
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key === 'Escape' && props.shortcut) button.current?.closest('table')?.focus();
    const { position, count } = props;
    const next = { ArrowUp: position - 1, ArrowDown: position + 1, Home: 0, End: count - 1 }[
      event.key
    ];
    if (next === undefined) return;
    event.preventDefault();
    if (next < 0 || next >= count || !show(() => props.onPlace(next))) return;
    // The browser takes the focus off an element that moves in the page.
    button.current?.focus();
    // It may have kept the focus, and then does not come into view with it.
    button.current?.closest('[data-row]')?.scrollIntoView({ block: 'nearest' });
    latest.current.onSave();
  }

  function drag({ button: pressed }: PointerEvent) {
    if (pressed !== 0) return;
    let hasMoved = false;
    const putBack = props.onGrab();
    const listening = new AbortController();
    const { signal } = listening;
    // On the window, because the row under the pointer moves while it is dragged.
    window.addEventListener(
      'pointermove',
      ({ clientX, clientY }) => {
        const row = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>('[data-row]');
        const { row: rowId } = row?.dataset ?? {};
        if (rowId && show(() => latest.current.onPlaceAt(rowId))) hasMoved = true;
      },
      { signal },
    );
    const end = (finish: () => void) => () => {
      listening.abort();
      if (hasMoved) finish();
      letGo();
    };
    const drop = end(() => {
      ignoreNextClick();
      latest.current.onSave();
    });
    window.addEventListener('pointerup', drop, { signal });
    const cancel = end(putBack);
    // The browser took the pointer for something else, so this was no drop.
    window.addEventListener('pointercancel', cancel, { signal });
    window.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Escape') return;
        // The key is for the drag, and not for the panel around it.
        event.preventDefault();
        event.stopPropagation();
        cancel();
        const holding = new AbortController();
        const release = (event: Event) => {
          holding.abort();
          if (event.type === 'pointerup') ignoreNextClick();
        };
        window.addEventListener('pointerup', release, { signal: holding.signal });
        window.addEventListener('pointercancel', release, { signal: holding.signal });
      },
      { capture: true, signal },
    );
  }

  return (
    <Button
      ref={button}
      variant="ghost"
      size="icon"
      className="cursor-grab touch-none text-muted-foreground active:cursor-grabbing max-md:size-11"
      aria-label={`Move ${props.name}`}
      aria-keyshortcuts={props.shortcut ?? 'ArrowUp ArrowDown Home End'}
      title={
        props.shortcut
          ? `Drag, or press ${props.shortcut} and then the up and down arrow keys, Home or End`
          : 'Drag, or press the up and down arrow keys, Home or End'
      }
      tabIndex={props.shortcut ? -1 : undefined}
      onClick={() => button.current?.focus()}
      onKeyDown={move}
      onPointerDown={drag}
    >
      <GripVertical />
    </Button>
  );
}

/** A release beside the handle is a click on the row to the browser, which would open it. */
function ignoreNextClick() {
  const listening = new AbortController();
  window.addEventListener('click', (event) => event.stopPropagation(), {
    capture: true,
    signal: listening.signal,
  });
  // The click comes along with the release, or not at all.
  setTimeout(() => listening.abort());
}
