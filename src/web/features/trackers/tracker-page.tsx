import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { cn } from 'cn';
import { ArrowLeft, SearchX } from 'lucide-react';
import type { ReactNode } from 'react';
import { type DateRange, periodRange } from '@/shared/dates';
import type { Filter } from '@/shared/filters';
import type { Reference } from '@/shared/reference';
import type { Drill, ReportConfig } from '@/shared/reports';
import {
  type TrackerDetail,
  type TrackerFigures,
  type TrackerItem,
  type TrackerSettings,
  trackerConfig,
  trackerFilter,
} from '@/shared/trackers';
import { BarSeries } from '@/web/components/charts/charts';
import { type DataColumn, DataTable } from '@/web/components/data-table';
import { DeltaBadge } from '@/web/components/delta-badge';
import { Money } from '@/web/components/money';
import { PageShell } from '@/web/components/page-shell';
import { StatCard } from '@/web/components/stat-card';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { findPage, focusPage } from '@/web/features/accounts/use-kept-focus';
import { LinesPanel, LinesTable, RegisterLink } from '@/web/features/reports/lines-panel';
import { reportLinesOptions } from '@/web/features/reports/queries';
import { periodLabel } from '@/web/features/reports/report-search';
import { useChange } from '@/web/features/reports/use-change';
import { RunningChart } from '@/web/features/spending/running-chart';
import { spanLabel, withDates } from '@/web/features/spending/spending-search';
import { ApiError } from '@/web/lib/api';
import { formatDate, formatMonth } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { useToday } from '@/web/lib/today';
import { trackerQuery } from './queries';
import { useTrackerDialogs } from './tracker-actions';
import { MonthSoFar, StateBadge, TrackerNotes, useMoneyText } from './tracker-parts';
import { nothingOpen, type TrackerSearch } from './tracker-search';
import {
  averageNote,
  describeTracker,
  existing,
  itemNames,
  kindLabels,
  projectionNote,
} from './words';

const allTrackers = (
  <Link to="/trackers" className={buttonVariants({ variant: 'ghost' })}>
    <ArrowLeft aria-hidden /> All trackers
  </Link>
);

/** Everything about one tracker. Give it the tracker as its `key`. */
export function TrackerPage({ trackerId }: { trackerId: string }) {
  const found = useQuery(trackerQuery(useToday(), trackerId));
  const { data, isPlaceholderData } = found;
  const names = useReference();
  const { data: reference } = names;
  const navigate = useNavigate();
  const router = useRouter();
  const { ask, dialogs } = useTrackerDialogs({ onDeleted: leave, afterDelete: findPage });
  async function leave() {
    // The owner may have gone on to something else while it was being deleted.
    if (router.latestLocation.pathname !== `/trackers/${trackerId}`) return;
    await navigate({ to: '/trackers' });
    // The button that opened the dialog is gone with this page.
    focusPage();
  }

  const status = found.error instanceof ApiError ? found.error.status : null;
  // An id that is not one gets a 400, which to the owner is the same.
  if (status === 404 || (status === 400 && !data)) {
    return (
      <PageShell title="Tracker">
        <EmptyState
          icon={SearchX}
          title="No such tracker"
          description="It may have been deleted."
          action={
            <Link to="/trackers" className={buttonVariants()}>
              See your trackers
            </Link>
          }
        />
      </PageShell>
    );
  }
  function retry() {
    if (found.isError) void found.refetch();
    if (names.isError) void names.refetch();
  }
  if (!data || !reference) {
    return (
      <PageShell title="Tracker" actions={allTrackers}>
        {found.isError || names.isError ? (
          <ErrorState title="The tracker could not load" onRetry={retry} />
        ) : (
          <LoadingState label="Loading the tracker" />
        )}
      </PageShell>
    );
  }

  const { tracker } = data;
  const { name, settings, figures } = tracker;
  return (
    <PageShell
      title={name}
      description={settings && !tracker.problem ? describeTracker(settings, reference) : undefined}
      actions={
        <>
          {allTrackers}
          <Button variant="outline" onClick={() => ask({ name: 'edit', tracker })}>
            Edit
          </Button>
          <Button variant="outline" onClick={() => ask({ name: 'delete', tracker })}>
            Delete
          </Button>
        </>
      }
    >
      <div
        // Until the figures of a new day are here, they are those of the day before.
        inert={isPlaceholderData}
        aria-busy={isPlaceholderData}
        className={cn('space-y-6', isPlaceholderData && 'opacity-60')}
      >
        <div className="space-y-1.5 empty:hidden">
          <TrackerNotes tracker={tracker} isDetail />
        </div>
        {settings && figures && (
          <Details
            detail={data}
            settings={existing(settings, reference)}
            figures={figures}
            reference={reference}
          />
        )}
      </div>
      {dialogs}
    </PageShell>
  );
}

