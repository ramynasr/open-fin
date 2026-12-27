import {
  type InfiniteData,
  type UseInfiniteQueryResult,
  useInfiniteQuery,
} from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { cn } from 'cn';
import { ArrowUpRight, EyeOff } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { countPeriods, periodRange } from '@/shared/dates';
import { type Filter, filterToParams } from '@/shared/filters';
import type { LedgerLine } from '@/shared/ledger';
import type { Currency } from '@/shared/money';
import { perPeriod } from '@/shared/report-table';
import {
  type Drill,
  periodEnds,
  type ReportConfig,
  type ReportLinesPage,
  registerFilter,
} from '@/shared/reports';
import { type DataColumn, DataTable } from '@/web/components/data-table';
import { FailedRefresh, RefreshNotices } from '@/web/components/figures';
import { Money } from '@/web/components/money';
import { ErrorState } from '@/web/components/states';
import { buttonVariants } from '@/web/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/web/components/ui/sheet';
import { describeRange, formatDate } from '@/web/lib/date-text';
import { moreRows } from '@/web/lib/more-rows';
import { useReference } from '@/web/lib/reference';
import { useToday } from '@/web/lib/today';
import { reportLinesOptions } from './queries';
import { spanLabel } from './report-search';

interface LinesPanelProps {
  /** What the figure is of, for example the name of a category. */
  title: string;
  config: ReportConfig;
  filter: Filter;
  /** The figure whose lines to show. The panel is closed while it is null. */
  drill: Drill | null;
  onClose: () => void;
}

/** The exact lines behind one figure of a report, in a panel at the side. */
export function LinesPanel({ drill, onClose, ...props }: LinesPanelProps) {
  // What was open stays in the panel while it slides out.
  const last = useRef<LinesProps | null>(null);
  if (drill) last.current = { ...props, drill };
  return (
    <Sheet open={drill !== null} onOpenChange={(open) => !open && onClose()}>
      {/* It only draws the lines in sight, which on paper would pass for all of them. */}
      <SheetContent className="gap-0 print:hidden data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
        {last.current && <Lines {...last.current} />}
      </SheetContent>
    </Sheet>
  );
}

interface LinesProps extends Omit<LinesPanelProps, 'onClose'> {
  drill: Drill;
}

