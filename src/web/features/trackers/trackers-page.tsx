import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Gauge, Plus } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import type { Tracker } from '@/shared/trackers';
import { FailedRefresh, FirstLoad } from '@/web/components/figures';
import { Money } from '@/web/components/money';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { RowAction, RowMenu } from '@/web/features/records/parts';
import { TrendBars } from '@/web/features/reports/trend-bars';
import { formatMonth } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { useToday } from '@/web/lib/today';
import { trackersQuery, useMoveTracker } from './queries';
import { useTrackerDialogs } from './tracker-actions';
import { Fact, MonthSoFar, StateBadge, TrackerNotes } from './tracker-parts';
import { averageNote, itemNames, projectionNote, shortList } from './words';

/** Every tracker with how this month goes. */
export function TrackersPage() {
  const list = useQuery(trackersQuery(useToday()));
  const { data } = list;
  const addButton = useRef<HTMLButtonElement>(null);
  const { ask, dialogs } = useTrackerDialogs({ afterDelete: () => addButton.current });
  const [moved, setMoved] = useState<string | null>(null);
  const move = useMoveTracker(setMoved);
  const trackers = data?.trackers ?? [];
  const add = (
    <Button ref={addButton} onClick={() => ask({ name: 'add' })}>
      <Plus aria-hidden /> Add tracker
    </Button>
  );
  return (
    <PageShell
      title="Trackers"
      description="Follow what you spend on a few things, with a target for the month if you like."
      actions={add}
    >
      <FailedRefresh of={[list]} />
      {data ? (
        trackers.length > 0 ? (
          <ul aria-label="Your trackers" className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {trackers.map((tracker, index) => (
              <li key={tracker.id} className="min-w-0">
                <TrackerCard tracker={tracker} month={data.month}>
                  <RowMenu
                    name={tracker.name}
                    autoFocus={moved === tracker.id}
                    onAutoFocus={() => setMoved(null)}
                    isBusy={move.isPending}
                  >
                    <RowAction onClick={() => ask({ name: 'edit', tracker })}>Edit…</RowAction>
                    <RowAction
                      disabled={index === 0}
                      onClick={() => move.mutate({ id: tracker.id, to: 'earlier' })}
                    >
                      Move earlier
                    </RowAction>
                    <RowAction
                      disabled={index === trackers.length - 1}
                      onClick={() => move.mutate({ id: tracker.id, to: 'later' })}
                    >
                      Move later
                    </RowAction>
                    <RowAction
                      variant="destructive"
                      onClick={() => ask({ name: 'delete', tracker })}
                    >
                      Delete…
                    </RowAction>
                  </RowMenu>
                </TrackerCard>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            icon={Gauge}
            title="No trackers yet"
            description="Choose a few categories, payees or tags, and see what you spend on them this month, where the month is heading, and what is usual."
          />
        )
      ) : (
        <FirstLoad of={[list]} title="Your trackers could not load" label="Loading your trackers" />
      )}
      {dialogs}
    </PageShell>
  );
}

function TrackerCard({
  tracker,
  month,
  children,
}: {
  tracker: Tracker;
  month: string;
  /** Its menu. */
  children: ReactNode;
}) {
  const { data: reference } = useReference();
  const { id, name, settings, figures } = tracker;
  return (
    <article
      aria-label={name}
      className="flex h-full flex-col gap-3 rounded-xl border bg-card px-4 pt-3 pb-4"
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 pt-1">
          <h2 className="text-base break-words">
            <Link
              to="/trackers/$trackerId"
              params={{ trackerId: id }}
              className="tap-text rounded-sm underline decoration-input underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              {name}
            </Link>
          </h2>
          {settings && reference && (
            <p className="text-xs break-words text-muted-foreground">
              {shortList(itemNames(settings, reference))}
            </p>
          )}
        </div>
        {children}
      </div>
      {settings && figures && (
        <>
          <MonthSoFar
            label={`${formatMonth(month)} so far`}
            figures={figures}
            currency={settings.currency}
            target={settings.monthlyTarget}
          />
          <StateBadge figures={figures} target={settings.monthlyTarget} />
          <dl className="grid grid-cols-2 gap-3">
            <Fact name="Average month" note={averageNote(settings, figures)}>
              {figures.average === null ? (
                'Not yet'
              ) : (
                <Money amount={figures.average} currency={settings.currency} />
              )}
            </Fact>
            <Fact name="Month heading for" note={projectionNote(figures)}>
              <Money amount={figures.projection.amount} currency={settings.currency} />
            </Fact>
          </dl>
          <div className="mt-auto">
            <TrendBars values={figures.months.map(({ amount }) => amount)} />
          </div>
        </>
      )}
      <TrackerNotes tracker={tracker} />
    </article>
  );
}
