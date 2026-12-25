import { useInfiniteQuery } from '@tanstack/react-query';
import { Link, useSearch } from '@tanstack/react-router';
import { cn } from 'cn';
import { ArrowUpRight, ShoppingBasket } from 'lucide-react';
import { today } from '@/shared/dates';
import { type Filter, filterToParams } from '@/shared/filters';
import type { Currency } from '@/shared/money';
import { type Drill, type Report, registerFilter } from '@/shared/reports';
import {
  incomeConfig,
  type Spending,
  type SpendingSection,
  shownPeriods,
  spendingConfig,
  type Unsettled,
} from '@/shared/spending';
import { Money } from '@/web/components/money';
import { PageShell } from '@/web/components/page-shell';
import { StatCard } from '@/web/components/stat-card';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { buttonVariants } from '@/web/components/ui/button';
import { useOpenDetail, wholeGroup } from '@/web/features/reports/detail-search';
import { LinesPanel, LinesTable } from '@/web/features/reports/lines-panel';
import { reportLinesOptions } from '@/web/features/reports/queries';
import { ReportChart } from '@/web/features/reports/report-chart';
import {
  canBeDonut,
  currencyNames,
  drillTitle,
  groupingLabels,
  periodLabel,
} from '@/web/features/reports/report-search';
import { useChange } from '@/web/features/reports/use-change';
import { formatDate } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { type OwnParams, useUrlFilter } from '@/web/lib/url-filter';
import { useSpending } from './queries';
import { RunningChart } from './running-chart';
import { SpendingControls } from './spending-controls';
import { canFlow, IncomeSummary, SpendingFlow } from './spending-flow';
import { SpendingGrid } from './spending-grid';
import {
  comparedDates,
  compareLabel,
  groupTarget,
  missingText,
  nothingOpen,
  openFigure,
  readSearch,
  spanLabel,
  withDates,
} from './spending-search';
import { SpendingTable } from './spending-table';

export function SpendingPage() {
  const on = today();
  const state = readSearch(useSearch({ from: '/spending' }), on);
  const [, change] = useUrlFilter();
  const { query, filter, open } = state;
  const spending = useSpending(query, filter);
  const { data } = spending;
  const shown = data && state.view !== 'flow' ? withoutIncomeAlone(data) : data;
  const show = (params: OwnParams) => change((previous) => previous, params);

  return (
    <PageShell title="Spending" description="Where the money went, and how that compares.">
      <SpendingControls
        state={state}
        on={on}
        since={data?.since ?? null}
        onChange={(filter, own) => change(filter, { ...own, ...nothingOpen })}
      />
      {shown ? (
        <div
          // What is still shown belongs to the settings from before.
          inert={spending.isPlaceholderData}
          aria-busy={spending.isPlaceholderData}
          className={cn('space-y-10', spending.isPlaceholderData && 'opacity-60')}
        >
          {shown.current.currencies.map((section) => (
            <CurrencySection
              key={section.currency}
              state={state}
              spending={shown}
              section={section}
              show={show}
            />
          ))}
          {shown.current.currencies.length === 0 && (
            <EmptyState
              icon={ShoppingBasket}
              title="Nothing spent"
              description="No spending matches this period and these filters, nor the eleven periods before. Try another period or fewer filters."
            />
          )}
        </div>
      ) : spending.isError ? (
        <ErrorState title="Spending could not load" onRetry={() => void spending.refetch()} />
      ) : (
        <LoadingState label="Loading your spending" />
      )}
      <LinesPanel
        title={open ? titleOf(open.drill, data) : ''}
        config={open?.drill.part ? incomeConfig(query) : spendingConfig(query)}
        filter={open ? withDates(filter, open.dates) : filter}
        drill={open?.drill ?? null}
        onClose={() => show(nothingOpen)}
      />
    </PageShell>
  );
}

/** Leaves out currencies in which nothing was spent. They have only income, which the flow shows. */
function withoutIncomeAlone(spending: Spending): Spending {
  const { current, history } = spending;
  const isSpentIn = ({ currency, groups, running }: SpendingSection) =>
    groups.length > 0 ||
    history.currencies.some((section) => section.currency === currency) ||
    // In the rest of a month before, which only the line of the comparison has.
    running.compared?.some((amount) => amount !== 0);
  return { ...spending, current: { ...current, currencies: current.currencies.filter(isSpentIn) } };
}

/** The groups of the period have parts that the twelve periods can be without, and the other way round. */
function titleOf(drill: Drill, spending: Spending | undefined): string {
  const unnamed = drillTitle({ ...drill, group: undefined }, undefined, 'Spending');
  const reports = drill.part ? [spending?.income] : [spending?.current, spending?.history];
  const titles = reports.map((report) => drillTitle(drill, report, 'Spending'));
  return titles.find((title) => title !== unnamed) ?? unnamed;
}

