import { Link, useSearch } from '@tanstack/react-router';
import { cn } from 'cn';
import { ChartColumn } from 'lucide-react';
import { type DateRange, periodOf, periodRange } from '@/shared/dates';
import {
  reportIn,
  type Summary,
  type SummaryUnit,
  summaryConfigs,
  summaryPeriod,
  summaryUnits,
} from '@/shared/summary';
import { PageShell } from '@/web/components/page-shell';
import { SegmentedControl } from '@/web/components/segmented-control';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { PeriodSwitcher } from '@/web/features/spending/period-switcher';
import { PeriodToCome } from '@/web/features/spending/period-to-come';
import { samePlace, withDates } from '@/web/features/spending/spending-search';
import { formatMonth } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { useToday } from '@/web/lib/today';
import { useUrlFilter } from '@/web/lib/url-filter';
import { ComparisonNote } from './comparison';
import { LinesPanel } from './lines-panel';
import { useSummary } from './queries';
import { Setting } from './report-controls';
import { drillTitle, typeLabels } from './report-search';
import { nothingOpen, openFigure, readSearch, type SummaryState, usual } from './summary-search';
import { SummarySection } from './summary-section';

const texts = {
  month: { title: 'Monthly summary', description: 'How the month went, and what was different.' },
  year: { title: 'Year in review', description: 'How the year went, month by month.' },
} as const;
const unitLabels = { month: 'Month', year: 'Year' } as const;
const nameOf = (period: string) => (period.length === 4 ? period : formatMonth(period));

/** One month or one year: what came in, what went out, and what was different from before. */
export function SummaryPage() {
  const { query, unit, open } = readSearch(useSearch({ from: '/reports/summary' }));
  const [, change] = useUrlFilter();
  const set = (own: Parameters<typeof change>[1]) => change((previous) => previous, own);
  const goTo = (period: string) => set({ per: undefined, period, ...nothingOpen });
  const summary = useSummary(query);
  const today = useToday();
  // The figures are of the day the server made them, which says which period this is.
  const on = summary.data?.today ?? today;
  const answered = summary.isPlaceholderData ? undefined : summary.data?.period;
  const period = answered ?? summaryPeriod(query, on);
  const reference = useReference();
  // Both, so that nothing moves when the names arrive.
  const data = reference.data && summary.data;
  const { title, description } = texts[unit];

  function retry() {
    if (summary.isError) void summary.refetch();
    if (reference.isError) void reference.refetch();
  }
  function switchTo(next: SummaryUnit) {
    // The last month that this year reaches has often only just begun.
    const isThisYear = next === 'month' && period === periodOf(on, 'year');
    if (!query.period || isThisYear) set({ ...usual(next), ...nothingOpen });
    else goTo(samePlace(period, next, on));
  }

  return (
    <PageShell
      title={title}
      description={description}
      actions={
        <Link to="/reports" className={cn(buttonVariants({ variant: 'outline' }))}>
          <ChartColumn aria-hidden /> All reports
        </Link>
      }
    >
      <section
        aria-label="Summary settings"
        className="mb-6 flex flex-wrap items-end gap-x-6 gap-y-3 *:min-w-0"
      >
        <Setting label="Length">
          <SegmentedControl
            label="Length"
            options={summaryUnits.map((value) => ({ value, label: unitLabels[value] }))}
            value={unit}
            onChange={switchTo}
          />
        </Setting>
        <Setting label="Period">
          <PeriodSwitcher
            value={period}
            onChange={goTo}
            since={data?.since ?? null}
            max={periodOf(on, unit)}
          />
        </Setting>
      </section>
      <PeriodToCome asked={query.period} shown={answered} />
      {data ? (
        <div
          // What is still shown belongs to the period from before.
          inert={summary.isPlaceholderData}
          aria-busy={summary.isPlaceholderData}
          className={cn('space-y-10', summary.isPlaceholderData && 'opacity-60')}
        >
          {data.currencies.length > 0 && <ComparisonNote report={reportIn(data, 'net')} />}
          {data.currencies.map((section) => (
            <SummarySection
              key={section.currency}
              summary={data}
              section={section}
              reference={reference.data}
              onDrill={(drill, isOther) => set(openFigure(drill, isOther))}
            />
          ))}
          {data.currencies.length === 0 && <Nothing summary={data} onGoTo={goTo} />}
        </div>
      ) : summary.isError || reference.isError ? (
        <ErrorState title="The summary could not load" onRetry={retry} />
      ) : (
        <LoadingState label="Loading the summary" />
      )}
      {data && !summary.isPlaceholderData && (
        <SummaryLines summary={data} open={open} onClose={() => set(nothingOpen)} />
      )}
    </PageShell>
  );
}

function Nothing({ summary, onGoTo }: { summary: Summary; onGoTo: (period: string) => void }) {
  const { period, since } = summary;
  const first = since && periodOf(since, period.length === 4 ? 'year' : 'month');
  return (
    <EmptyState
      icon={ChartColumn}
      title={`Nothing in ${nameOf(period)}`}
      description="There is no income or spending in it, nor in what it is compared with."
      action={
        first &&
        first > period && (
          <Button variant="outline" onClick={() => onGoTo(first)}>
            Go to {nameOf(first)}
          </Button>
        )
      }
    />
  );
}

/** The lines behind a figure, in the panel at the side. */
function SummaryLines({
  summary,
  open,
  onClose,
}: {
  summary: Summary;
  open: SummaryState['open'];
  onClose: () => void;
}) {
  const name =
    open?.drill.part === 'income' || open?.drill.part === 'spending' ? open.drill.part : 'net';
  // The dates that the server counted, which are those of another day once the day is over.
  const { range, comparison } = summary.net;
  const dates = open?.isOther ? comparison?.other : range;
  const isKnown = dates?.from && dates.to;
  return (
    <LinesPanel
      title={open ? drillTitle(open.drill, reportIn(summary, name), typeLabels[name]) : ''}
      config={summaryConfigs(summary.period)[name]}
      filter={withDates({}, (isKnown ? dates : periodRange(summary.period)) as DateRange)}
      drill={open && isKnown ? open.drill : null}
      onClose={onClose}
    />
  );
}
