import { useSearch } from '@tanstack/react-router';
import { cn } from 'cn';
import { ChartColumn } from 'lucide-react';
import { useRef } from 'react';
import { type Drill, drillToParams } from '@/shared/reports';
import type { ChartKind, ReportView } from '@/shared/saved-reports';
import { Money, useAmountsHidden } from '@/web/components/money';
import { PageShell } from '@/web/components/page-shell';
import { StatCard } from '@/web/components/stat-card';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { describeRange } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { useUrlFilter } from '@/web/lib/url-filter';
import { ComparisonCards, ComparisonChart, ComparisonNote, ComparisonTable } from './comparison';
import { useOpenDetail, wholeGroup } from './detail-search';
import { LeftOutNotice } from './left-out';
import { LinesPanel } from './lines-panel';
import { useReport } from './queries';
import { type FigureProps, ReportChart } from './report-chart';
import { ReportControls } from './report-controls';
import { ReportMatrix } from './report-matrix';
import {
  canBeDonut,
  currencyNames,
  datesOf,
  dayOf,
  describeFilter,
  describeReport,
  drillFilter,
  drillTitle,
  lowerFirst,
  noDrill,
  readRequest,
  readSearch,
  typeLabels,
} from './report-search';
import { GroupTable, NetTable } from './report-table';
import { PinnedReports, ReportActions, useOpenReport } from './saved-actions';

export function ReportsPage() {
  const isHidden = useAmountsHidden();
  const search = useSearch({ from: '/reports/' });
  const { config, filter, compare } = readRequest(search);
  const report = useReport(config, filter, compare);
  const state = readSearch(search, dayOf(report.data));
  const { saved, isMissing } = useOpenReport(search.saved);
  const [, change] = useUrlFilter();
  const { isOther } = state;
  // Only the report itself says which dates it compares, so its lines have to wait for it.
  const loaded = report.isPlaceholderData ? undefined : report.data;
  const linesOf = compare ? loaded && drillFilter(filter, loaded, isOther) : filter;
  const drill = linesOf ? state.drill : null;
  // Until the report is there, it is not known whether there are records to compare with.
  const isCompared = Boolean(compare && (!report.data?.comparison || report.data.comparison.other));
  const { data: reference } = useReference();
  // Only the figures tell whether there is a donut to offer.
  const hasDonut = !report.data || canBeDonut(report.data);
  const charts = state.charts.filter((kind) => kind !== 'donut' || hasDonut);
  const chart = charts.includes(state.chart) ? state.chart : 'bars';

  const openDetail = useOpenDetail();
  const { type, by, excluded } = config;
  const showLines = (next: Drill | null, isOther = false) =>
    change((previous) => previous, {
      ...noDrill,
      ...(next && drillToParams(next)),
      of: isOther ? 'other' : undefined,
    });
  /**
   * A category, payee or tag has a page of its own, which has no comparison. Any other figure opens its
   * lines, and so does every figure of a report that is compared.
   */
  function open(next: Drill, isOther = false) {
    const key = isCompared ? null : wholeGroup(next);
    if (key && by !== 'account' && type !== 'net') openDetail({ by, key, type, filter, excluded });
    else showLines(next, isOther);
  }

  return (
    <PageShell
      title={saved?.name ?? 'Reports'}
      description={
        saved
          ? `Saved report: ${lowerFirst(describeReport(saved.config ?? state.saved))}.`
          : 'Spending, income and net income over any period.'
      }
      actions={
        <div className="contents print:hidden">
          <ReportActions search={search} state={state} saved={saved} isCompared={isCompared} />
        </div>
      }
    >
      <PinnedReports openId={saved?.id} />
      {isMissing && (
        <p role="status" className="mb-4 rounded-lg border bg-card px-3 py-2">
          The saved report of this link was deleted. Its settings are in the link, so here it is all
          the same.
        </p>
      )}
      {saved?.config === null && (
        <p role="alert" className="mb-4 rounded-lg border border-destructive/50 bg-card px-3 py-2">
          What was saved as “{saved.name}” can no longer be read, so this is a new report. Save your
          changes to replace it, or delete it.
        </p>
      )}
      {/* The tables only draw the rows in sight, which on paper would pass for all of them. */}
      <p className="mb-5 hidden print:block">
        {describeReport(state.saved)}. {describeRange(filter.dates)}
        {report.data && !report.isPlaceholderData && `: ${datesOf(report.data)}`}.{' '}
        {describeFilter(filter, reference, isHidden)}. This page has totals only on paper. For the
        chart and every row, choose Export, then Print view.
      </p>
      <div className="print:hidden">
        <ReportControls
          state={{ ...state, charts, chart }}
          isCompared={isCompared}
          onChange={(filter, own) => change(filter, { ...own, ...noDrill })}
        />
      </div>
      {config.type !== 'net' && !isCompared && state.charts.includes('donut') && !hasDonut && (
        <p className="mb-3 text-xs text-muted-foreground print:hidden">
          No donut here: a group below zero has no share of the whole.
        </p>
      )}
      {report.data ? (
        <div
          // What is still shown belongs to the settings from before.
          inert={report.isPlaceholderData}
          aria-busy={report.isPlaceholderData}
          className={cn('space-y-10', report.isPlaceholderData && 'opacity-60')}
        >
          {report.data.excluded === 'show' && <LeftOutNotice report={report.data} />}
          <ComparisonNote report={report.data} />
          {report.data.currencies.map((section) => (
            <CurrencySection
              key={section.currency}
              report={report.data}
              section={section}
              chart={chart}
              view={state.view}
              onDrill={open}
            />
          ))}
          {report.data.currencies.length === 0 && (
            <EmptyState
              icon={ChartColumn}
              title="Nothing to report"
              description="No lines match these dates and filters. Try a longer period or fewer filters."
            />
          )}
        </div>
      ) : report.isError ? (
        <ErrorState title="The report could not load" onRetry={() => void report.refetch()} />
      ) : (
        <LoadingState label="Loading the report" />
      )}
      <LinesPanel
        title={drill ? drillTitle(drill, report.data, typeLabels[config.type]) : ''}
        config={config}
        filter={linesOf ?? filter}
        drill={drill}
        onClose={() => showLines(null)}
      />
    </PageShell>
  );
}

