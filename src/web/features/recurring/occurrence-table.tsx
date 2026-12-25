import { Link } from '@tanstack/react-router';
import { Check } from 'lucide-react';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { Occurrence } from '@/shared/recurring';
import type { Transaction } from '@/shared/transactions';
import { type DataColumn, DataTable, type TableSection } from '@/web/components/data-table';
import { Money } from '@/web/components/money';
import { Badge } from '@/web/components/ui/badge';
import { Button } from '@/web/components/ui/button';
import { api, send } from '@/web/lib/api';
import { formatDate } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { TransactionDialog } from '../transactions/transaction-dialog';
import type { Ask } from './dialogs';
import { sumByCurrency } from './labels';
import { useOccurrenceActions } from './queries';
import { OccurrenceMenu } from './row-menu';
import { describeDistance } from './schedule-text';

interface OccurrenceTableProps {
  label: string;
  /** In the order they are shown. The rows of one section come together. */
  rows: Occurrence[];
  today: string;
  sectionOf: (occurrence: Occurrence) => TableSection;
  /** Off on the page of one series, where every row would name it. */
  namesSeries?: boolean;
  onAsk: Ask;
  onOpen?: (occurrence: Occurrence) => void;
  loading: boolean;
  error: ReactNode;
  empty: ReactNode;
  toolbar?: ReactNode;
}

/** The dates of one or more series, with what can be done about each. */
export function OccurrenceTable({
  label,
  rows,
  today,
  sectionOf,
  namesSeries = true,
  onAsk,
  onOpen,
  ...rest
}: OccurrenceTableProps) {
  const accounts = useReference().data?.accounts;
  const { dismiss, restore, unlink } = useOccurrenceActions();
  const [editing, setEditing] = useState<{ row: Transaction; isOpen: boolean; count: number }>();

  const openPayment = useCallback(async (id: string) => {
    try {
      const row = await send(api.transactions[':id'].$get({ param: { id } }));
      setEditing((last) => ({ row, isOpen: true, count: (last?.count ?? 0) + 1 }));
    } catch (error) {
      toast.error((error as Error).message);
    }
  }, []);

  // The parts of a row are plain functions, so they can be used in a table and in a card.
  const parts = useMemo(() => {
    const accountName = (id: string | null) => accounts?.find((each) => each.id === id)?.name;

    const dueText = ({ status, dueDate, transaction }: Occurrence) =>
      transaction
        ? `paid ${formatDate(transaction.date)}`
        : status === 'dismissed'
          ? 'dismissed'
          : describeDistance(dueDate, today);

    return {
      dueText,
      due: (row: Occurrence) => (
        <>
          <span className="block">{formatDate(row.dueDate)}</span>
          <span
            className={
              row.overdue ? 'block text-xs text-destructive' : 'block text-xs text-muted-foreground'
            }
          >
            {dueText(row)}
          </span>
        </>
      ),
      name: (row: Occurrence) => (
        <span className="flex min-w-0 items-center gap-2">
          {namesSeries ? (
            <Link
              to="/recurring/$seriesId"
              params={{ seriesId: row.seriesId }}
              tabIndex={-1}
              className="truncate rounded-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              {row.name}
            </Link>
          ) : (
            <span className="truncate">{row.notes ?? ''}</span>
          )}
          {row.edited && row.status === 'open' && <Badge variant="outline">Changed</Badge>}
        </span>
      ),
      where: ({ accountId, toAccountId, transaction }: Occurrence) =>
        [accountName(transaction?.accountId ?? accountId), accountName(toAccountId)]
          .filter(Boolean)
          .join(' to '),
      amount: ({ amount, expected, currency }: Occurrence) => (
        <>
          <Money amount={amount} currency={currency} tone="direction" className="font-semibold" />
          {amount !== expected && (
            <span className="block text-xs text-muted-foreground">
              expected <Money amount={expected} currency={currency} />
            </span>
          )}
        </>
      ),
      actions: (row: Occurrence) => (
        <span className="flex items-center justify-end gap-1">
          {row.status === 'open' && (
            <Button
              variant="outline"
              size="sm"
              tabIndex={-1}
              className="max-md:h-10 max-sm:w-10"
              title="Mark as paid (P)"
              aria-label={`Mark ${row.name} as paid, ${formatDate(row.dueDate)}`}
              aria-keyshortcuts="P"
              onClick={() => onAsk({ name: 'pay', occurrence: row })}
            >
              <Check aria-hidden /> <span className="max-sm:hidden">Mark paid</span>
            </Button>
          )}
          <OccurrenceMenu
            occurrence={row}
            onAsk={onAsk}
            onDismiss={dismiss}
            onRestore={restore}
            onUnlink={unlink}
            onOpenPayment={(id) => void openPayment(id)}
          />
        </span>
      ),
    };
  }, [accounts, today, namesSeries, onAsk, dismiss, restore, unlink, openPayment]);

  const columns = useMemo(
    (): DataColumn<Occurrence>[] => [
      { id: 'due', header: 'Due', width: 150, cell: parts.due },
      { id: 'name', header: namesSeries ? 'Name' : 'Notes', cell: parts.name },
      { id: 'account', header: 'Account', width: 220, cell: parts.where },
      { id: 'amount', header: 'Amount', numeric: true, width: 150, cell: parts.amount },
      { id: 'actions', header: 'Actions', width: 160, align: 'end', cell: parts.actions },
    ],
    [parts, namesSeries],
  );

  return (
    <>
      <DataTable
        label={label}
        rows={rows}
        columns={columns}
        getRowId={({ id }) => id}
        getRowLabel={({ name, dueDate }) => `${name}, ${formatDate(dueDate)}`}
        getSection={sectionOf}
        density="comfortable"
        // There are few enough for the page to scroll and not the table.
        className="max-h-none overscroll-auto"
        onRowActivate={onOpen}
        keyHelp="P marks it as paid, and M opens its other actions."
        renderCard={(row) => (
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1 space-y-0.5">
              {!namesSeries && <div>{formatDate(row.dueDate)}</div>}
              {(namesSeries || row.edited) && parts.name(row)}
              <div className="truncate text-xs text-muted-foreground">
                {namesSeries && `${formatDate(row.dueDate)}, `}
                <span className={row.overdue ? 'text-destructive' : undefined}>
                  {parts.dueText(row)}
                </span>
              </div>
              <div className="truncate text-xs text-muted-foreground">{parts.where(row)}</div>
            </div>
            <div className="shrink-0 text-right">{parts.amount(row)}</div>
            {parts.actions(row)}
          </div>
        )}
        {...rest}
      />
      {editing && (
        <TransactionDialog
          key={editing.count}
          row={editing.row}
          open={editing.isOpen}
          onOpen={(id) => void openPayment(id)}
          onOpenChange={(isOpen) => setEditing({ ...editing, isOpen })}
        />
      )}
    </>
  );
}

/** A heading with what its rows add up to, per currency. The rows are all of one kind. */
export function SectionHeading({ label, rows }: { label: string; rows: Occurrence[] }) {
  return (
    <span className="flex flex-wrap items-center gap-x-4 py-1">
      <span className="mr-auto">{label}</span>
      {sumByCurrency(rows).map(({ currency, amount }) => (
        <Money key={currency} amount={amount} currency={currency} className="text-foreground" />
      ))}
    </span>
  );
}
