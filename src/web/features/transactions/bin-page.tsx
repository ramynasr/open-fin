import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { cn } from 'cn';
import { Trash2 } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { DeletedTransaction } from '@/shared/transactions';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { type DataColumn, DataTable } from '@/web/components/data-table';
import { FailedRefresh } from '@/web/components/figures';
import { Money } from '@/web/components/money';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState, ErrorState } from '@/web/components/states';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { DropdownMenuSeparator } from '@/web/components/ui/dropdown-menu';
import { formatDate } from '@/web/lib/date-text';
import { noRows, pruneSelection, type RowSelection } from '@/web/lib/row-selection';
import { useKeptFocus } from '../accounts/use-kept-focus';
import { formatMoment } from '../imports/labels';
import { RowAction, RowMenu } from '../records/parts';
import { deletedQuery, describeRows, usePurge, useRestoreDeleted } from './bin-queries';
import { FilesMark, payeeText } from './cells';
import { type Lookup, useLookup } from './lookup';
import { countRows } from './queries';

// Without `cn` the border of the base style, which cannot be seen, wins in light mode.
const linkStyle = cn(buttonVariants({ variant: 'outline' }));

/** Leads to the bin. */
export const BinLink = () => (
  <Link to="/transactions/deleted" className={linkStyle}>
    <Trash2 aria-hidden /> Deleted
  </Link>
);

const none: DeletedTransaction[] = [];

const accountOf = ({ accountId }: DeletedTransaction, lookup: Lookup) =>
  lookup.accounts.get(accountId)?.name ?? '';

const PayeeCell = ({ row }: { row: DeletedTransaction }) => (
  <span className="flex items-center gap-1.5">
    <span className="truncate" title={payeeText(row)}>
      {payeeText(row)}
    </span>
    <FilesMark files={row.files.length} />
  </span>
);

const Amount = ({ row: { amount, currency } }: { row: DeletedTransaction }) => (
  <Money amount={amount} currency={currency} tone="direction" />
);