interface DetailsProps {
  detail: TrackerDetail;
  settings: TrackerSettings;
  figures: TrackerFigures;
  reference: Reference;
}

function Details({ detail, settings, figures, reference }: DetailsProps) {
  const { month, range, since, running } = detail;
  const { currency, monthlyTarget: target } = settings;
  const { spent, average, averageSoFar, projection, months, comparison } = figures;
  const text = useMoneyText(currency);
  const change = useChange(currency, false, { marksNew: true })(spent, averageSoFar);
  const navigate = useNavigate();
  const open = readOpen(useSearch({ from: '/trackers/$trackerId' }), detail, settings, reference);
  const show = (search: TrackerSearch) =>
    void navigate({
      to: '/trackers/$trackerId',
      params: { trackerId: detail.tracker.id },
      search: { ...nothingOpen, ...search },
      resetScroll: false,
    });
  const count = comparison.spans.length;
  const usual = `Average of ${count === 1 ? '1 month' : `${count} months`}`;
  const firstDay = periodRange(months[0]?.month ?? month).from;

  return (
    <>
      <section aria-label="This month" className="grid gap-3 lg:grid-cols-2">
        <div className="space-y-3 rounded-xl border bg-card p-4">
          <MonthSoFar
            label={`${formatMonth(month)} so far`}
            figures={figures}
            currency={currency}
            target={target}
          />
          <StateBadge figures={figures} target={target} />
          {averageSoFar !== null && (
            <p className="text-muted-foreground">
              <DeltaBadge {...change} /> against <Money amount={averageSoFar} currency={currency} />{' '}
              by this day of the month, on average
            </p>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Headline label="Average month" note={averageNote(settings, figures)}>
            {average === null ? 'Not yet' : <Money amount={average} currency={currency} />}
          </Headline>
          <Headline label="Month heading for" note={projectionNote(figures)}>
            <Money amount={projection.amount} currency={currency} />
          </Headline>
        </div>
      </section>

      <div className="grid gap-3 lg:grid-cols-2">
        <Panel title="Last twelve months">
          <BarSeries
            label="Spent by month"
            heading="Month"
            data={months.map(({ month: key, amount }) => ({
              key,
              label: periodLabel(key),
              value: amount,
            }))}
            target={target === null ? undefined : { label: 'Target', value: target }}
            formatValue={text(true)}
            formatTick={text(false)}
            onSelect={({ key }) => {
              if (months.some((bar) => bar.month === key && bar.amount !== null)) {
                show({ month: key });
              }
            }}
            className="h-52"
          />
          {since && since > firstDay && (
            <p className="text-xs text-muted-foreground">
              Records begin on {formatDate(since)}, so there is nothing before that day.
            </p>
          )}
        </Panel>
        <Panel title={`${formatMonth(month)}, day by day`}>
          {running ? (
            <RunningChart
              label="Spent so far, day by day"
              section={{ currency, running }}
              period={month}
              names={{ current: periodLabel(month), compared: usual }}
              onSelect={(until) => show({ until })}
            />
          ) : (
            <p className="py-8 text-center text-muted-foreground">
              Nothing spent on this in {currency}, this month or in those before.
            </p>
          )}
        </Panel>
      </div>

      <ItemsTable
        {...{ detail, settings, reference }}
        isCompared={count > 0}
        onOpen={(item) => show({ item })}
      />
      <MonthLines settings={settings} range={range} count={figures.count} />
      <LinesPanel
        title={open?.title ?? ''}
        config={trackerConfig(settings.kind)}
        filter={open?.filter ?? {}}
        drill={open ? { currency, period: open.period } : null}
        onClose={() => show({})}
      />
    </>
  );
}

const Headline = ({
  label,
  note,
  children,
}: {
  label: string;
  note: string;
  children: ReactNode;
}) => (
  <div className="flex flex-col gap-1">
    <StatCard label={label} value={children} />
    <p className="px-1 text-xs text-muted-foreground">{note}</p>
  </div>
);

const Panel = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
    <h2 className="text-base">{title}</h2>
    {children}
  </section>
);

/** The figure whose lines are open: a month, the days up to one, or an item. */
function readOpen(
  { month, until, item }: TrackerSearch,
  { month: current, range, tracker }: TrackerDetail,
  settings: TrackerSettings,
  reference: Reference,
): { title: string; filter: Filter; period?: string } | null {
  const over = (dates: DateRange, own = settings) => withDates(trackerFilter(own), dates);
  // An old link can name a month, a day or an item that is no longer part of this.
  if (month && tracker.figures?.months.some((bar) => bar.month === month)) {
    const { from, to } = periodRange(month);
    const dates = month === current ? range : { from, to };
    return { title: tracker.name, filter: over(dates), period: month };
  }
  if (until && until >= range.from && until <= range.to) {
    return { title: tracker.name, filter: over({ from: range.from, to: until }) };
  }
  if (item && settings.itemIds.includes(item)) {
    const own = { ...settings, itemIds: [item] };
    return { title: itemNames(own, reference)[0] ?? tracker.name, filter: over(range, own) };
  }
  return null;
}

function ItemsTable({
  detail: { items },
  settings,
  reference,
  isCompared,
  onOpen,
}: Pick<DetailsProps, 'detail' | 'settings' | 'reference'> & {
  isCompared: boolean;
  onOpen: (id: string) => void;
}) {
  const { kind, currency } = settings;
  const change = useChange(currency, false, { marksNew: true });
  const nameOf = (id: string) => itemNames({ kind, itemIds: [id] }, reference)[0] ?? 'Unknown';
  const money = (amount: number) => <Money amount={amount} currency={currency} />;
  const within = (item: TrackerItem) =>
    item.within && (
      <span className="block text-xs text-muted-foreground">
        Already counted in {nameOf(item.within)}
      </span>
    );
  const columns: DataColumn<TrackerItem>[] = [
    {
      id: 'name',
      header: kindLabels[kind],
      value: ({ id }) => nameOf(id),
      cell: (item) => (
        <>
          {nameOf(item.id)}
          {within(item)}
        </>
      ),
      width: 220,
    },
    {
      id: 'spent',
      header: 'This month',
      numeric: true,
      value: ({ spent }) => spent,
      cell: ({ spent }) => money(spent),
    },
  ];
  if (isCompared) {
    columns.push(
      {
        id: 'average',
        header: 'Average by this day',
        numeric: true,
        value: ({ averageSoFar }) => averageSoFar,
        cell: ({ averageSoFar }) => money(averageSoFar ?? 0),
        width: 200,
      },
      {
        id: 'change',
        header: 'Difference',
        numeric: true,
        cell: ({ spent, averageSoFar }) => <DeltaBadge {...change(spent, averageSoFar)} />,
      },
    );
  }
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-base">What it is made of</h2>
        {kind === 'tag' && items.length > 1 && (
          <p className="text-xs text-muted-foreground">
            A line with several of these tags is in each of them, and once in the total.
          </p>
        )}
      </div>
      <DataTable
        label="What this month is made of"
        rows={items}
        columns={columns}
        getRowId={({ id }) => id}
        getRowLabel={({ id }) => nameOf(id)}
        onRowActivate={({ id }) => onOpen(id)}
        renderCard={(item) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="truncate font-medium">{nameOf(item.id)}</div>
              {within(item)}
            </div>
            <div className="shrink-0 text-right">
              <div>{money(item.spent)}</div>
              {isCompared && <DeltaBadge {...change(item.spent, item.averageSoFar)} />}
            </div>
          </div>
        )}
      />
    </section>
  );
}

/** The lines that make up this month. */
function MonthLines({
  settings,
  range,
  count,
}: {
  settings: TrackerSettings;
  range: DateRange;
  count: number;
}) {
  const { currency } = settings;
  const config: ReportConfig = trackerConfig(settings.kind);
  const filter = withDates(trackerFilter(settings), range);
  const drill: Drill = { currency };
  const lines = useInfiniteQuery(reportLinesOptions(useToday(), config, filter, drill));
  const first = lines.data?.pages[0];
  return (
    <section className="space-y-3">
      <h2 className="text-base">Transactions, {spanLabel(range.from.slice(0, 7), range)}</h2>
      {count === 0 ? (
        <p className="text-muted-foreground">
          Nothing spent on this in {currency} so far this month.
        </p>
      ) : (
        <>
          <LinesTable
            label="Transactions of this month"
            currency={currency}
            lines={lines}
            className="max-h-[60dvh]"
          />
          {first && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <RegisterLink {...{ config, filter, drill, first }} />
            </div>
          )}
        </>
      )}
    </section>
  );
}
