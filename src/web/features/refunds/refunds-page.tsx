import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { cn } from 'cn';
import { Link2, Plus, Undo2 } from 'lucide-react';
import { useMemo, useRef } from 'react';
import type { Refund } from '@/shared/refunds';
import { type DataColumn, DataTable } from '@/web/components/data-table';
import { FailedRefresh } from '@/web/components/figures';
import { Money } from '@/web/components/money';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState, ErrorState } from '@/web/components/states';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { DropdownMenuItem, DropdownMenuSeparator } from '@/web/components/ui/dropdown-menu';
import { formatDate } from '@/web/lib/date-text';
import { hasNoDialog } from '@/web/lib/no-dialog';
import { useReference } from '@/web/lib/reference';
import { useToday } from '@/web/lib/today';
import { useKeptFocus } from '../accounts/use-kept-focus';
import { RowMenu } from '../records/parts';
import { menuId, sumByCurrency } from '../recurring/labels';
import { heightFor } from '../recurring/occurrence-table';
import { describeDistance } from '../recurring/schedule-text';
import { useTransactionEditor } from '../transactions/use-transaction-editor';
import { type Ask, useRefundDialogs } from './dialogs';
import { refundName, refundsQuery, useUnlinkCredit } from './queries';

const labelOf = (refund: Refund) => `${refundName(refund)}, ${formatDate(refund.expectedDate)}`;

/** The money the owner waits for, and what of it has come. */
export function RefundsPage() {
  const currentDay = useToday();
  const refunds = useQuery(refundsQuery);
  const rows = useMemo(() => refunds.data?.refunds ?? [], [refunds.data]);
  const box = useRef<HTMLElement>(null);
  const restingPlace = () => box.current?.querySelector<HTMLElement>('[role=grid]') ?? box.current;
  const { ask, dialogs } = useRefundDialogs(restingPlace);
  const keepsFocus = useKeptFocus(rows, restingPlace);
  const isEmpty = refunds.data?.refunds.length === 0;
  const add = (
    <Button onClick={() => ask({ name: 'add' })}>
      <Plus aria-hidden /> Add refund
    </Button>
  );
  return (
    <PageShell
      title="Expected refunds"
      description="Money you wait for. Each counts in the calendar until you link the transaction it came with."
      actions={
        <>
          <Link to="/calendar" className={cn(buttonVariants({ variant: 'outline' }))}>
            Calendar
          </Link>
          {!isEmpty && add}
        </>
      }
    >
      <section
        ref={box}
        tabIndex={-1}
        aria-label="Expected refunds"
        className="outline-none"
        {...keepsFocus}
      >
        <FailedRefresh of={[refunds]} />
        <RefundTable
          rows={rows}
          today={refunds.data?.today ?? currentDay}
          onAsk={ask}
          loading={refunds.isPending}
          error={
            refunds.error &&
            !refunds.data && (
              <ErrorState
                title="Your refunds could not load"
                error={refunds.error}
                onRetry={() => void refunds.refetch()}
              />
            )
          }
          empty={
            <EmptyState
              icon={Undo2}
              title="You are not waiting for any refund"
              description="Add what a shop or an insurer owes you, and you see when it is late."
              action={add}
            />
          }
        />
      </section>
      {dialogs}
    </PageShell>
  );
}

interface RefundTableProps {
  /** Those still expected first. */
  rows: Refund[];
  today: string;
  onAsk: Ask;
  loading: boolean;
  error: React.ReactNode;
  empty: React.ReactNode;
}

