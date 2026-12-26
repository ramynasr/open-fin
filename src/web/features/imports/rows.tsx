import { FileSearch } from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { type ImportRow, type Proposal, proposals } from '@/shared/imports';
import type { Currency } from '@/shared/money';
import { type DataColumn, DataTable } from '@/web/components/data-table';
import { Money } from '@/web/components/money';
import { SegmentedControl } from '@/web/components/segmented-control';
import { EmptyState, ErrorState } from '@/web/components/states';
import { Badge } from '@/web/components/ui/badge';
import { Button } from '@/web/components/ui/button';
import { formatDate } from '@/web/lib/date-text';
import { plural } from '@/web/lib/plural';
import { useReference } from '@/web/lib/reference';
import { Choice } from './choice';
import { actionLabel, noteLabels, problemLabels, proposalLabels } from './labels';
import type { Decision, useRows } from './queries';
import type { Changes } from './use-changes';

const labelOf = ({ payeeName, description, line }: ImportRow) =>
  payeeName ?? description ?? `line ${line}`;

export type Shown = Proposal | 'all';

/** Every row of the file with what it is and what will happen to it. */
export function Rows({
  changes,
  query,
  chosen,
  onChoose,
}: {
  changes: Changes;
  query: ReturnType<typeof useRows>;
  chosen: Shown;
  onChoose: (chosen: Shown) => void;
}) {
  const { shown: preview, isPending: isChanging, decide: send } = changes;
  const { proposed, lapsed, routes } = preview;
  const { rows, data, error, isPending, isCurrent, plan } = query;
  const decide = useCallback((decision: Decision) => send(decision, plan), [send, plan]);
  const { hasNextPage, isFetching, isFetchNextPageError } = query;
  const isSettled = isCurrent && !isChanging;
  // No page is added to rows that are about to be replaced, or that should have been.
  const more =
    !hasNextPage || (!isCurrent && !isFetching)
      ? undefined
      : isFetching || isChanging
        ? 'loading'
        : isFetchNextPageError
          ? 'error'
          : 'idle';
  const proposal = chosen === 'all' ? null : chosen;
  const reference = useReference().data;
  const total = proposals.reduce((sum, name) => sum + proposed[name], 0);
  const hasAccounts = routes.length > 1;
  const hasCategories = rows.some((row) => row.categoryId || row.newCategory);
  const accountOf = useCallback(
    (row: ImportRow) => reference?.accounts.find((account) => account.id === row.accountId),
    [reference],
  );
  const currencyOf = useCallback((row: ImportRow) => accountOf(row)?.currency, [accountOf]);
  const columns = useMemo(() => {
    const categoryOf = ({ categoryId, newCategory }: ImportRow) =>
      newCategory
        ? `${newCategory} (new)`
        : reference?.categories.find((category) => category.id === categoryId)?.name;
    const all: DataColumn<ImportRow>[] = [
      { id: 'date', header: 'Date', width: 110, cell: (row) => <DateText row={row} /> },
      {
        id: 'payee',
        header: 'Payee',
        cell: (row) => (
          <>
            <span className="block truncate font-medium">{labelOf(row)}</span>
            <Explanation row={row} currency={currencyOf(row)} />
          </>
        ),
      },
      {
        id: 'account',
        header: 'Account',
        width: 130,
        cell: (row) => {
          const name = accountOf(row)?.name;
          return (
            <span className="block truncate" title={name}>
              {name}
            </span>
          );
        },
      },
      {
        id: 'category',
        header: 'Category',
        width: 130,
        cell: (row) => <span className="text-muted-foreground">{categoryOf(row)}</span>,
      },
      {
        id: 'amount',
        header: 'Amount',
        numeric: true,
        width: 110,
        cell: (row) => <Amount row={row} currency={currencyOf(row)} />,
      },
      {
        id: 'proposal',
        header: 'What it is',
        width: 125,
        cell: ({ proposal }) => <ProposalBadge proposal={proposal} />,
      },
      {
        id: 'action',
        header: 'What to do',
        width: 148,
        cell: (row) => <ActionChoice row={row} onChange={decide} />,
      },
    ];
    return all
      .filter(({ id }) => (id !== 'category' || hasCategories) && (id !== 'account' || hasAccounts))
      .map((column) => ({ ...column, sortable: false }));
  }, [reference, accountOf, currencyOf, decide, hasAccounts, hasCategories]);

  const options = [
    { value: 'all' as const, label: `All ${total.toLocaleString('en-CA')}` },
    ...proposals
      .filter((name) => proposed[name] > 0)
      .map((name) => ({
        value: name,
        label: `${proposalLabels[name]} ${proposed[name].toLocaleString('en-CA')}`,
      })),
  ];
  const first = rows[0];
  const actions = proposal && first?.proposal === proposal ? first.actions : [];

  return (
    <section aria-labelledby="rows-heading" aria-busy={!isSettled} className="space-y-3">
      <h2 id="rows-heading" className="text-base">
        Rows
      </h2>
      {lapsed > 0 && (
        <p role="status">
          {plural(lapsed, 'choice')} you made for single rows no longer{' '}
          {lapsed === 1 ? 'counts' : 'count'}, because the rows are read another way now. Look at
          them again.
        </p>
      )}
      <DataTable
        label="Rows of the file"
        rows={rows}
        columns={columns}
        getRowId={({ line }) => String(line)}
        getRowLabel={labelOf}
        density="comfortable"
        manualSort
        loading={isPending}
        error={
          error &&
          !data && (
            <ErrorState
              title="The rows could not load"
              description={error.message}
              onRetry={() => void query.refetch()}
            />
          )
        }
        empty={
          <EmptyState
            icon={FileSearch}
            title="No rows to show yet"
            description="Choose an account above, and the rows for it appear here."
          />
        }
        more={more}
        onEndReached={() => void query.fetchNextPage()}
        toolbar={
          total > 0 && (
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
              <SegmentedControl label="Show" options={options} value={chosen} onChange={onChoose} />
              {proposal && first && actions.length > 1 && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground">For all of these:</span>
                  {actions.map((action) => (
                    <Button
                      key={action}
                      size="sm"
                      variant="outline"
                      className="max-md:h-10"
                      disabled={!isSettled}
                      focusableWhenDisabled
                      onClick={() => decide({ action, rows: { proposal, except: [] } })}
                    >
                      {actionLabel(action, { proposal, rowNotes: [] })}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          )
        }
        renderCard={(row) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <span className="min-w-0">
                <span className="block truncate font-medium">{labelOf(row)}</span>
                <span className="text-xs text-muted-foreground">
                  <DateText row={row} />
                  {hasAccounts && accountOf(row) && ` · ${accountOf(row)?.name}`}
                </span>
              </span>
              <Amount row={row} currency={currencyOf(row)} />
            </div>
            <Explanation row={row} currency={currencyOf(row)} />
            <div className="flex items-center justify-between gap-3">
              <ProposalBadge proposal={row.proposal} />
              <ActionChoice row={row} onChange={decide} />
            </div>
          </div>
        )}
      />
    </section>
  );
}

const DateText = ({ row: { date, pending } }: { row: ImportRow }) => (
  <>
    {date ? formatDate(date) : '–'}
    {pending && <span className="text-muted-foreground"> · Pending</span>}
  </>
);

interface AmountProps {
  row: ImportRow;
  /** Undefined while the accounts are loading, or when its account is gone. */
  currency: Currency | undefined;
}

const Amount = ({ row: { amount }, currency }: AmountProps) =>
  amount === null ? '–' : <Money amount={amount} currency={currency} tone="direction" />;

const ProposalBadge = ({ proposal }: { proposal: Proposal }) => (
  <Badge
    variant={
      proposal === 'invalid' ? 'destructive' : proposal === 'duplicate' ? 'secondary' : 'outline'
    }
  >
    {proposalLabels[proposal]}
  </Badge>
);

/** Why a row is not simply new. */
function Explanation({ row, currency }: AmountProps) {
  const { proposal, existing, problem, rowNotes, description, payeeName, amount, parts } = row;
  const notes = [
    ...(parts > 0 ? [`Split into ${parts}.`] : []),
    ...rowNotes.flatMap((note) => (note === 'amount_changed' ? [] : noteLabels[note])),
  ];
  const isPlain = proposal !== 'match' && !problem && notes.length === 0;
  return (
    <span className="block text-xs whitespace-normal text-muted-foreground">
      {problem && problemLabels[problem]}
      {proposal === 'match' && existing && (
        <>
          {existing.byHand
            ? 'You entered it'
            : existing.pending
              ? 'It was pending'
              : 'From another file'}
          {`: ${existing.payeeName ?? 'no payee'}, ${formatDate(existing.date)}`}
          {rowNotes.includes('amount_changed') && amount !== null && (
            <>
              {'. The amount changes from '}
              <Money amount={existing.amount} currency={currency} />
              {' to '}
              <Money amount={amount} currency={currency} />
            </>
          )}
          .{' '}
        </>
      )}
      {notes.join(' ')}
      {isPlain && description?.toLowerCase() !== payeeName?.toLowerCase() && (
        <span className="block truncate">{description}</span>
      )}
    </span>
  );
}

function ActionChoice({
  row,
  onChange,
}: {
  row: ImportRow;
  onChange: (decision: Decision) => void;
}) {
  const labels = { add: '', match: '', skip: '' };
  for (const action of row.actions) labels[action] = actionLabel(action, row);
  if (row.actions.length < 2) {
    return <span className="text-muted-foreground">{actionLabel(row.action, row)}</span>;
  }
  return (
    <Choice
      label={`What to do with ${labelOf(row)}, line ${row.line}`}
      value={row.action}
      options={row.actions}
      labels={labels}
      onChange={(action) => onChange({ action, rows: { lines: [row.line] } })}
      className="w-32"
    />
  );
}
