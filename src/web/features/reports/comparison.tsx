import { chosenDates } from '@/shared/comparison';
import { type DateRange, daysInRange } from '@/shared/dates';
import { formatMoney } from '@/shared/money';
import type { Drill, Figure, Report, ReportGroup, ReportPart } from '@/shared/reports';
import { StackedBars } from '@/web/components/charts/charts';
import { type DataColumn, DataTable } from '@/web/components/data-table';
import { DeltaBadge, type DeltaBadgeProps } from '@/web/components/delta-badge';
import { hiddenAmount, Money, useAmountsHidden } from '@/web/components/money';
import { StatCard } from '@/web/components/stat-card';
import { type ChartGroup, foldGroups } from '@/web/lib/chart-groups';
import { describeRange, formatDate } from '@/web/lib/date-text';
import { LeftOutMark, leftOutInBoth } from './left-out';
import { type FigureProps, shownGroups, toSeries } from './report-chart';
import { compareLabel, datesOf, groupingLabels, partLabels, typeLabels } from './report-search';
import { DrillCell, shareOrder, shareText } from './report-table';
import { useChange } from './use-change';

/** Which dates a report is compared with, what to know about them, or why there are none. */
export function ComparisonNote({ report }: { report: Report }) {
  const { comparison, range } = report;
  if (!comparison) return null;
  const { compare, cutFrom, other, missing, partlySince, inProgress } = comparison;
  const cut =
    cutFrom && ` These dates go on to ${formatDate(cutFrom)}, and are counted up to today.`;
  if (!other) {
    return (
      <p role="note" className="rounded-lg border bg-card px-3 py-2">
        There is nothing to compare with: {whyMissing(report, missing ?? 'no-records')}
        {cut}
      </p>
    );
  }
  const days = range.from && daysInRange({ from: range.from, to: range.to ?? other.to });
  const otherDays = daysInRange(other);
  return (
    <p role="note" className="text-muted-foreground">
      {`${datesOf(report)}, compared with ${chosenDates(compare) ? '' : `the ${compareLabel(compare).toLowerCase()}, `}`}
      {`${describeRange({ kind: 'fixed', ...other })}.`}
      {cut}
      {partlySince &&
        ` Records begin on ${formatDate(partlySince)}, so they cover ${coverage(partlySince, range, other)}.`}
      {days !== otherDays &&
        ` These are not equally long: ${days ? daysText(days) : 'all time'} against ${daysText(otherDays)}.`}
      {inProgress && ` ${progressTexts[inProgress]}`}
    </p>
  );
}

const progressTexts = {
  this: 'This period is still in progress, so its amounts are not final.',
  other: 'The other period is still in progress, so its amounts are not final.',
  both: 'Both periods are still in progress, so their amounts are not final.',
} as const;

/** How much of the two periods there are records of, when that is not all. */
function coverage(since: string, now: Report['range'], other: DateRange): string {
  const isPart = ({ from }: Report['range']) => from !== null && since > from;
  if (now.to && since > now.to) {
    return `none of this period${isPart(other) ? ' and only part of the other one' : ''}`;
  }
  if (isPart(now) && isPart(other)) return 'only part of both periods';
  return `only part of ${isPart(now) ? 'this period' : 'the other period'}`;
}
const daysText = (days: number) => (days === 1 ? '1 day' : `${days.toLocaleString()} days`);
const missingTexts = {
  'all-time': 'all time has no period before it. Choose a period, or other dates to compare with.',
  'not-begun': 'these dates have not begun.',
  'no-records': 'there are no records from those days.',
} as const;

function whyMissing({ range, comparison }: Report, missing: keyof typeof missingTexts): string {
  const chosen = comparison && chosenDates(comparison.compare);
  // Of two ranges of which one has not begun, it is the later one.
  return missing === 'not-begun' && chosen && chosen.from > (range.from ?? '')
    ? `${describeRange({ kind: 'fixed', ...chosen })} has not begun.`
    : missingTexts[missing];
}

/** The totals of both periods, with how they differ. */
export function ComparisonCards({ report, section }: FigureProps) {
  const { currency, total, other } = section;
  const change = useChange(currency, Boolean(report.comparison?.partlySince));
  if (!other || !report.comparison) return null;
  const card = (label: string, part: 'amount' | ReportPart, goodWhen: Direction) => (
    <StatCard
      label={label}
      value={<Money amount={total[part]} currency={currency} />}
      delta={change(total[part], other[part], goodWhen)}
    />
  );
  const isNet = report.type === 'net';
  return (
    <>
      {isNet && card('Income', 'income', 'up')}
      {isNet && card('Spending', 'spending', 'down')}
      {!isNet &&
        card(
          `Total ${typeLabels[report.type].toLowerCase()}`,
          'amount',
          report.type === 'income' ? 'up' : 'down',
        )}
      {report.refunds === 'separate' &&
        report.type !== 'income' &&
        card('Refunds', 'refunds', 'up')}
      {isNet && card('Net income', 'amount', 'up')}
      {!isNet && (
        <StatCard
          label={compareLabel(report.comparison.compare)}
          value={<Money amount={other.amount} currency={currency} />}
        />
      )}
    </>
  );
}
type Direction = NonNullable<DeltaBadgeProps['goodWhen']>;

