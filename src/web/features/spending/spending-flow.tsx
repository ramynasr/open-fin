import { formatMoney } from '@/shared/money';
import { perPeriod } from '@/shared/report-table';
import type { CurrencyReport, ReportGroup } from '@/shared/reports';
import type { SpendingSection } from '@/shared/spending';
import { Flow, type FlowEnd } from '@/web/components/charts/flow';
import { Money, useAmountsHidden } from '@/web/components/money';
import { toSeries } from '@/web/features/reports/report-chart';
import { shareText } from '@/web/features/reports/report-table';
import { foldGroups } from '@/web/lib/chart-groups';

const shownSources = 5;
const shownGroups = 9;
/** The end of what was spent beyond the income, which is no share of it. */
const shortfall = 'shortfall';

/**
 * A share of the income, in hundredths of a percent. Null without any. Rounded once, to the tenth
 * of a percent that is shown: 92.447% would otherwise become 92.45% and then 92.5%.
 */
export const shareOf = (amount: number, income: number) =>
  income > 0 ? perPeriod(amount * 1000, income) * 10 : null;

/** Whether the income can be drawn as flowing into the groups: nothing on either side is below zero. */
export const canFlow = (groups: readonly ReportGroup[], sources: readonly ReportGroup[]) =>
  [...groups, ...sources].every(({ amount }) => amount >= 0);

/** One sentence on how the spending relates to the income. */
export function IncomeSummary({
  section: { currency, total },
  income: report,
}: {
  section: SpendingSection;
  income: CurrencyReport | undefined;
}) {
  const income = report?.total.amount ?? 0;
  const money = (amount: number) => (
    <Money amount={amount} currency={currency} className="font-semibold" />
  );
  if (income < 0) {
    return (
      <p>
        The income of this period is below zero ({money(income)}), so there is nothing to take
        shares of.
      </p>
    );
  }
  if (income === 0) {
    return (
      <p>No income matches this period and these filters, so there is nothing to take shares of.</p>
    );
  }
  const left = income - total.amount;
  return (
    <p>
      {shareText(shareOf(total.amount, income))} of the {money(income)} that came in was spent
      {left === 0 ? '.' : left > 0 ? '. ' : ', '}
      {left !== 0 && money(Math.abs(left))}
      {left > 0 && ' is left over.'}
      {left < 0 && ' more than that.'}
    </p>
  );
}

interface SpendingFlowProps {
  label: string;
  section: SpendingSection;
  income: CurrencyReport | undefined;
  /** Opens one end. "Everything else" opens all but the groups with these keys. */
  onSelect: (keys: string[], options: { isIncome: boolean; isRest: boolean }) => void;
}

/** From the sources of income to the groups it was spent on. */
export function SpendingFlow({ label, section, income, onSelect }: SpendingFlowProps) {
  const isHidden = useAmountsHidden();
  const { currency, total } = section;
  const earned = income?.total.amount ?? 0;
  const difference = earned - total.amount;
  const fold = (groups: readonly ReportGroup[], topN: number) =>
    foldGroups(
      groups.filter(({ amount }) => amount > 0).map((group) => toSeries(group, [group.amount])),
      topN,
    );
  const sources = fold(income?.groups ?? [], shownSources);
  const groups = fold(section.groups, shownGroups);
  const endsOf = ({ shown, other }: typeof sources, rest: FlowEnd): FlowEnd[] => [
    ...[...shown, ...(other ? [other] : [])].map(({ values, ...end }) => ({
      ...end,
      value: values[0] ?? 0,
    })),
    ...(rest.value > 0 ? [{ ...rest, isRest: true }] : []),
  ];
  return (
    <Flow
      label={label}
      headings={{ from: 'Came from', to: 'Went to' }}
      from={endsOf(sources, { key: shortfall, label: 'Shortfall', value: -difference })}
      to={endsOf(groups, { key: 'left-over', label: 'Left over', value: difference })}
      emptyText="Nothing came in or was spent in this period."
      formatValue={(amount) => (isHidden ? '••••' : formatMoney(amount, currency))}
      note={({ key, value }) =>
        earned > 0 && key !== shortfall ? shareText(shareOf(value, earned)) : undefined
      }
      onSelect={({ key }, side) => {
        const { shown, other } = side === 'from' ? sources : groups;
        const isRest = key === other?.key;
        onSelect(isRest ? shown.map((group) => group.key) : [key], {
          isIncome: side === 'from',
          isRest,
        });
      }}
    />
  );
}