function Lines({ title, config, filter, drill }: LinesProps) {
  const lines = useInfiniteQuery(reportLinesOptions(useToday(), config, filter, drill));
  const { currency, period } = drill;
  const count = period ? periodsIn(period, config.bucket) : 0;
  const first = lines.data?.pages[0];

  return (
    <>
      <div className="space-y-1 border-b px-5 py-4 pr-12">
        <SheetTitle>{title}</SheetTitle>
        <SheetDescription>
          {period ? spanLabel(period) : describeRange(filter.dates ?? { kind: 'all' })}
        </SheetDescription>
        {first && (
          <p className="flex items-baseline gap-2">
            <Money
              amount={first.total.amount}
              currency={currency}
              className="text-xl font-semibold"
            />
            <span className="text-muted-foreground">
              {first.total.count === 1 ? '1 line' : `${first.total.count.toLocaleString()} lines`}
            </span>
          </p>
        )}
        {first && count > 1 && (
          <p className="text-muted-foreground">
            <Money amount={perPeriod(first.total.amount, count)} currency={currency} /> on average
            over {count} {config.bucket}s
          </p>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <RefreshNotices>
          <LinesTable
            label={`Lines of ${title}`}
            currency={currency}
            lines={lines}
            className="max-h-[calc(100dvh-14rem)]"
          />
        </RefreshNotices>
      </div>
      {first && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t bg-muted/50 px-5 py-3 empty:hidden">
          <RegisterLink {...{ config, filter, drill, first }} />
        </div>
      )}
    </>
  );
}

interface RegisterLinkProps {
  config: ReportConfig;
  filter: Filter;
  drill: Drill;
  /** Any page of the lines. */
  first: Pick<ReportLinesPage, 'kinds' | 'range' | 'total'>;
}

/**
 * Opens the lines of a figure in the register, and says how that list differs. There is none without
 * lines, or for a figure the report cannot have, which an old URL can name.
 */
export function RegisterLink({ config, filter, drill, first }: RegisterLinkProps) {
  const { data: reference } = useReference();
  if (!reference || first.total.count === 0) return null;
  const { kinds, range } = first;
  const { categories, accounts, tags } = reference;
  const found = registerFilter({ filter, config, drill, kinds, range, categories, accounts, tags });
  if (!found) return null;
  return (
    <>
      <Link
        to="/transactions"
        // The register keeps its filter under the same names.
        search={filterToParams(found.filter) as never}
        className={cn(buttonVariants({ variant: 'outline' }))}
      >
        Open in Transactions <ArrowUpRight aria-hidden />
      </Link>
      <p className="text-xs text-muted-foreground">
        {found.isExact
          ? 'That list shows splits whole.'
          : 'That list cannot be narrowed to exactly these lines, so it can hold many more.'}
      </p>
    </>
  );
}

interface LinesTableProps {
  label: string;
  currency: Currency;
  /** What `reportLinesOptions` asks for. */
  lines: UseInfiniteQueryResult<InfiniteData<ReportLinesPage>>;
  /** Sets the height of the list. */
  className?: string;
}

/** The lines behind a figure as a list, newest first, with more of them on scrolling. */
export function LinesTable({ label, currency, lines, className }: LinesTableProps) {
  const reference = useReference();
  const rows = useMemo(() => lines.data?.pages.flatMap(({ items }) => items) ?? [], [lines.data]);

  const names = new Map(reference.data?.categories.map(({ id, name }) => [id, name]));
  const columns: DataColumn<LedgerLine>[] = [
    { id: 'date', header: 'Date', width: 110, cell: ({ date }) => formatDate(date) },
    { id: 'payee', header: 'Payee', cell: payeeCell },
    {
      id: 'category',
      header: 'Category',
      cell: ({ categoryId }) => categoryText(names, categoryId),
    },
    {
      id: 'amount',
      header: 'Amount',
      width: 120,
      numeric: true,
      cell: ({ amount }) => <Money amount={amount} currency={currency} tone="direction" />,
    },
  ];

  function retry() {
    if (lines.isError) void lines.refetch();
    if (reference.isError) void reference.refetch();
  }

  return (
    <>
      <FailedRefresh of={[lines]} />
      <DataTable
        label={label}
        rows={rows}
        columns={columns}
        getRowId={({ id }) => id}
        getRowLabel={payeeOf}
        // Without the names of categories, every line would look as if it had none.
        loading={lines.isPending || reference.isPending}
        error={
          ((lines.isError && !lines.data) || (reference.isError && !reference.data)) && (
            <ErrorState
              title="The lines could not load"
              error={lines.error ?? reference.error}
              onRetry={retry}
            />
          )
        }
        more={moreRows(lines)}
        onEndReached={() => void lines.fetchNextPage()}
        renderCard={(line) => (
          <div className="flex justify-between gap-3">
            <div className="min-w-0">
              <div className="truncate">{payeeCell(line)}</div>
              <div className="text-xs text-muted-foreground">{formatDate(line.date)}</div>
            </div>
            <Money amount={line.amount} currency={currency} tone="direction" />
          </div>
        )}
        className={className}
      />
    </>
  );
}

/** How many periods a drill-down is about. Several are those behind an average. */
function periodsIn(period: string, bucket: ReportConfig['bucket']): number {
  const [first, last] = periodEnds(period);
  return countPeriods({ from: periodRange(first).from, to: periodRange(last).to }, bucket);
}

/** The payee, and a mark on a line that only counts because the report shows what is left out. */
const payeeCell = (line: LedgerLine) => (
  <>
    {payeeOf(line)}
    {!line.inReports && (
      <>
        ,{' '}
        <span className="text-xs text-muted-foreground">
          <EyeOff aria-hidden className="mr-1 inline size-3.5" />
          Normally left out
        </span>
      </>
    )}
  </>
);

/** The name of a category, given those of all of them. Null is a line without one. */
export const categoryText = (names: ReadonlyMap<string, string>, id: string | null) =>
  id === null ? 'Uncategorised' : (names.get(id) ?? '');

/** Who a line was paid to or came from, or the next best text there is. */
export const payeeOf = ({ payeeName, originalDescription, notes }: LedgerLine) =>
  payeeName ?? originalDescription ?? notes ?? 'No payee';