interface SectionProps {
  state: ReturnType<typeof readSearch>;
  spending: Spending;
  section: SpendingSection;
  /** Puts search params in the URL that open the lines behind a figure. */
  show: (params: OwnParams) => void;
}

/** Opens the page of a group, or of a source of income. */
type OpenGroup = (key: string, options?: Parameters<typeof groupTarget>[3]) => void;

function CurrencySection({ state, spending, section, show }: SectionProps) {
  const { query, unit, filter, view } = state;
  const { range, comparison: other, current } = spending;
  const { currency, total, compared } = section;
  const openDetail = useOpenDetail();
  const openGroup: OpenGroup = (key, options) =>
    openDetail(groupTarget(state, key, today(), options));
  const change = useChange(currency, other.partlySince !== null, { marksNew: true })(
    total.amount,
    compared,
  );
  const suffix = current.currencies.length > 1 ? `, ${currency}` : '';
  const isCompared = query.compare !== 'none';
  const comparison = compareLabel(query.compare, unit);
  const dates = comparedDates(query.compare, unit, spending);
  return (
    <section aria-label={currencyNames[currency]} className="space-y-5">
      {suffix && <h2 className="text-lg">{currencyNames[currency]}</h2>}
      <div className="grid gap-3 lg:grid-cols-[minmax(15rem,1fr)_2fr]">
        <div className="space-y-3">
          <StatCard
            label={`Total spent, ${spanLabel(query.period, range)}`}
            value={<Money amount={total.amount} currency={currency} />}
            delta={isCompared ? change : undefined}
          />
          {isCompared && (
            <StatCard
              label={dates ? `${comparison}, ${dates}` : comparison}
              value={
                compared === null ? (
                  <span className="text-sm font-normal whitespace-normal">
                    {missingText(other, query.compare, unit)}
                  </span>
                ) : (
                  <Money amount={compared} currency={currency} />
                )
              }
            />
          )}
          {other.partlySince && (
            <p className="px-1 text-xs text-muted-foreground">
              Records begin on {formatDate(other.partlySince)}, so this covers only part of that
              period.
            </p>
          )}
          <Callouts section={section} period={query.period} filter={withDates(filter, range)} />
        </div>
        <div className="min-w-0 rounded-xl border bg-card p-4">
          <RunningChart
            label={`Spending so far, ${unit === 'year' ? 'week by week' : 'day by day'}${suffix}`}
            section={section}
            period={query.period}
            names={{ current: periodLabel(query.period), compared: comparison }}
            onSelect={(day) => show(openFigure({ currency }, day))}
          />
        </div>
      </div>
      {view === 'list' ? (
        <SpendingList state={state} spending={spending} currency={currency} />
      ) : view === 'grid' ? (
        <SpendingHistory {...{ state, spending, section, show }} onOpenGroup={openGroup} />
      ) : (
        <>
          <GroupChart {...{ state, spending, section, show }} onOpenGroup={openGroup} />
          <SpendingTable
            income={view === 'flow' ? (incomeIn(spending, currency)?.total.amount ?? 0) : undefined}
            section={section}
            label={`Spending by ${query.by}, ${currency}`}
            heading={groupingLabels[query.by]}
            comparedWith={isCompared ? comparison : null}
            isPartly={other.partlySince !== null}
            isByTag={query.by === 'tag'}
            onOpenGroup={openGroup}
          />
        </>
      )}
    </section>
  );
}

const incomeIn = ({ income }: Spending, currency: Currency) =>
  income.currencies.find((section) => section.currency === currency);

