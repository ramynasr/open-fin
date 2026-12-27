import { useMemo, useState } from 'react';
import { formatMoney } from '@/shared/money';
import type { CurrencyReport, Drill } from '@/shared/reports';
import type { SpendingSection } from '@/shared/spending';
import { Heatgrid, type HeatgridColumn } from '@/web/components/charts/heatgrid';
import { Sparkline } from '@/web/components/charts/sparkline';
import { DeltaBadge } from '@/web/components/delta-badge';
import { hiddenAmount, Money, useAmountsHidden } from '@/web/components/money';
import { Button } from '@/web/components/ui/button';
import { toSeries } from '@/web/features/reports/report-chart';
import { periodLabel } from '@/web/features/reports/report-search';
import { useChange } from '@/web/features/reports/use-change';
import type { ChartGroup } from '@/web/lib/chart-groups';

interface SpendingGridProps {
  label: string;
  /** Heading of the first column, for example "Category". */
  heading: string;
  /** The keys of the twelve periods, and the spending in them. */
  periods: readonly string[];
  history: Pick<CurrencyReport, 'periods' | 'groups'>;
  /** The last of the periods, with what it is compared with. */
  section: SpendingSection;
  /** What that is. Null for nothing. */
  comparedWith: string | null;
  /** Whether there are records of only a part of that. */
  isPartly: boolean;
  onDrill: (drill: Drill) => void;
  /** Opens a group over all twelve periods. */
  onOpenGroup: (key: string) => void;
}

/** Payees run into the hundreds. */
const shownGroups = 25;
const totalKey = 'total';

/** The groups against the last twelve periods, with the total, the difference and the trend of each. */
export function SpendingGrid({
  label,
  heading,
  periods,
  history,
  section,
  comparedWith,
  isPartly,
  onDrill,
  onOpenGroup,
}: SpendingGridProps) {
  const isHidden = useAmountsHidden();
  const [isAll, setIsAll] = useState(false);
  const { currency } = section;
  const change = useChange(currency, isPartly, { marksNew: true });
  const now = new Map(section.groups.map((group) => [group.key, group]));
  const format = (amount: number) => (isHidden ? hiddenAmount : formatMoney(amount, currency));
  const sumOf = ({ values }: ChartGroup) =>
    values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  const extraColumns: HeatgridColumn[] = [
    {
      key: 'sum',
      heading: 'Total',
      cell: (group) => (
        <Money amount={sumOf(group)} currency={currency} className="font-semibold" />
      ),
      text: (group) => format(sumOf(group)),
    },
    {
      key: 'trend',
      heading: 'Trend',
      cell: ({ key, label: name, color, values }) => (
        <div className="ml-auto h-6 w-20">
          <Sparkline
            label={`Trend of ${name}`}
            color={key === totalKey ? 'blue' : color}
            values={values.map((value) => value ?? 0)}
          />
        </div>
      ),
    },
  ];
  const isCompared = comparedWith !== null && section.compared !== null;
  if (isCompared) {
    const changeOf = ({ key }: ChartGroup) => {
      const { amount, compared } =
        key === totalKey
          ? { amount: section.total.amount, compared: section.compared }
          : (now.get(key) ?? { amount: 0, compared: 0 });
      return change(amount, compared);
    };
    extraColumns.splice(1, 0, {
      key: 'change',
      heading: `On ${comparedWith.charAt(0).toLowerCase()}${comparedWith.slice(1)}`,
      cell: (group) => (
        <span className="whitespace-nowrap">
          <DeltaBadge {...changeOf(group)} />
        </span>
      ),
      text: (group) => {
        const { change, formatValue, context = '' } = changeOf(group);
        return change === null ? 'No comparison' : `${formatValue(Math.abs(change))} ${context}`;
      },
    });
  }
  // The comparison can be with a time before these periods. Without what was spent only then, the
  // differences would not add up to that of the total.
  const gone = useMemo(() => {
    const known = new Set(history.groups.map(({ key }) => key));
    return isCompared ? section.groups.filter(({ key }) => !known.has(key)) : [];
  }, [history.groups, section.groups, isCompared]);
  const groups = useMemo(
    () => [
      ...history.groups.map((group) =>
        toSeries(
          group,
          group.periods.map((figure) => figure?.amount ?? null),
        ),
      ),
      ...gone.map((group) =>
        toSeries(
          group,
          periods.map(() => null),
        ),
      ),
    ],
    [history.groups, gone, periods],
  );
  return (
    <div className="space-y-3">
      <Heatgrid
        label={label}
        groupHeading={heading}
        periods={periods.map((key) => ({ key, label: periodLabel(key) }))}
        groups={isAll ? groups : groups.slice(0, shownGroups)}
        totals={{
          key: totalKey,
          label: 'Total',
          // Nothing, not zero, before the records begin: there are no lines to open.
          values: history.periods.map(({ amount, count }) => (count > 0 ? amount : null)),
        }}
        extraColumns={extraColumns}
        formatValue={format}
        onSelect={({ period, group, isTotal }) =>
          onDrill({
            currency,
            period: period.key,
            group: isTotal ? undefined : { keys: [group.key] },
          })
        }
        onSelectGroup={({ key }) => onOpenGroup(key)}
      />
      {groups.length > shownGroups && (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" size="sm" onClick={() => setIsAll(!isAll)}>
            {isAll ? `Show the largest ${shownGroups}` : `Show all ${groups.length}`}
          </Button>
          {!isAll && (
            <p className="text-xs text-muted-foreground">
              These are the largest {shownGroups}. The total has all of them
              {gone.length > 0 && `, and the ${gone.length} that only the comparison has`}.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
