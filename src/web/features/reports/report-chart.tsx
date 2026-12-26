import { formatMoney } from '@/shared/money';
import {
  type CurrencyReport,
  type Drill,
  type Report,
  type ReportGroup,
  reportParts,
} from '@/shared/reports';
import type { ChartKind } from '@/shared/saved-reports';
import { BarSeries, Donut, LineSeries, StackedBars } from '@/web/components/charts/charts';
import { hiddenAmount, useAmountsHidden } from '@/web/components/money';
import { type ChartGroup, type FoldedGroup, foldGroups } from '@/web/lib/chart-groups';
import { canBeDonut, groupingLabels, periodLabel, typeLabels } from './report-search';

/** As many as have a colour of their own beside "Everything else". */
export const shownGroups = 7;

export interface FigureProps {
  report: Report;
  section: CurrencyReport;
  /** Opens the lines behind a figure, or behind the same one in the dates compared with. */
  onDrill: (drill: Drill, isOther?: boolean) => void;
}

/**
 * The chart of one currency: bars or shares of the groups, their make-up over time, or lines for net
 * income. Draws bars in place of a donut that would be wrong.
 */
export function ReportChart({
  report,
  section,
  chart,
  onDrill,
}: FigureProps & { chart: ChartKind }) {
  const isHidden = useAmountsHidden();
  const { currency, groups, total } = section;
  const format = (amount: number) => (isHidden ? hiddenAmount : formatMoney(amount, currency));
  const suffix = report.currencies.length > 1 ? `, ${currency}` : '';
  const periods = report.periods.map((key) => ({ key, label: periodLabel(key) }));
  const look = {
    formatValue: format,
    formatTick: (amount: number) =>
      isHidden ? hiddenAmount : formatMoney(amount, currency, { cents: false }),
    className: 'h-64',
  };

  if (report.type === 'net') {
    const line = (key: 'income' | 'spending' | 'amount', label: string) => ({
      key,
      label,
      color: ({ income: 'green', spending: 'rose', amount: 'blue' } as const)[key],
      values: section.periods.map((figure) => figure[key]),
    });
    return (
      <LineSeries
        {...look}
        label={`Income, spending and net income${suffix}`}
        periods={periods}
        isZeroEmpty
        lines={[line('income', 'Income'), line('spending', 'Spending'), line('amount', 'Net')]}
        // The drawing gives a period. A figure in the table is of one line, and opens what is in that.
        onSelect={({ key: period }, pressed) => {
          const part = reportParts.find((name) => name === pressed?.key);
          onDrill({ currency, period, part });
        }}
        canSelect={({ key }, { key: name }) => {
          const figure = section.periods[report.periods.indexOf(key)];
          if (name === 'amount') return Boolean(figure?.count);
          return Boolean(figure?.[name as 'income' | 'spending']);
        }}
      />
    );
  }

  const label = `${typeLabels[report.type]} by ${groupingLabels[report.by].toLowerCase()}`;
  const select = (group: ChartGroup | FoldedGroup, period?: string) => {
    // By the groups left out, which are few, and which the chart may not show at all.
    const rest =
      'members' in group &&
      groups.map(({ key }) => key).filter((key) => !group.members.includes(key));
    onDrill({
      currency,
      period,
      group: rest ? { keys: rest, except: true } : { keys: [group.key] },
    });
  };
  // Tags overlap, so the smaller ones cannot be added up. The table has them all.
  const drawn = report.by === 'tag' ? groups.slice(0, shownGroups) : groups;

  if (chart === 'time') {
    return (
      <StackedBars
        {...look}
        label={`${label} over time${suffix}`}
        periods={periods}
        groups={drawn.map((group) =>
          toSeries(
            group,
            group.periods.map((figure) => figure?.amount ?? null),
          ),
        )}
        topN={shownGroups}
        layout={report.by === 'tag' ? 'grouped' : 'stacked'}
        onSelect={({ group, period }) => select(group, period.key)}
      />
    );
  }
  if (chart === 'donut' && canBeDonut({ ...report, currencies: [section] })) {
    return (
      <Donut
        {...look}
        label={`${label}${suffix}`}
        slices={groups.map((group) => ({ ...toSeries(group, []), value: group.amount }))}
        topN={shownGroups}
        centerLabel="Total"
        centerValue={format(total.amount)}
        onSelect={(group) => select(group)}
      />
    );
  }
  const { shown, other } = foldGroups(
    drawn.map((group) => toSeries(group, [group.amount])),
    shownGroups,
  );
  const bars = other ? [...shown, other] : shown;
  return (
    <BarSeries
      {...look}
      label={`${label}${suffix}`}
      heading={groupingLabels[report.by]}
      named
      data={bars.map((bar) => ({ ...bar, value: bar.values[0] ?? null }))}
      onSelect={({ key }) => {
        const bar = bars.find((other) => other.key === key);
        if (bar) select(bar);
      }}
    />
  );
}

/** A group of a report as a chart draws it. */
export const toSeries = (
  { key, name, colour }: ReportGroup,
  values: ChartGroup['values'],
): ChartGroup => ({
  key,
  label: name,
  color: colour ?? undefined,
  values,
});
