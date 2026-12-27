import { useQuery } from '@tanstack/react-query';
import { Link, useSearch } from '@tanstack/react-router';
import { cn } from 'cn';
import { ArrowLeft, Printer } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { type DateRangeSpec, resolveRange } from '@/shared/dates';
import { filterFromParams } from '@/shared/filters';
import { onlyAccount, type TransactionRow } from '@/shared/transactions';
import { Money, useAmountsHidden } from '@/web/components/money';
import { ErrorState, LoadingState } from '@/web/components/states';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { describeRange, formatDate } from '@/web/lib/date-text';
import { withoutFilter } from '@/web/lib/filter-chips';
import { useReference } from '@/web/lib/reference';
import { useToday } from '@/web/lib/today';
import { describeFilter } from '../reports/report-search';
import { AmountCell, categoryText, payeeText } from './cells';
import { type Lookup, useLookup } from './lookup';
import { wholeListQuery } from './print-query';
import { countRows, type RegisterSort, sortLabels } from './queries';
import { Sums } from './totals';

/** The register as one sheet for paper or a PDF: every row of its filter, and nothing to press. */
export function PrintPage() {
  const isHidden = useAmountsHidden();
  const today = useToday();
  const search = useSearch({ from: '/transactions_/print' });
  const filter = useMemo(() => filterFromParams(search), [search]);
  const { view, sort: sortedBy = 'date', order = 'desc', ignored } = search;
  const sort: RegisterSort = { id: sortedBy, desc: order !== 'asc' };
  const [loaded, setLoaded] = useState(0);
  const list = useQuery(wholeListQuery({ ...filter, view }, sort, today, setLoaded));
  const reference = useReference();
  const lookup = useLookup();

  const accountId = onlyAccount(filter);
  const account = accountId && lookup.accounts.get(accountId)?.name;
  const title = account ? `Transactions in ${account}` : 'Transactions';
  // Without the names it would be half a sheet too.
  const both = [list, reference];
  const failed = both.find(({ isError, data }) => isError && !data);
  const data = reference.data && list.data;
  const isRefreshing = data !== undefined && both.some(({ isFetching }) => isFetching);
  const isOld = data !== undefined && both.some(({ isError }) => isError);
  const refetch = () => {
    for (const query of both) if (query.isError) void query.refetch();
  };
  const narrowed = describeFilter(
    account ? withoutFilter(filter, 'account') : filter,
    reference.data,
    isHidden,
  );
  return (
    <div className="px-4 py-5 md:px-8 print:p-0">
      <title>{`${title} – Open Fin`}</title>
      <div className="mx-auto mb-4 flex max-w-[60rem] flex-wrap items-center gap-2 print:hidden">
        <Link
          to="/transactions"
          search={search}
          className={cn(buttonVariants({ variant: 'outline' }))}
        >
          <ArrowLeft aria-hidden /> Back to the transactions
        </Link>
        <Button disabled={!data || isRefreshing} onClick={() => window.print()}>
          <Printer aria-hidden /> Print or save as PDF
        </Button>
      </div>
      {/* As wide as the paper, so that what is on screen is what comes out. */}
      <section
        // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls sideways on a narrow screen
        tabIndex={0}
        aria-label="Sheet to print"
        className="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-ring print:overflow-visible"
      >
        <article className="paper mx-auto w-[60rem] space-y-6 border p-4 print:border-0 print:p-0">
          <header className="space-y-1">
            <h1 className="text-2xl leading-tight">{title}</h1>
            {data && (
              <>
                <p>{describePeriod(filter.dates, data.rows, today)}</p>
                <p>{`${countRows(data.totals.count)}. ${sortLabels[`${sort.id} ${order}`]}.`}</p>
                <p className="text-muted-foreground">
                  {`${view === 'review' ? `To review. ${narrowed}` : narrowed}. Printed ${formatDate(today)}.`}
                </p>
                {data.totals.partly > 0 && (
                  <p className="text-muted-foreground">
                    “Part” before an amount: only the parts of that split that match count here.
                  </p>
                )}
              </>
            )}
            {/* It is on paper as well: nobody could tell an old sheet from a new one. */}
            {(isOld || isRefreshing) && (
              <div
                role={isOld ? 'alert' : undefined}
                className={cn('font-medium', !isOld && 'hidden print:block')}
              >
                This list may be out of date, because its last refresh did not finish.{' '}
                {isOld && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={isRefreshing}
                    onClick={refetch}
                    className="ml-1 print:hidden"
                  >
                    Try again
                  </Button>
                )}
              </div>
            )}
            {ignored && (
              <p role="alert" className="text-destructive">
                This link has a part that cannot be read ({ignored.split('.').join(', ')}), so the
                list is not narrowed by it.
              </p>
            )}
          </header>
          {failed ? (
            <ErrorState
              title="The transactions could not load"
              description={failed.error?.message}
              onRetry={refetch}
            />
          ) : !data ? (
            <>
              <p>{`Loading every transaction of this list: ${loaded.toLocaleString('en-CA')} so far.`}</p>
              <LoadingState label="Loading the transactions" />
            </>
          ) : data.rows.length === 0 ? (
            <p>No transaction fits this search and these filters.</p>
          ) : (
            <>
              <PaperRows
                rows={data.rows}
                lookup={lookup}
                isOneAccount={accountId !== undefined}
                hasBalance={accountId !== undefined && sort.id === 'date'}
              />
              {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for the controls of a form */}
              <div
                role="group"
                aria-label="Totals"
                className="flex break-inside-avoid items-baseline justify-between gap-x-8"
              >
                <Sums totals={data.totals} />
              </div>
            </>
          )}
        </article>
      </section>
    </div>
  );
}