const nowKey = 'now';
const otherKey = 'other';

/** The groups of both periods side by side. For net income, what came in, went out and was left. */
export function ComparisonChart({ report, section, onDrill }: FigureProps) {
  const isHidden = useAmountsHidden();
  const { currency, groups, total, other } = section;
  if (!other || !report.comparison) return null;
  const isNet = report.type === 'net';

  // Tags overlap, so the smaller ones cannot be added up. The table has them all.
  const { shown, other: rest } = foldGroups(
    groups.map((group) => toSeries(group, [group.amount, group.other?.amount ?? 0])),
    shownGroups,
  );
  const sides = (['income', 'spending', 'amount'] as const).map((part) => ({
    key: part,
    label: part === 'amount' ? 'Net' : partLabels[part],
    values: [total[part], other[part]],
  }));
  const places: ChartGroup[] = isNet
    ? sides
    : rest && report.by !== 'tag'
      ? [...shown, rest]
      : shown;
  const valuesAt = (index: number) => places.map(({ values }) => values[index] ?? 0);

  const drillOf = (key: string): Drill => {
    if (isNet) return { currency, ...(key !== 'amount' && { part: key as ReportPart }) };
    if (key !== rest?.key) return { currency, group: { keys: [key] } };
    // By the groups left out, which are few, and which the chart may not show at all.
    const keys = groups.map((group) => group.key).filter((id) => !rest.members.includes(id));
    return { currency, group: { keys, except: true } };
  };
  const what = isNet
    ? 'Income, spending and net income'
    : `${typeLabels[report.type]} by ${groupingLabels[report.by].toLowerCase()}`;
  return (
    <StackedBars
      label={`${what}, compared${report.currencies.length > 1 ? `, ${currency}` : ''}`}
      layout="grouped"
      heading={isNet ? 'Net income' : groupingLabels[report.by]}
      named
      periods={places}
      groups={[{ key: nowKey, label: 'This period', color: 'blue', values: valuesAt(0) }]}
      comparison={{
        key: otherKey,
        label: compareLabel(report.comparison.compare),
        values: valuesAt(1),
      }}
      formatValue={(amount) => (isHidden ? hiddenAmount : formatMoney(amount, currency))}
      formatTick={(amount) =>
        isHidden ? hiddenAmount : formatMoney(amount, currency, { cents: false })
      }
      className="h-64"
      onSelect={({ period, group }) => onDrill(drillOf(period.key), group.key === otherKey)}
      canSelect={({ period, group }) => {
        const place = places.find(({ key }) => key === period.key);
        return Boolean(place?.values[group.key === otherKey ? 1 : 0]);
      }}
    />
  );
}

/** A group, or a side of net income, in both periods. */
interface Row {
  key: string;
  name: string;
  /** Null for a side of net income. */
  group: ReportGroup | null;
  amount: number;
  other: number;
  drill: Drill;
  /** Whether there are lines behind each of the two amounts. */
  isOpen: { now: boolean; other: boolean };
  goodWhen?: Direction;
  children: Row[];
}