interface SectionProps extends FigureProps {
  chart: ChartKind;
  view: ReportView;
}

function CurrencySection({ chart, view, ...props }: SectionProps) {
  const { report, section } = props;
  const { currency, total } = section;
  const table = useRef<HTMLDivElement>(null);
  const isNet = report.type === 'net';
  const isApart = report.refunds === 'separate' && report.type !== 'income';
  const card = (label: string, amount: number) => (
    <StatCard label={label} value={<Money amount={amount} currency={currency} />} />
  );
  const isCompared = Boolean(report.comparison?.other);
  const Table = isCompared
    ? ComparisonTable
    : isNet
      ? NetTable
      : view === 'matrix'
        ? ReportMatrix
        : GroupTable;
  return (
    <section aria-label={currencyNames[currency]} className="space-y-5">
      {report.currencies.length > 1 && <h2 className="text-lg">{currencyNames[currency]}</h2>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {isCompared ? (
          <ComparisonCards {...props} />
        ) : (
          <>
            {isNet && card('Income', total.income)}
            {isNet && card('Spending', total.spending)}
            {!isNet && card(`Total ${typeLabels[report.type].toLowerCase()}`, total.amount)}
            {isApart && card('Refunds', total.refunds)}
            {isNet && card('Net income', total.amount)}
          </>
        )}
      </div>
      <button
        type="button"
        className="sr-only rounded-md bg-primary text-primary-foreground focus:not-sr-only focus:px-3 focus:py-2 print:hidden"
        onClick={() => table.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus()}
      >
        Skip to the table
      </button>
      <div className="rounded-xl border bg-card p-4 print:hidden">
        {isCompared ? <ComparisonChart {...props} /> : <ReportChart {...props} chart={chart} />}
      </div>
      <div ref={table} className="print:hidden">
        {/* The column a table was sorted by is not one of another type of report. */}
        <Table key={report.type} {...props} />
      </div>
    </section>
  );
}
