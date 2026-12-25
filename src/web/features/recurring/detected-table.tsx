import { Plus, SearchCheck, X } from 'lucide-react';
import { type ReactNode, useMemo } from 'react';
import type { DetectedSeries } from '@/shared/recurring';
import { type DataColumn, DataTable } from '@/web/components/data-table';
import { Money } from '@/web/components/money';
import { EmptyState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { formatDate } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import type { Ask } from './dialogs';
import { kindLabels } from './labels';
import { heightFor } from './occurrence-table';
import { useDismissDetected } from './queries';
import { describeSchedule } from './schedule-text';

interface DetectedTableProps {
  /** By kind. */
  rows: DetectedSeries[];
  onAsk: Ask;
  loading: boolean;
  error: ReactNode;
  toolbar?: ReactNode;
}

const falls = ({ schedule, startDate }: DetectedSeries) => describeSchedule(schedule, startDate);
const seen = ({ count, lastDate }: DetectedSeries) =>
  `${count} times, last on ${formatDate(lastDate)}`;
const amountCell = ({ amount, currency, matchMode }: DetectedSeries) => (
  <>
    <Money amount={amount} currency={currency} tone="direction" className="font-semibold" />
    {matchMode === 'any' && (
      <span className="block text-xs text-muted-foreground">usually, it varies</span>
    )}
  </>
);

/** What seems to repeat, to be added as a series or dismissed. */
export function DetectedTable({ onAsk, ...rest }: DetectedTableProps) {
  const accounts = useReference().data?.accounts;
  const dismiss = useDismissDetected();

  const parts = useMemo(() => {
    const add = (found: DetectedSeries) => onAsk({ name: 'add', found });
    return {
      add,
      account: ({ accountId }: DetectedSeries) =>
        accounts?.find(({ id }) => id === accountId)?.name,
      actions: (row: DetectedSeries) => (
        <span className="flex items-center justify-end gap-1">
          <Button
            variant="outline"
            size="sm"
            tabIndex={-1}
            className="max-md:h-10 max-sm:w-10"
            title="Add as a series (A)"
            aria-label={`Add ${row.payeeName} as a series`}
            aria-keyshortcuts="A"
            onClick={() => add(row)}
          >
            <Plus aria-hidden /> <span className="max-sm:hidden">Add</span>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            tabIndex={-1}
            className="max-md:size-11"
            title="Dismiss (D)"
            aria-label={`Dismiss ${row.payeeName}`}
            aria-keyshortcuts="D"
            onClick={() => dismiss(row)}
          >
            <X aria-hidden />
          </Button>
        </span>
      ),
    };
  }, [accounts, onAsk, dismiss]);

  const columns = useMemo(
    (): DataColumn<DetectedSeries>[] => [
      {
        id: 'name',
        header: 'Payee',
        cell: (row) => (
          <>
            <span className="block truncate font-medium">{row.payeeName}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {parts.account(row)}
            </span>
          </>
        ),
      },
      {
        id: 'schedule',
        header: 'Seems to fall due',
        cell: (row) => (
          <>
            <span className="block truncate" title={falls(row)}>
              {falls(row)}
            </span>
            <span className="block truncate text-xs text-muted-foreground">{seen(row)}</span>
          </>
        ),
      },
      { id: 'next', header: 'Next', width: 130, cell: ({ nextDate }) => formatDate(nextDate) },
      { id: 'amount', header: 'Amount', numeric: true, width: 140, cell: amountCell },
      { id: 'actions', header: 'Actions', width: 130, align: 'end', cell: parts.actions },
    ],
    [parts],
  );

  return (
    <DataTable
      label="Found"
      columns={columns}
      getRowId={({ key }) => key}
      getRowLabel={({ payeeName }) => payeeName}
      getSection={({ kind }) => ({ key: kind, label: kindLabels[kind][1] })}
      density="comfortable"
      className={heightFor(rest.rows)}
      onRowActivate={parts.add}
      keyHelp="A adds it as a series, and D dismisses it."
      empty={
        <EmptyState
          icon={SearchCheck}
          title="Nothing else seems to repeat"
          description="Payments with the same payee that come at regular times are shown here, for you to add or dismiss."
        />
      }
      renderCard={(row) => (
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="truncate font-medium">{row.payeeName}</div>
            <div className="text-xs text-muted-foreground">{falls(row)}</div>
            <div className="text-xs text-muted-foreground">{seen(row)}</div>
          </div>
          <div className="shrink-0 text-right">{amountCell(row)}</div>
          {parts.actions(row)}
        </div>
      )}
      {...rest}
    />
  );
}
