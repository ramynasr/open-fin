import { cn } from 'cn';
import { LayoutDashboard, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { ArrangePanel } from './arrange-panel';
import { CardBoundary } from './card-boundary';
import { overviewCards } from './registry';
import { useLayout } from './use-layout';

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
      actions={shown && shown.length > 0 && arrange}
    >
      {!shown ? (
        layout.isError ? (
          <ErrorState title="Your overview could not load" onRetry={layout.retry} />
        ) : (
          <LoadingState label="Loading your overview" />
        )
      ) : shown.length === 0 ? (
        <EmptyState
          icon={LayoutDashboard}
          title="Every card is hidden"
          description="Switch on the ones you want to see here."
          action={arrange}
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {shown.map((entry) => (
            // A grid, so that the card is as tall as the others in its row.
            <div
              key={entry.id}
              className={cn('grid min-w-0', entry.size === 'wide' && 'md:col-span-2')}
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
