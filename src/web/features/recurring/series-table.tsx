import { Link } from '@tanstack/react-router';
import { type ReactNode, useMemo } from 'react';
import type { Series } from '@/shared/recurring';
import { type DataColumn, DataTable } from '@/web/components/data-table';
import { Money } from '@/web/components/money';
import { Badge } from '@/web/components/ui/badge';
import { formatDate } from '@/web/lib/date-text';
import type { Ask } from './dialogs';
import { kindLabels } from './labels';
import { heightFor } from './occurrence-table';
import { SeriesMenu } from './row-menu';
import { describeSeries, seriesDate } from './schedule-text';

/** What keeps a series from working, in a word or two. */
export const problemLabels: Record<NonNullable<Series['problem']>, string> = {
  no_payee: 'No payee',
  account_closed: 'Account closed',
  schedule_unreadable: 'No schedule',
};

const nameCell = ({ id, name, problem, overdueCount }: Series) => (
  <span className="flex min-w-0 items-center gap-2">
    <Link
      to="/recurring/$seriesId"
      params={{ seriesId: id }}
      tabIndex={-1}
      className="tap-text truncate rounded-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {name}
    </Link>
    {overdueCount > 0 && <Badge variant="destructive">{overdueCount} overdue</Badge>}
    {problem && <Badge variant="destructive">{problemLabels[problem]}</Badge>}
  </span>
);
const nextText = ({ next, ended, endDate }: Series) =>
  next ? formatDate(next.dueDate) : ended && endDate ? `Ended ${seriesDate(endDate)}` : 'None open';
const amountCell = ({ amount, currency }: Series) => (
  <Money amount={amount} currency={currency} tone="direction" className="font-semibold" />
);

interface SeriesTableProps {
  /** By kind, with those that ended last. */
  rows: Series[];
  onAsk: Ask;
  onOpen: (series: Series) => void;
  loading: boolean;
  error: ReactNode;
  empty: ReactNode;
  toolbar?: ReactNode;
}

export function SeriesTable({ onAsk, onOpen, ...rest }: SeriesTableProps) {
  const columns = useMemo(
    (): DataColumn<Series>[] => [
      { id: 'name', header: 'Name', cell: nameCell },
      {
        id: 'schedule',
        header: 'Falls due',
        cell: (series) => <span title={describeSeries(series)}>{describeSeries(series)}</span>,
      },
      { id: 'next', header: 'Next', width: 150, cell: nextText },
      { id: 'amount', header: 'Amount', numeric: true, width: 130, cell: amountCell },
      {
        id: 'yearly',
        header: 'Next 12 months',
        numeric: true,
        width: 150,
        cell: ({ yearly, currency }) => <Money amount={yearly} currency={currency} />,
      },
      {
        id: 'actions',
        header: 'Actions',
        width: 72,
        align: 'end',
        cell: (series) => <SeriesMenu series={series} onAsk={onAsk} isInTable />,
      },
    ],
    [onAsk],
  );
  return (
    <DataTable
      label="Series"
      columns={columns}
      getRowId={({ id }) => id}
      getRowLabel={({ name }) => name}
      getSection={({ kind, ended }) =>
        ended ? { key: 'ended', label: 'Ended' } : { key: kind, label: kindLabels[kind][1] }
      }
      density="comfortable"
      className={heightFor(rest.rows)}
      onRowActivate={onOpen}
      keyHelp="M opens its actions."
      renderCard={(series) => (
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            {nameCell(series)}
            <div className="text-xs text-muted-foreground">{describeSeries(series)}</div>
            <div className="truncate text-xs text-muted-foreground">
              {series.next && 'Next: '}
              {nextText(series)}
            </div>
          </div>
          <div className="shrink-0">{amountCell(series)}</div>
          <SeriesMenu series={series} onAsk={onAsk} isInTable />
        </div>
      )}
      {...rest}
    />
  );
}