/** Every group with its amounts in both periods and how they differ. */
export function ComparisonTable({ report, section, onDrill }: FigureProps) {
  const { currency, groups, total, other } = section;
  const change = useChange(currency, Boolean(report.comparison?.partlySince));
  if (!other || !report.comparison) return null;
  const { type, by, refunds } = report;
  const isNet = type === 'net';
  const isApart = type === 'spending' && refunds === 'separate';
  const goodWhen = type === 'spending' ? 'down' : 'up';
  const money = (amount: number) => <Money amount={amount} currency={currency} />;
  const comparedWith = compareLabel(report.comparison.compare);

  const groupRow = (group: ReportGroup): Row => ({
    ...{ key: group.key, name: group.name, group, goodWhen },
    amount: group.amount,
    other: group.other?.amount ?? 0,
    drill: { currency, group: { keys: [group.key] } },
    isOpen: { now: group.count > 0, other: (group.other?.count ?? 0) > 0 },
    children: group.children.map(groupRow),
  });
  const sideRow = (part: ReportPart): Row => ({
    ...{ key: part, name: partLabels[part], group: null, children: [] },
    amount: total[part],
    other: other[part],
    drill: { currency, part },
    isOpen: { now: total[part] !== 0, other: other[part] !== 0 },
    goodWhen: part === 'spending' ? 'down' : 'up',
  });
  const parts: ReportPart[] =
    refunds === 'separate' ? ['income', 'spending', 'refunds'] : ['income', 'spending'];
  const rows = isNet ? parts.map(sideRow) : groups.map(groupRow);

  const figure = (amount: number, isOpen: boolean, drill: Drill, isOther: boolean) =>
    isOpen ? (
      <DrillCell onClick={() => onDrill(drill, isOther)}>{money(amount)}</DrillCell>
    ) : (
      money(amount)
    );
  const now = (row: Row) => figure(row.amount, row.isOpen.now, row.drill, false);
  const before = (row: Row) => figure(row.other, row.isOpen.other, row.drill, true);
  const refundsOf = ({ group, drill }: Row, isOther: boolean) => {
    const amount = (isOther ? group?.other : group)?.refunds ?? 0;
    return figure(amount, amount > 0, { ...drill, part: 'refunds' }, isOther);
  };
  const refundsTotal = ({ refunds }: Figure, isOther: boolean) =>
    figure(refunds, refunds > 0, { currency, part: 'refunds' }, isOther);

  const columns: DataColumn<Row>[] = [
    {
      id: 'name',
      header: isNet ? 'Net income' : groupingLabels[by],
      value: ({ name }) => name,
      cell: ({ name, group }) => (
        <>
          {name}
          {group && <LeftOutMark count={leftOutInBoth(group)} />}
        </>
      ),
      width: 220,
      footer: isNet ? 'Net' : 'Total',
    },
    {
      id: 'amount',
      header: isNet ? 'This period' : typeLabels[type],
      numeric: true,
      value: ({ amount }) => amount,
      cell: now,
      footer: figure(total.amount, total.count > 0, { currency }, false),
    },
    {
      id: 'other',
      header: comparedWith,
      numeric: true,
      value: (row) => row.other,
      cell: before,
      footer: figure(other.amount, other.count > 0, { currency }, true),
    },
    {
      id: 'change',
      header: 'Difference',
      numeric: true,
      width: 190,
      value: (row) => row.amount - row.other,
      cell: (row) => <DeltaBadge {...change(row.amount, row.other, row.goodWhen)} />,
      footer: <DeltaBadge {...change(total.amount, other.amount, goodWhen)} />,
    },
  ];
  if (isApart) {
    columns.push(
      {
        id: 'refunds',
        header: 'Refunds',
        numeric: true,
        value: ({ group }) => group?.refunds,
        cell: (row) => refundsOf(row, false),
        footer: refundsTotal(total, false),
      },
      {
        id: 'other-refunds',
        header: 'Refunds, other period',
        numeric: true,
        width: 165,
        value: ({ group }) => group?.other?.refunds,
        cell: (row) => refundsOf(row, true),
        footer: refundsTotal(other, true),
      },
    );
  } else if (!isNet) {
    columns.splice(2, 0, {
      id: 'share',
      header: 'Share of total',
      numeric: true,
      value: ({ group }) => group && shareOrder(group),
      cell: ({ group }) => shareText(group?.share ?? null),
    });
  }

  const what = isNet ? 'Net income' : `${typeLabels[type]} by ${groupingLabels[by].toLowerCase()}`;
  return (
    <DataTable
      label={`${what}, compared, ${currency}`}
      rows={rows}
      columns={columns}
      getRowId={({ key }) => key}
      getRowLabel={({ name }) => name}
      getSubRows={
        rows.some(({ children }) => children.length > 0) ? ({ children }) => children : undefined
      }
      defaultSort={isNet ? undefined : { id: 'amount', desc: true }}
      // A row stands for this period, and for the other one when this has no lines.
      onRowActivate={({ drill, isOpen }) => {
        if (isOpen.now || isOpen.other) onDrill(drill, !isOpen.now);
      }}
      renderCard={(row) => (
        <div className="space-y-1">
          <div className="flex justify-between gap-3">
            <span className="min-w-0 truncate">
              {row.name}
              {row.group && <LeftOutMark count={leftOutInBoth(row.group)} />}
            </span>
            {now(row)}
          </div>
          <div className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
            <span>
              {comparedWith} {before(row)}
            </span>
            <DeltaBadge {...change(row.amount, row.other, row.goodWhen)} />
          </div>
          {isApart && (row.group?.refunds || row.group?.other?.refunds) ? (
            <div className="text-xs text-muted-foreground">
              Refunds {refundsOf(row, false)}, {comparedWith.toLowerCase()} {refundsOf(row, true)}
            </div>
          ) : null}
        </div>
      )}
      footer={
        by === 'tag' &&
        !isNet && (
          <p className="text-muted-foreground">
            A line with several tags is listed under each of them, but counts once in the total.
          </p>
        )
      }
    />
  );
}
