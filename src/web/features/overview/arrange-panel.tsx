import { cn } from 'cn';
import { useState } from 'react';
import { MoveHandle } from '@/web/components/move-handle';
import { Button } from '@/web/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/web/components/ui/sheet';
import { Switch } from '@/web/components/ui/switch';
import type { OverviewCardEntry } from './registry';
import type { Layout } from './use-layout';

interface ArrangePanelProps {
  entries: readonly OverviewCardEntry[];
  layout: Layout;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const statusTexts = {
  saving: 'Saving…',
  saved: 'Saved',
  failed: 'Your last change was not saved',
};

/** Every card in a list, to put in another order and to show or hide. Each change is sent at once. */
export function ArrangePanel({ entries, layout, open, onOpenChange }: ArrangePanelProps) {
  const [announcement, setAnnouncement] = useState('');
  const { cards = [], status } = layout;
  const titleOf = (id: string) => entries.find((entry) => entry.id === id)?.title ?? id;

  function placeAt(id: string, to: number) {
    const card = cards.find((other) => other.id === id);
    if (!card || to === -1 || cards.indexOf(card) === to) return;
    layout.place(cards.filter((other) => other !== card).toSpliced(to, 0, card));
    setAnnouncement(`${titleOf(id)} is now ${to + 1} of ${cards.length}`);
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-sm">
        <div className="space-y-1 border-b px-5 py-4 pr-12">
          <SheetTitle>Arrange cards</SheetTitle>
          <SheetDescription>
            Drag a card by its handle, or move it with the arrow keys. Switch off what you do not
            need.
          </SheetDescription>
        </div>
        <ol className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          {cards.map(({ id, visible }, position) => (
            <li
              key={id}
              data-row={id}
              className="flex items-center gap-2 rounded-md bg-popover py-1 pr-2 has-[button:active]:bg-accent"
            >
              <MoveHandle
                name={titleOf(id)}
                position={position}
                count={cards.length}
                onPlace={(to) => placeAt(id, to)}
                onPlaceAt={(rowId) =>
                  placeAt(
                    id,
                    cards.findIndex((other) => other.id === rowId),
                  )
                }
                onSave={layout.save}
                onGrab={() => () => {
                  layout.putBack();
                  setAnnouncement(`${titleOf(id)} is back in its place`);
                }}
              />
              <span className={cn('min-w-0 flex-1 truncate', !visible && 'text-muted-foreground')}>
                {titleOf(id)}
              </span>
              <Switch
                aria-label={`Show ${titleOf(id)}`}
                checked={visible}
                onCheckedChange={(isOn) =>
                  layout.store(
                    cards.map((card) => (card.id === id ? { ...card, visible: isOn } : card)),
                  )
                }
              />
            </li>
          ))}
        </ol>
        <div
          data-bottom-bar
          className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t bg-muted/50 px-5 py-3"
        >
          <Button
            variant="outline"
            onClick={() => {
              layout.store([]);
              setAnnouncement('Every card is back in its place and shown');
            }}
          >
            Put everything back
          </Button>
          <p
            aria-hidden
            className={cn(
              'text-xs',
              status === 'failed' ? 'text-destructive' : 'text-muted-foreground',
            )}
          >
            {status && statusTexts[status]}
          </p>
        </div>
        {/* A place that was not kept is not said again. */}
        <output className="sr-only">
          {status === 'failed' ? statusTexts.failed : announcement}
        </output>
      </SheetContent>
    </Sheet>
  );
}