/** What was deleted, for the owner to restore or to delete for good. */
export function BinPage() {
  const bin = useQuery(deletedQuery);
  const { data: rows = none, isPending, isError, error, refetch } = bin;
  const lookup = useLookup();
  const restore = useRestoreDeleted();
  const purge = usePurge();
  const [selection, setSelection] = useState<RowSelection>(noRows);
  /** What the question is about, and still was while it fades out. */
  const [question, setQuestion] = useState({ rows: none, isEverything: false });
  const [isAsking, setAsking] = useState(false);
  const box = useRef<HTMLElement>(null);
  // The table goes with the last row.
  const restingPlace = () => box.current?.querySelector<HTMLElement>('[role=grid]') ?? box.current;
  const keepsFocus = useKeptFocus(rows, restingPlace);
  const isBusy = restore.isPending || purge.isPending;

  function ask(some: DeletedTransaction[], isEverything = false) {
    // Or a cancelled question would leave the focus where the one before it did.
    purge.reset();
    setQuestion({ rows: some, isEverything });
    setAsking(true);
  }

  const menu = (row: DeletedTransaction) => (
    <RowMenu name={payeeText(row)} shortcut="M" isBusy={isBusy}>
      <RowAction onClick={() => restore.mutate([row])}>Restore</RowAction>
      {row.files.map(({ id, fileName }) => (
        <RowAction
          key={id}
          className="wrap-anywhere"
          render={<a href={`/api/attachments/${id}/file`} download />}
        >
          Download {fileName}
        </RowAction>
      ))}
      <DropdownMenuSeparator />
      <RowAction variant="destructive" onClick={() => ask([row])}>
        Delete for good…
      </RowAction>
    </RowMenu>
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the menu only changes with these
  const columns = useMemo<DataColumn<DeletedTransaction>[]>(
    () => [
      {
        id: 'date',
        header: 'Date',
        value: ({ date }) => date,
        cell: ({ date }) => formatDate(date),
        sortDescFirst: true,
        width: 120,
      },
      { id: 'payee', header: 'Payee', value: payeeText, cell: (row) => <PayeeCell row={row} /> },
      {
        id: 'amount',
        header: 'Amount',
        value: ({ amount }) => amount,
        cell: (row) => <Amount row={row} />,
        numeric: true,
        width: 130,
      },
      { id: 'account', header: 'Account', value: (row) => accountOf(row, lookup), width: 170 },
      {
        id: 'deleted',
        header: 'Deleted',
        value: ({ deletedAt }) => deletedAt,
        cell: ({ deletedAt }) => formatMoment(deletedAt),
        sortDescFirst: true,
        width: 120,
      },
      { id: 'actions', header: 'Actions', cell: menu, align: 'end', sortable: false, width: 76 },
    ],
    [lookup, isBusy],
  );

  const chosen = pruneSelection(
    selection,
    rows.map(({ id }) => id),
  );
  const selected = rows.filter(({ id }) => chosen.kind === 'rows' && chosen.ids.has(id));

  return (
    <PageShell
      title="Deleted transactions"
      description="They count nowhere, and stay here until you restore them or delete them for good."
      actions={
        <>
          <Link to="/transactions" className={linkStyle}>
            All transactions
          </Link>
          {rows.length > 0 && (
            <Button variant="destructive" disabled={isBusy} onClick={() => ask(rows, true)}>
              Empty the bin…
            </Button>
          )}
        </>
      }
    >
      <section
        ref={box}
        tabIndex={-1}
        aria-label="The bin"
        className="outline-none"
        {...keepsFocus}
      >
        <FailedRefresh of={[bin]} />
        <DataTable
          label="Deleted transactions"
          rows={rows}
          columns={columns}
          getRowId={({ id }) => id}
          getRowLabel={(row) => `${payeeText(row)}, ${formatDate(row.date)}`}
          defaultSort={{ id: 'deleted', desc: true }}
          keyHelp="M opens a menu of actions."
          selection={{
            value: chosen,
            onChange: setSelection,
            actions: (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isBusy}
                  onClick={() => restore.mutate(selected)}
                >
                  Restore
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={isBusy}
                  onClick={() => ask(selected)}
                >
                  Delete for good…
                </Button>
              </>
            ),
          }}
          loading={isPending}
          error={
            isError &&
            rows === none && (
              <ErrorState
                title="The deleted transactions could not load"
                error={error}
                onRetry={() => void refetch()}
              />
            )
          }
          empty={
            <EmptyState
              icon={Trash2}
              title="The bin is empty"
              description="A transaction that you delete waits here, in case you want it back."
            />
          }
          renderCard={(row) => (
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="font-medium">
                  <PayeeCell row={row} />
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  {formatDate(row.date)} · {accountOf(row, lookup)}
                </div>
                <div className="text-xs text-muted-foreground">
                  Deleted {formatMoment(row.deletedAt)}
                </div>
              </div>
              <Amount row={row} />
              <div className="-ml-2">{menu(row)}</div>
            </div>
          )}
        />
      </section>
      <ConfirmDialog
        open={isAsking}
        onOpenChange={setAsking}
        // What was pressed can be gone with the rows.
        finalFocus={() => (purge.isSuccess ? restingPlace() : null)}
        title={
          question.isEverything
            ? 'Empty the bin?'
            : `Delete ${describeRows(question.rows)} for good?`
        }
        description={describePurge(question)}
        confirmLabel={question.isEverything ? 'Empty the bin' : 'Delete for good'}
        destructive
        pending={purge.isPending}
        onConfirm={() => purge.mutate(question.rows, { onSettled: () => setAsking(false) })}
      />
    </PageShell>
  );
}

function describePurge({ rows, isEverything }: { rows: unknown[]; isEverything: boolean }): string {
  const isOne = rows.length === 1;
  const sentences = [
    isEverything && `This deletes ${countRows(rows.length)} for good.`,
    `${isOne ? 'Its' : 'Their'} notes, tags and files go too. You cannot undo this.`,
    'What came from your bank stays away when it is imported again.',
  ];
  return sentences.filter(Boolean).join(' ');
}
