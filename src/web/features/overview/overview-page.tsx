import { cn } from 'cn';
import { LayoutDashboard, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState, LoadingState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { ArrangePanel } from './arrange-panel';
import { CardBoundary } from './card-boundary';
import { overviewCards } from './registry';
import { type Layout, useLayout } from './use-layout';

const known = overviewCards.map(({ id }) => id);
const entryOf = new Map(overviewCards.map((entry) => [entry.id, entry]));

export function OverviewPage() {
  const layout = useLayout(known);
  const [isArranging, setIsArranging] = useState(false);
  const shown = layout.cards?.flatMap(({ id, visible }) => {
    const entry = entryOf.get(id);
    return entry && visible ? [entry] : [];
  });
  const arrange = (
    <Button variant="outline" onClick={() => setIsArranging(true)}>
      <SlidersHorizontal aria-hidden /> Arrange cards
    </Button>
  );

  return (
    <PageShell
      title="Overview"
      description="Your money at a glance, on cards you arrange yourself."
      actions={shown && shown.length > 0 && !layout.isUnread && arrange}
    >
      {layout.isUnread && <UnreadNotice {...layout} />}
      {!shown ? (
        <LoadingState label="Loading your overview" />
      ) : shown.length === 0 ? (
        <EmptyState
          icon={LayoutDashboard}
          title="Every card is hidden"
          description="Switch on the ones you want to see here."
          action={arrange}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {shown.map((entry) => (
            // A grid, so that the card is as tall as the others in its row.
            <div
              key={entry.id}
              data-card={entry.id}
              className={cn('grid min-w-0 grid-cols-1', entry.size === 'wide' && 'md:col-span-2')}
            >
              <CardBoundary {...entry} />
            </div>
          ))}
        </div>
      )}
      <ArrangePanel
        entries={overviewCards}
        layout={layout}
        open={isArranging}
        onOpenChange={setIsArranging}
      />
    </PageShell>
  );
}

/** Over the cards in their default order, when the owner's own could not be read. */
function UnreadNotice({ isAsking, retry }: Pick<Layout, 'isAsking' | 'retry'>) {
  return (
    <div
      role="alert"
      className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-destructive/50 bg-card px-4 py-3"
    >
      <p className="max-w-prose">
        {isAsking
          ? 'Reading how you arranged your cards takes longer than usual. This is the default order.'
          : 'How you arranged your cards could not be read. This is the default order.'}
      </p>
      {!isAsking && (
        <Button variant="outline" onClick={retry}>
          Try again
        </Button>
      )}
    </div>
  );
}