/** The period in words, with its dates. Without a beginning, they are those of the rows themselves. */
function describePeriod(dates: DateRangeSpec | undefined, rows: TransactionRow[], today: string) {
  if (dates?.kind === 'fixed') return describeRange(dates);
  const words = describeRange(dates ?? { kind: 'all' });
  let { from, to } = resolveRange(dates ?? { kind: 'all' }, today);
  if (from === null) {
    if (!rows[0]) return words;
    from = to = rows[0].date;
    for (const { date } of rows) {
      if (date < from) from = date;
      if (date > to) to = date;
    }
  }
  return `${words}: ${formatDate(from)} to ${formatDate(to)}`;
}

interface PaperRowsProps {
  rows: TransactionRow[];
  lookup: Lookup;
  /** The heading names the account. */
  isOneAccount: boolean;
  hasBalance: boolean;
}

/**
 * Chromium cannot break one table of some 30,000 rows over its pages: the tab crashes. In tables of this
 * many, one right after the other, it printed 200,000.
 */
const rowsPerTable = 1000;

const cell = 'px-1.5 py-1 align-baseline';
const figure = `${cell} text-right whitespace-nowrap`;

/** Every row at once: what is not drawn is not on the paper. A long list must not be drawn twice. */
const PaperRows = memo(function PaperRows({
  rows,
  lookup,
  isOneAccount,
  hasBalance,
}: PaperRowsProps) {
  // The widths are fixed, so that the columns of all tables are in line.
  const columns: { header: string; look: string; width?: number }[] = [
    { header: 'Date', look: cell, width: 124 },
    { header: 'Payee', look: cell },
    { header: 'Category', look: cell },
    ...(isOneAccount ? [] : [{ header: 'Account', look: cell, width: 160 }]),
    { header: 'Amount', look: figure, width: 130 },
    ...(hasBalance ? [{ header: 'Balance', look: figure, width: 130 }] : []),
  ];
  const starts = Array.from(
    { length: Math.ceil(rows.length / rowsPerTable) },
    (_, index) => index * rowsPerTable,
  );
  return (
    <div>
      {starts.map((start) => (
        <table
          key={start}
          aria-label={start === 0 ? 'Transactions' : `Transactions, from row ${start + 1}`}
          className="w-full table-fixed text-[10px]"
        >
          <colgroup>
            {columns.map(({ header, width }) => (
              <col key={header} style={{ width }} />
            ))}
          </colgroup>
          <thead>
            <tr className="border-b border-input">
              {columns.map(({ header, look }) => (
                <th
                  key={header}
                  scope="col"
                  className={cn('text-left font-medium text-muted-foreground', look)}
                >
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(start, start + rowsPerTable).map((row) => (
              <tr key={row.id} className="border-b">
                <td className={cell}>
                  {formatDate(row.date)}
                  {row.status === 'pending' && ', pending'}
                </td>
                <td className={cell}>{payeeText(row)}</td>
                <td className={cell}>{categoryText({ row, lookup })}</td>
                {!isOneAccount && (
                  <td className={cell}>{lookup.accounts.get(row.accountId)?.name}</td>
                )}
                <td className={figure}>
                  <AmountCell row={row} />
                </td>
                {hasBalance && (
                  <td className={figure}>
                    {row.balance !== null && <Money amount={row.balance} currency={row.currency} />}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </div>
  );
});