function RefundTable({ rows, today, onAsk, ...rest }: RefundTableProps) {
  const accounts = useReference().data?.accounts;
  const editor = useTransactionEditor();
  const { mutate: unlink } = useUnlinkCredit();

  const parts = {
    when: ({ credit, expectedDate }: Refund) =>
      credit ? `came ${formatDate(credit.date)}` : describeDistance(expectedDate, today),
    where({ credit, accountId }: Refund) {
      const account = accounts?.find(({ id }) => id === (credit?.accountId ?? accountId));
      return account && `${account.name}${account.closed ? ' (closed)' : ''}`;
    },
    amount: ({ credit, amount, currency }: Refund) => (
      <>
        <Money
          amount={credit?.amount ?? amount}
          currency={currency}
          tone="direction"
          className="font-semibold"
        />
        {credit && credit.amount !== amount && (
          <span className="block text-xs text-muted-foreground">
            expected <Money amount={amount} currency={currency} />
          </span>
        )}
      </>
    ),
    actions: (row: Refund) => (
      <span className="flex items-center justify-end gap-1">
        {row.status === 'expected' && (
          <Button
            variant="outline"
            size="sm"
            tabIndex={-1}
            className="max-md:h-10 max-sm:w-10"
            title="Link its transaction (L)"
            aria-label={`Link the transaction of ${labelOf(row)}`}
            aria-keyshortcuts="L"
            onClick={() => onAsk({ name: 'link', refund: row })}
          >
            <Link2 aria-hidden /> <span className="max-sm:hidden">Link</span>
          </Button>
        )}
        <RowMenu id={menuId(row.id)} name={labelOf(row)} shortcut="M">
          {row.credit ? (
            <>
              <DropdownMenuItem
                onClick={() =>
                  // Not over a dialog of this page that was opened before the answer came.
                  editor.open(row.credit?.id ?? '', hasNoDialog)
                }
              >
                Open the transaction…
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => unlink(row)}>
                Unlink the transaction
              </DropdownMenuItem>
            </>
          ) : (
            <DropdownMenuItem onClick={() => onAsk({ name: 'edit', refund: row })}>
              Edit…
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onClick={() => onAsk({ name: 'delete', refund: row })}
          >
            Delete…
          </DropdownMenuItem>
        </RowMenu>
      </span>
    ),
  };
  const hint = ({ isLeftOut }: Refund) =>
    isLeftOut && (
      <span className="block whitespace-normal text-xs text-muted-foreground">
        Its transaction is filed as a transfer, so spending leaves it out.
      </span>
    );
  const lateness = ({ overdue }: Refund) =>
    overdue ? 'text-destructive' : 'text-muted-foreground';

  const columns: DataColumn<Refund>[] = [
    {
      id: 'expected',
      header: 'Expected',
      width: 160,
      cell: (row) => (
        <>
          <span className="block">{formatDate(row.expectedDate)}</span>
          <span className={cn('block text-xs', lateness(row))}>{parts.when(row)}</span>
        </>
      ),
    },
    {
      id: 'from',
      header: 'From',
      cell: (row) => (
        <>
          <span className="block truncate font-medium">{refundName(row)}</span>
          {row.notes && (
            <span className="block truncate text-xs text-muted-foreground">{row.notes}</span>
          )}
          {hint(row)}
        </>
      ),
    },
    { id: 'account', header: 'Into', width: 200, cell: parts.where },
    { id: 'amount', header: 'Amount', numeric: true, width: 150, cell: parts.amount },
    { id: 'actions', header: 'Actions', width: 140, align: 'end', cell: parts.actions },
  ];
  const expected = rows.filter(({ status }) => status === 'expected');

  return (
    <>
      <DataTable
        label="Expected refunds"
        rows={rows}
        columns={columns}
        getRowId={({ id }) => id}
        getRowLabel={labelOf}
        getSection={({ status }) =>
          status === 'received'
            ? { key: status, label: 'Received' }
            : {
                key: status,
                label: (
                  <span className="flex flex-wrap items-center gap-x-4 py-1">
                    <span className="mr-auto">Expected</span>
                    {sumByCurrency(expected).map((sum) => (
                      <Money key={sum.currency} {...sum} className="text-foreground" />
                    ))}
                  </span>
                ),
              }
        }
        density="comfortable"
        className={heightFor(rows)}
        keyHelp="L links its transaction, and M opens its other actions."
        renderCard={(row) => (
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="truncate font-medium">{refundName(row)}</div>
              <div className="truncate text-xs text-muted-foreground">
                {!row.credit && `${formatDate(row.expectedDate)}, `}
                <span className={lateness(row)}>{parts.when(row)}</span>
              </div>
              <div className="truncate text-xs text-muted-foreground">{parts.where(row)}</div>
              {hint(row)}
            </div>
            <div className="shrink-0 text-right">{parts.amount(row)}</div>
            {parts.actions(row)}
          </div>
        )}
        {...rest}
      />
      {editor.dialog}
    </>
  );
}
