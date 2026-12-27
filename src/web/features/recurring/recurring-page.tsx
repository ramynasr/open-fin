import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { CalendarCheck, CalendarSync, Plus } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { addDays } from '@/shared/dates';
import { type Occurrence, seriesKinds } from '@/shared/recurring';
import { FailedRefresh } from '@/web/components/figures';
import { PageShell } from '@/web/components/page-shell';
import { SegmentedControl } from '@/web/components/segmented-control';
import { EmptyState, ErrorState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { useToday } from '@/web/lib/today';
import { useKeptFocus } from '../accounts/use-kept-focus';
import { DetectedTable } from './detected-table';
import { useRecurringDialogs } from './dialogs';
import { kindLabels } from './labels';
import { OccurrenceTable, SectionHeading } from './occurrence-table';
import { detectedQuery, occurrencesQuery, seriesQuery } from './queries';
import { SeriesTable } from './series-table';
import { RecurringTotals } from './totals';

/** How far ahead the page looks. The first is what it opens with. */
export const reaches = ['30', '60', '90'] as const;
const reachOptions = reaches.map((value) => ({ value, label: `${value} days` }));
/** How long what was paid stays on the page. */
const paidDays = 30;

type SectionKey = 'overdue' | Occurrence['kind'] | 'paid';
const sectionLabels: Record<SectionKey, string> = {
  overdue: 'Overdue',
  ...(Object.fromEntries(seriesKinds.map((kind) => [kind, kindLabels[kind][1]])) as Record<
    Occurrence['kind'],
    string
  >),
  paid: `Paid in the last ${paidDays} days`,
};
const sectionOrder = Object.keys(sectionLabels) as SectionKey[];
const keyOf = ({ status, overdue, kind }: Occurrence): SectionKey =>
  status === 'paid' ? 'paid' : overdue ? 'overdue' : kind;

export function RecurringPage() {
  const { view = 'upcoming', days = reaches[0] } = useSearch({ from: '/recurring/' });
  const navigate = useNavigate({ from: '/recurring/' });
  const series = useQuery(seriesQuery);
  const currentDay = useToday();
  const today = series.data?.today ?? currentDay;
  const until = addDays(today, Number(days));
  // One answer for what is open and what is paid: with two, a date that changes from one to the
  // other is in both for a moment, or in neither.
  const occurrences = useQuery(
    occurrencesQuery({ settledFrom: addDays(today, -paidDays), to: until }),
  );

  // It is an offer, so the page works without it, and says that it failed only where it is shown.
  const detected = useQuery(detectedQuery);
  const found = useMemo(() => detected.data?.detected ?? [], [detected.data]);

  const box = useRef<HTMLElement>(null);
  const restingPlace = () => box.current?.querySelector<HTMLElement>('[role=grid]') ?? box.current;
  const { ask, dialogs } = useRecurringDialogs({ restingPlace });

  const sections = useMemo(() => {
    const byStatus = Map.groupBy(occurrences.data?.occurrences ?? [], ({ status }) => status);
    const paidOn = ({ transaction }: Occurrence) => transaction?.date ?? '';
    const recent = (byStatus.get('paid') ?? []).sort((a, b) => (paidOn(a) < paidOn(b) ? 1 : -1));
    const groups = Map.groupBy([...(byStatus.get('open') ?? []), ...recent], keyOf);
    return sectionOrder.flatMap((key) => {
      const rows = groups.get(key);
      return rows ? [{ key, rows }] : [];
    });
  }, [occurrences.data]);
  const upcoming = useMemo(() => sections.flatMap(({ rows }) => rows), [sections]);
  const all = useMemo(() => {
    const rows = series.data?.series ?? [];
    return [...rows.filter(({ ended }) => !ended), ...rows.filter(({ ended }) => ended)];
  }, [series.data]);
  const keepsFocus = useKeptFocus({ series: all, found, upcoming }[view], restingPlace);

  const toSeries = (seriesId: string) =>
    void navigate({ to: '/recurring/$seriesId', params: { seriesId } });
  const add = (
    <Button onClick={() => ask({ name: 'add' })}>
      <Plus aria-hidden /> Add recurring
    </Button>
  );
  const failed = [series, occurrences].find(({ data, error }) => error && !data);
  const error = failed && (
    <ErrorState
      title="What repeats could not load"
      error={failed.error}
      onRetry={() => {
        for (const query of [series, occurrences]) if (query.isError) void query.refetch();
      }}
    />
  );
  const isEmpty = series.data?.series.length === 0;

  const hasViews = !isEmpty || found.length > 0 || view === 'found';
  const toolbar = hasViews && (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      <SegmentedControl
        label="Show"
        options={[
          { value: 'upcoming', label: 'Upcoming' },
          { value: 'series', label: 'All series' },
          ...(found.length > 0 || view === 'found'
            ? [{ value: 'found' as const, label: `Found (${found.length})` }]
            : []),
        ]}
        value={view}
        onChange={(next) =>
          void navigate({
            search: (old) => ({ ...old, view: next === 'upcoming' ? undefined : next }),
            resetScroll: false,
          })
        }
      />
      {view === 'upcoming' && (
        <SegmentedControl
          label="How far ahead"
          options={reachOptions}
          value={days}
          onChange={(next) =>
            void navigate({
              search: (old) => ({ ...old, days: next === reaches[0] ? undefined : next }),
              resetScroll: false,
            })
          }
        />
      )}
    </div>
  );
  const nothingYet = (
    <EmptyState
      icon={CalendarSync}
      title="Nothing repeats yet"
      description="Add your rent, pay or a subscription. Open Fin then shows when it is due, and links the transactions that pay it."
      action={
        <>
          {add}
          {found.length > 0 && (
            <Button
              variant="outline"
              onClick={() => void navigate({ search: { view: 'found' }, resetScroll: false })}
            >
              See what was found
            </Button>
          )}
        </>
      }
    />
  );

  return (
    <PageShell
      title="Recurring"
      description="Bills, subscriptions and income that repeat."
      actions={!isEmpty && add}
    >
      {/* What was found is an offer, and only one view has it. */}
      <FailedRefresh of={[series, occurrences, ...(view === 'found' ? [detected] : [])]} />
      {series.data && !isEmpty && (
        <RecurringTotals totals={series.data.totals} today={series.data.today} />
      )}
      <section
        ref={box}
        tabIndex={-1}
        aria-label="What repeats"
        className="outline-none"
        {...keepsFocus}
      >
        {view === 'series' ? (
          <SeriesTable
            rows={all}
            onAsk={ask}
            onOpen={({ id }) => toSeries(id)}
            loading={series.isPending}
            error={error}
            empty={nothingYet}
            toolbar={toolbar}
          />
        ) : view === 'found' ? (
          <DetectedTable
            rows={found}
            onAsk={ask}
            loading={detected.isPending}
            error={
              detected.error &&
              !detected.data && (
                <ErrorState
                  title="Your payments could not be searched"
                  error={detected.error}
                  onRetry={() => void detected.refetch()}
                />
              )
            }
            toolbar={toolbar}
          />
        ) : (
          <OccurrenceTable
            label="Upcoming"
            rows={upcoming}
            today={today}
            sectionOf={(row) => {
              const key = keyOf(row);
              const label = sectionLabels[key];
              // Money in and money out come together in the others, where a sum says nothing.
              if (key === 'overdue' || key === 'paid') return { key, label };
              const rows = sections.find((section) => section.key === key)?.rows ?? [];
              return { key, label: <SectionHeading label={label} rows={rows} /> };
            }}
            onAsk={ask}
            onOpen={({ seriesId }) => toSeries(seriesId)}
            stale={occurrences.isPlaceholderData}
            loading={
              series.isPending ||
              occurrences.isPending ||
              // That nothing is due sooner says nothing about the days that were asked for.
              (occurrences.isPlaceholderData && upcoming.length === 0)
            }
            error={error}
            empty={
              isEmpty ? (
                nothingYet
              ) : (
                <EmptyState
                  icon={CalendarCheck}
                  title={`Nothing is due in the next ${days} days`}
                  description="Look further ahead, or see all series."
                />
              )
            }
            toolbar={toolbar}
          />
        )}
      </section>
      {dialogs}
    </PageShell>
  );
}
