import { GripVertical } from 'lucide-react';
import { type KeyboardEvent, type PointerEvent, useEffect, useRef } from 'react';
import { Button } from '@/web/components/ui/button';

interface MoveHandleProps {
  name: string;
  /** The place in the group, from 0. */
  position: number;
  /** How many the group has. */
  count: number;
  /** Shows the account at another place, which `onSave` then stores. */
  onPlace: (position: number) => void;
  /** Shows the account in the place of the row under the pointer. */
  onPlaceAt: (rowId: string) => void;
  onSave: () => void;
}

/** Drags a table row to another place, or moves it with the arrow keys. */
export function MoveHandle({ name, position, count, onPlace, onPlaceAt, onSave }: MoveHandleProps) {
  const button = useRef<HTMLButtonElement>(null);
  const isMoving = useRef(false);
  const latest = useRef({ position, onPlaceAt, onSave });
  latest.current = { position, onPlaceAt, onSave };

  // The browser takes the focus off an element that moves in the page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the place has changed
  useEffect(() => {
    if (isMoving.current) button.current?.focus({ preventScroll: true });
    isMoving.current = false;
  }, [position]);

  function move(event: KeyboardEvent) {
    const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = position + step;
    if (next < 0 || next >= count) return;
    isMoving.current = true;
    onPlace(next);
    onSave();
  }

  function drag({ button: pressed }: PointerEvent) {
    if (pressed !== 0) return;
    const start = position;
    const listening = new AbortController();
    const { signal } = listening;
    // On the window, because the row under the pointer moves while it is dragged.
    window.addEventListener(
      'pointermove',
      ({ clientX, clientY }) => {
        const row = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>('[data-row]');
        if (row?.dataset.row) latest.current.onPlaceAt(row.dataset.row);
      },
      { signal },
    );
    const end = () => {
      listening.abort();
      if (latest.current.position !== start) latest.current.onSave();
    };
    window.addEventListener('pointerup', end, { signal });
    window.addEventListener('pointercancel', end, { signal });
  }

  return (
    <Button
      ref={button}
      variant="ghost"
      size="icon"
      className="cursor-grab touch-none text-muted-foreground active:cursor-grabbing max-md:size-11"
      aria-label={`Move ${name}`}
      aria-keyshortcuts="ArrowUp ArrowDown"
      title="Drag, or press the up and down arrow keys"
      onKeyDown={move}
      onPointerDown={drag}
    >
      <GripVertical />
    </Button>
  );
}
