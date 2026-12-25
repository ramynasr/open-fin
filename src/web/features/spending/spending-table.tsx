import { changeFrom } from '@/shared/comparison';
import type { Currency } from '@/shared/money';
import { formatMoney } from '@/shared/money';
import { shareOf } from '@/shared/rounding';
import type { SpendingGroup, SpendingSection } from '@/shared/spending';
import { type DataColumn, DataTable } from '@/web/components/data-table';
import { DeltaBadge, type DeltaBadgeProps } from '@/web/components/delta-badge';
import { hiddenAmount, Money, useAmountsHidden } from '@/web/components/money';
import { shareOrder, shareText } from '@/web/features/reports/report-table';

/**
 * What `DeltaBadge` needs for a figure and the one it is compared with. More spending is bad news. With
 * `isPartly`, records of the other period are not complete, and there is no percentage.
 */
export function useChange(currency: Currency, isPartly: boolean) {
  const isHidden = useAmountsHidden();
  return (amount: number, before: number | null): DeltaBadgeProps => {
    const change = changeFrom(amount, before, { isPartly });
    const share =
      change?.share != null
        ? shareText(Math.abs(change.share))
        : !isPartly && before === 0 && amount > 0 && 'new';
    return {
      change: change?.amount ?? null,
      formatValue: (value) => (isHidden ? hiddenAmount : formatMoney(value, currency)),
      goodWhen: 'down',
      context: share && change?.amount !== 0 ? `(${share})` : undefined,
    };
  };
}

interface SpendingTableProps {
  section: SpendingSection;
  label: string;
  /** Heading of the first column, for example "Category". */
  heading: string;
  /** What the period is compared with. Null for nothing. */
  comparedWith: string | null;
  /** Whether there are records of only a part of that. */
  isPartly: boolean;
  isByTag: boolean;
  /** Shows shares of this income in place of shares of the total. */
  income?: number;
  onOpenGroup: (key: string) => void;
}

/** Every group with its amount, its share, and how it compares. Categories open to show their parts. */
export function SpendingTable({
  section,
  label,
  heading,
  comparedWith,
  isPartly,
  isByTag,
  income,
  onOpenGroup,
}: SpendingTableProps) {
  const { currency, groups, total, compared } = section;
  const change = useChange(currency, isPartly);
  const money = (amount: number) => <Money amount={amount} currency={currency} />;
  const shareIn = ({ amount, share }: SpendingGroup) =>
    income === undefined ? share : income > 0 ? shareOf(amount, income) : null;
  const columns: DataColumn<SpendingGroup>[] = [
    { id: 'name', header: heading, value: ({ name }) => name, width: 220, footer: 'Total' },
    {
      id: 'amount',
      header: 'Spent',
      numeric: true,
      value: ({ amount }) => amount,
      cell: ({ amount }) => money(amount),
      footer: money(total.amount),
    },
    {
      id: 'share',
      header: income === undefined ? 'Share of total' : 'Share of income',
      numeric: true,
      value: (group) => shareOrder({ amount: group.amount, share: shareIn(group) }),
      cell: (group) => shareText(shareIn(group)),
    },
  ];
  if (comparedWith && compared !== null) {
    columns.push(
      {
        id: 'compared',
        header: comparedWith,
        numeric: true,
        value: (group) => group.compared,
        cell: (group) => money(group.compared ?? 0),
        footer: money(compared),
      },
      {
        id: 'change',
        header: 'Difference',
        numeric: true,
        width: 190,
        value: (group) => group.amount - (group.compared ?? 0),
        cell: (group) => <DeltaBadge {...change(group.amount, group.compared)} />,
        footer: <DeltaBadge {...change(total.amount, compared)} />,
      },
    );
  }
  const hasParts = groups.some(({ children }) => children.length > 0);
  return (
    <DataTable
      label={label}
      rows={groups}
      columns={columns}
      getRowId={({ key }) => key}
      getRowLabel={({ name }) => name}
      getSubRows={hasParts ? ({ children }) => children : undefined}
      defaultSort={{ id: 'amount', desc: true }}
      // A group that only the comparison has holds no lines now.
      onRowActivate={({ key, count }) => count > 0 && onOpenGroup(key)}
      renderCard={(group) => (
        <div className="flex justify-between gap-3">
          <span className="min-w-0">
            <span className="block truncate">{group.name}</span>
            <span className="block text-xs text-muted-foreground">{shareText(shareIn(group))}</span>
          </span>
          <span className="text-right">
            {money(group.amount)}
            {comparedWith && group.compared !== null && (
              <span className="block">
                <DeltaBadge {...change(group.amount, group.compared)} />
              </span>
            )}
          </span>
        </div>
      )}
      footer={
        isByTag && (
          <p className="text-muted-foreground">
            A line with several tags is listed under each of them, but counts once in the total.
          </p>
        )
      }
    />
  );
}
