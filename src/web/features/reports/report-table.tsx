import type { ReactNode } from 'react';
import type { Figure, ReportGroup, ReportPart } from '@/shared/reports';
import { type DataColumn, DataTable } from '@/web/components/data-table';
import { Money } from '@/web/components/money';
import { LeftOutMark, leftOutIn } from './left-out';
import type { FigureProps } from './report-chart';
import { groupingLabels, partLabels, periodLabel, typeLabels } from './report-search';

const percent = new Intl.NumberFormat('en-CA', { style: 'percent', minimumFractionDigits: 1 });
export const shareText = (share: number | null) =>
  share === null ? '–' : percent.format(share / 10_000);
/** What a column of shares sorts by: rounded, two that differ can be the same. A blank stays one. */
export const shareOrder = ({ amount, share }: Pick<ReportGroup, 'amount' | 'share'>) =>
  share === null ? null : amount;

/** How a figure changed, with its sign: "+12.5%". */
export const changeText = (share: number | null) =>
  share === null ? '–' : `${share > 0 ? '+' : ''}${percent.format(share / 10_000)}`;

/** A figure in a row that opens lines of its own, other than those of the row. */
export function DrillCell({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="tap-text rounded-sm underline decoration-input underline-offset-3 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
    </button>
  );
}

/** Every group with its amount and share. Categories open to show the ones under them. */
export function GroupTable({ report, section, onDrill }: FigureProps) {
  const { currency, groups, total } = section;
  const isApart = report.refunds === 'separate' && report.type === 'spending';

  const refundsOf = ({ key, refunds }: ReportGroup) =>
    refunds > 0 && (
      <DrillCell onClick={() => onDrill({ currency, part: 'refunds', group: { keys: [key] } })}>
        <Money amount={refunds} currency={currency} />
      </DrillCell>
    );
  const columns: DataColumn<ReportGroup>[] = [
    {
      id: 'name',
      header: groupingLabels[report.by],
      value: ({ name }) => name,
      cell: (group) => (
        <>
          {group.name}
          <LeftOutMark count={leftOutIn(group)} />
        </>
      ),
      width: 240,
      footer: 'Total',
    },
    {
      id: 'amount',
      header: typeLabels[report.type],
      numeric: true,
      value: ({ amount }) => amount,
      cell: ({ amount }) => <Money amount={amount} currency={currency} />,
      footer: <Money amount={total.amount} currency={currency} />,
    },
    {
      id: 'share',
      header: 'Share of total',
      numeric: true,
      value: shareOrder,
      cell: ({ share }) => shareText(share),
    },
    {
      id: 'count',
      header: 'Lines',
      numeric: true,
      width: 90,
      value: ({ count }) => count,
      cell: ({ count }) => count.toLocaleString(),
      footer: total.count.toLocaleString(),
    },
  ];
  if (isApart) {
    columns.splice(3, 0, {
      id: 'refunds',
      header: 'Refunds',
      numeric: true,
      value: ({ refunds }) => refunds,
      cell: refundsOf,
      footer: <Money amount={total.refunds} currency={currency} />,
    });
  }

  const hasParts = groups.some(({ children }) => children.length > 0);
  return (
    <DataTable
      label={`${typeLabels[report.type]} by ${groupingLabels[report.by].toLowerCase()}, ${currency}`}
      rows={groups}
      columns={columns}
      getRowId={({ key }) => key}
      getRowLabel={({ name }) => name}
      getSubRows={hasParts ? ({ children }) => children : undefined}
      defaultSort={{ id: 'amount', desc: true }}
      onRowActivate={({ key }) => onDrill({ currency, group: { keys: [key] } })}
      renderCard={(group) => (
        <div className="flex justify-between gap-3">
          <span className="min-w-0 truncate">
            {group.name}
            <LeftOutMark count={leftOutIn(group)} />
          </span>
          <span className="text-right">
            <Money amount={group.amount} currency={currency} />
            <span className="block text-xs text-muted-foreground">
              {shareText(group.share)}
              {isApart && group.refunds > 0 && <>, refunds {refundsOf(group)}</>}
            </span>
          </span>
        </div>
      )}
      footer={
        report.by === 'tag' && (
          <p className="text-muted-foreground">
            A line with several tags is listed under each of them, but counts once in the total.
          </p>
        )
      }
    />
  );
}

interface PeriodRow extends Figure {
  key: string;
}

/** Income, spending and what was left, period by period. */
export function NetTable({ report, section, onDrill }: FigureProps) {
  const { currency, periods, total } = section;
  const rows = report.periods.flatMap((key, index): PeriodRow[] => {
    const figure = periods[index];
    return figure ? [{ key, ...figure }] : [];
  });
  const parts: ReportPart[] =
    report.refunds === 'separate' ? ['income', 'spending', 'refunds'] : ['income', 'spending'];

  const cell = ({ key, ...row }: PeriodRow, part: ReportPart) => {
    const money = <Money amount={row[part]} currency={currency} />;
    if (row[part] === 0) return money;
    return <DrillCell onClick={() => onDrill({ currency, period: key, part })}>{money}</DrillCell>;
  };
  const columns: DataColumn<PeriodRow>[] = [
    {
      id: 'period',
      header: 'Period',
      value: ({ key }) => key,
      cell: ({ key }) => periodLabel(key),
      footer: 'Total',
    },
    ...parts.map((part) => ({
      id: part,
      header: partLabels[part],
      numeric: true,
      value: (row: PeriodRow) => row[part],
      cell: (row: PeriodRow) => cell(row, part),
      footer: <Money amount={total[part]} currency={currency} />,
    })),
    {
      id: 'net',
      header: 'Net',
      numeric: true,
      value: ({ amount }) => amount,
      cell: ({ amount }) => <Money amount={amount} currency={currency} tone="direction" />,
      footer: <Money amount={total.amount} currency={currency} tone="direction" />,
    },
  ];
  return (
    <DataTable
      label={`Net income by ${report.bucket}, ${currency}`}
      rows={rows}
      columns={columns}
      getRowId={({ key }) => key}
      getRowLabel={({ key }) => periodLabel(key)}
      onRowActivate={({ key }) => onDrill({ currency, period: key })}
      renderCard={(row) => (
        <div className="space-y-1">
          <div className="flex justify-between gap-3 font-medium">
            {periodLabel(row.key)}
            <Money amount={row.amount} currency={currency} tone="direction" />
          </div>
          <div className="flex flex-wrap gap-x-4 text-xs text-muted-foreground">
            {parts.map((part) => (
              <span key={part}>
                {partLabels[part]} {cell(row, part)}
              </span>
            ))}
          </div>
        </div>
      )}
    />
  );
}