/** The groups over the last twelve periods, their shares of this one, or the flow into them. */
function GroupChart({
  state,
  spending,
  section,
  show,
  onOpenGroup,
}: SectionProps & { onOpenGroup: OpenGroup }) {
  const { currency } = section;
  const isOverTime = state.view === 'bars';
  const isFlow = state.view === 'flow';
  const { history } = spending;
  // Without the groups that only the comparison has.
  const now = { ...section, groups: section.groups.filter(({ count }) => count > 0) };
  const report: Report = isOverTime ? history : spending.current;
  const drawn = isOverTime ? history.currencies.find((other) => other.currency === currency) : now;
  const income = incomeIn(spending, currency);
  const isWhole = canBeDonut({ ...report, currencies: [now] });
  const hasFlow = isWhole && canFlow(now.groups, income?.groups ?? []);
  const onDrill = (drill: Drill) => {
    const key = wholeGroup(drill);
    if (key) onOpenGroup(key);
    else show(openFigure(drill));
  };
  return (
    <div className="space-y-3 rounded-xl border bg-card p-4">
      {isFlow && <IncomeSummary section={section} income={income} />}
      {!isOverTime && !(isFlow ? hasFlow : isWhole) && (
        <p className="text-xs text-muted-foreground">
          {state.query.by === 'tag'
            ? 'Drawn as bars: a line with several tags is part of more than one group.'
            : `Drawn as bars: a ${isWhole ? 'source of income' : 'group'} below zero has no share of the whole.`}
        </p>
      )}
      {isFlow && hasFlow ? (
        <SpendingFlow
          label={`From income to spending by ${state.query.by}${spending.current.currencies.length > 1 ? `, ${currency}` : ''}`}
          section={now}
          income={income}
          onSelect={(keys, { isIncome, isRest }) => {
            const part = isIncome ? 'income' : undefined;
            const [key = ''] = keys;
            if (isRest) show(openFigure({ currency, part, group: { keys, except: true } }));
            else onOpenGroup(key, { type: part });
          }}
        />
      ) : drawn ? (
        <ReportChart
          report={report}
          section={drawn}
          chart={isOverTime ? 'time' : isFlow ? 'bars' : 'donut'}
          onDrill={onDrill}
        />
      ) : (
        <p className="py-8 text-center text-muted-foreground">Nothing spent in these periods.</p>
      )}
    </div>
  );
}

/** The groups against the last twelve periods. */
function SpendingHistory({
  state,
  spending,
  section,
  show,
  onOpenGroup,
}: SectionProps & { onOpenGroup: OpenGroup }) {
  const { query, unit } = state;
  const { history } = spending;
  const { currency } = section;
  const past = history.currencies.find((other) => other.currency === currency);
  if (!past && section.groups.length === 0) {
    return (
      <p className="py-8 text-center text-muted-foreground">Nothing spent in these periods.</p>
    );
  }
  return (
    <SpendingGrid
      label={`Last ${shownPeriods} ${unit}s by ${query.by}, ${currency}`}
      heading={groupingLabels[query.by]}
      periods={history.periods}
      history={past ?? { periods: history.periods.map(() => section.total), groups: [] }}
      section={section}
      comparedWith={query.compare === 'none' ? null : compareLabel(query.compare, unit)}
      isPartly={spending.comparison.partlySince !== null}
      onDrill={(drill) => show(openFigure(drill))}
      onOpenGroup={(key) => onOpenGroup(key, { isAllPeriods: true })}
    />
  );
}

function SpendingList({
  state,
  spending,
  currency,
}: Omit<SectionProps, 'section' | 'show'> & { currency: Currency }) {
  const { query, filter } = state;
  const lines = useInfiniteQuery(
    reportLinesOptions(spendingConfig(query), withDates(filter, spending.range), { currency }),
  );
  return (
    <LinesTable
      label={`Spending in ${periodLabel(query.period)}, ${currency}`}
      currency={currency}
      lines={lines}
      className="max-h-[70dvh]"
    />
  );
}

/** Links to the lines in the register that need a category or a look. */
function Callouts({
  section: { currency, uncategorised, unreviewed },
  period,
  filter,
}: {
  section: SpendingSection;
  period: string;
  filter: Filter;
}) {
  const { data: reference } = useReference();
  const config = spendingConfig({ period, by: 'category' });
  if (!reference || uncategorised.count + unreviewed.count === 0) return null;
  const link = ({ count, kinds }: Unsettled, text: string, own: Filter, drill: Partial<Drill>) =>
    count > 0 && (
      <Link
        to="/transactions"
        // The register keeps its filter under the same names.
        search={
          filterToParams(
            registerFilter({
              filter: { ...filter, ...own },
              config,
              drill: { currency, ...drill },
              kinds,
              categories: reference.categories,
              accounts: reference.accounts,
            }).filter,
          ) as never
        }
        className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'whitespace-normal')}
      >
        {text} <ArrowUpRight aria-hidden />
      </Link>
    );
  const lines = (count: number) => (count === 1 ? 'line' : 'lines');
  return (
    <div className="flex flex-wrap gap-2">
      {link(
        uncategorised,
        `${uncategorised.count.toLocaleString()} uncategorised ${lines(uncategorised.count)}`,
        {},
        { group: { keys: ['none'] } },
      )}
      {link(
        unreviewed,
        `${unreviewed.count.toLocaleString()} ${lines(unreviewed.count)} to review`,
        { reviewed: false },
        {},
      )}
    </div>
  );
}
