import { useSearch } from '@tanstack/react-router';
import { cn } from 'cn';
import { ChartColumn } from 'lucide-react';
import type { Currency } from '@/shared/money';
import { type CurrencyReport, type Drill, drillToParams, type Report } from '@/shared/reports';
import { Money } from '@/web/components/money';
import { PageShell } from '@/web/components/page-shell';
import { StatCard } from '@/web/components/stat-card';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { useUrlFilter } from '@/web/lib/url-filter';
import { LinesPanel } from './lines-panel';
import { useReport } from './queries';
import { type FigureProps, ReportChart } from './report-chart';
import { ReportControls } from './report-controls';
import {
  type ChartKind,
  canBeDonut,
  findGroup,
  noDrill,
  partLabels,
  readSearch,
  typeLabels,
} from './report-search';
import { GroupTable, NetTable } from './report-table';

const currencyNames: Record<Currency, string> = { CAD: 'Canadian dollars', USD: 'US dollars' };

export function ReportsPage() {
  const state = readSearch(useSearch({ from: '/reports' }));
  const [, change] = useUrlFilter();
  const { config, filter, drill } = state;
  const report = useReport(config, filter);
  // Only the figures tell whether there is a donut to offer.
  const hasDonut = !report.data || canBeDonut(report.data);
  const charts = state.charts.filter((kind) => kind !== 'donut' || hasDonut);
  const chart = charts.includes(state.chart) ? state.chart : 'bars';

  const open = (next: Drill | null) =>
    change((previous) => previous, { ...noDrill, ...(next && drillToParams(next)) });

  return (
    <PageShell title="Reports" description="Spending, income and net income over any period.">
      <ReportControls
        state={{ ...state, charts, chart }}
        onChange={(filter, own) => change(filter, { ...own, ...noDrill })}
      />
      {config.type !== 'net' && state.charts.includes('donut') && !hasDonut && (
        <p className="mb-3 text-xs text-muted-foreground">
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
          {report.data.currencies.map((section) => (
            <CurrencySection
              key={section.currency}
              report={report.data}
              section={section}
              chart={chart}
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
        filter={filter}
        drill={drill}
        onClose={() => open(null)}
      />
    </PageShell>
  );
}

function CurrencySection({ chart, ...props }: FigureProps & { chart: ChartKind }) {
  const { report, section } = props;
  const { currency, total } = section;
  const isNet = report.type === 'net';
  const isApart = report.refunds === 'separate' && report.type !== 'income';
  const card = (label: string, amount: number) => (
    <StatCard label={label} value={<Money amount={amount} currency={currency} />} />
  );
  const Table = isNet ? NetTable : GroupTable;
  return (
    <section aria-label={currencyNames[currency]} className="space-y-5">
      {report.currencies.length > 1 && <h2 className="text-lg">{currencyNames[currency]}</h2>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {isNet && card('Income', total.income)}
        {isNet && card('Spending', total.spending)}
        {!isNet && card(`Total ${typeLabels[report.type].toLowerCase()}`, total.amount)}
        {isApart && card('Refunds', total.refunds)}
        {isNet && card('Net income', total.amount)}
      </div>
      <div className="rounded-xl border bg-card p-4">
        <ReportChart {...props} chart={chart} />
      </div>
      <Table {...props} />
    </section>
  );
}

/** What the open figure is of. Until the report is there, only the type is known. */
function drillTitle({ currency, group, part }: Drill, report: Report | undefined, type: string) {
  const what = part ? partLabels[part] : type;
  if (!group) return what;
  if (group.except) return `${what}: everything else`;
  const section: CurrencyReport | undefined = report?.currencies.find(
    (other) => other.currency === currency,
  );
  const names = group.keys.map((key) => findGroup(section?.groups ?? [], key)?.name);
  const known = names.filter((name) => name !== undefined);
  return known.length > 0 ? `${what}: ${known.join(', ')}` : what;
}
