import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { cn } from 'cn';
import { CircleCheck, Download, Printer, ReceiptText, SearchX } from 'lucide-react';
import {
  type CSSProperties,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { type Filter, filterToParams } from '@/shared/filters';
import {
  inAccount,
  onlyAccount,
  type RegisterFilter,
  type TransactionRow,
} from '@/shared/transactions';
import { DataTable, type SortState } from '@/web/components/data-table';
import { type ExtraFilter, FilterBar } from '@/web/components/filter-bar';
import { EmptyState, ErrorState } from '@/web/components/states';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { Checkbox } from '@/web/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/web/components/ui/select';
import { formatDate, formatMonth } from '@/web/lib/date-text';
import { allFilterTypes, withoutFilter } from '@/web/lib/filter-chips';
import { moreRows } from '@/web/lib/more-rows';
import type { FilterChange, OwnParams } from '@/web/lib/url-filter';
import { useMediaQuery } from '@/web/lib/use-media-query';
import { useLinkSeries } from '../recurring/link-series';
import { useRuleFrom } from '../rules/use-rule-from';
import { BulkBar } from './bulk-bar';
import { payeeText } from './cells';
import { registerColumns, TransactionCard } from './columns';
import { useLookup } from './lookup';
import { partRows, type RegisterRow } from './part-rows';
import { printUrl } from './print-query';
import {
  exportUrl,
  queryName,
  type RegisterSort,
  totalsQuery,
  transactionsQuery,
  useEditRow,
} from './queries';
import { TransactionMenu } from './row-menu';
import { PinnedFilters, SavedFilters } from './saved-filters';
import { SearchBox } from './search-box';
import { RegisterTotals } from './totals';
import { readSelection, useSelection } from './use-selection';

interface RegisterProps {
  filter: Filter;
  /** The page's own view, a search param called `view`. Its changes come with those of the filter. */
  view?: RegisterFilter['view'];
  /** Shows this account only, whatever the filter says, and leaves out what would name it. */
  accountId?: string;
  onFilterChange: (change: FilterChange, own?: OwnParams) => void;
  sort: RegisterSort;
  onSortChange: (sort: RegisterSort) => void;
  onOpen: (row: TransactionRow) => void;
  onAdd: () => void;
}

/** The text has a field of its own beside the panel. */
const panelTypes = allFilterTypes.filter((type) => type !== 'text');
const typesInAccount = panelTypes.filter((type) => type !== 'account');

const viewFilter = (value: RegisterFilter['view']): ExtraFilter => ({
  key: 'view',
  label: 'Review',
  value,
  chip: () => 'To review',
  control: (value, onChange) => (
    // biome-ignore lint/a11y/noLabelWithoutControl: the checkbox brings its own input
    <label className="flex min-h-9 tap-high items-center gap-2.5">
      <Checkbox
        aria-label="Only what is left to review"
        checked={value === 'review'}
        onCheckedChange={(checked) => onChange(checked ? 'review' : undefined)}
      />
      Only what is left to review
    </label>
  ),
});

/**
 * A shadow at each side of the list with columns beyond it. The two that cover them scroll along with
 * the columns, and so uncover a side for as long as there is more of it.
 */
const edge = (side: 'left' | 'right', from: string, size: string, moves: 'local' | 'scroll') =>
  `linear-gradient(to ${side === 'left' ? 'right' : 'left'}, ${from}, transparent) ${side} / ${size} 100% no-repeat ${moves}`;
const shade = 'color-mix(in oklab, var(--foreground) 28%, transparent)';
const edges = {
  '--edges': [
    edge('left', 'var(--card) 50%', '3rem', 'local'),
    edge('right', 'var(--card) 50%', '3rem', 'local'),
    edge('left', shade, '1rem', 'scroll'),
    edge('right', shade, '1rem', 'scroll'),
  ].join(),
} as CSSProperties;

/**
 * On a page of its own, the list leaves room for what is above and below it: only the list scrolls.
 * Below it are the totals, the bar of what is selected and the margin of the page. A list that this
 * leaves less than 20rem also takes the room of the bar, until there is one. In a window too low for
 * that the page scrolls, and the lowest windows then have a higher list again.
 */
const ownPage =
  'max-h-[70dvh] [--least:20rem] [@media(height>=35rem)]:[--least:12rem] sm:[--room:calc(100dvh-var(--list-top,9.4375rem))] sm:max-h-[max(var(--least),min(20rem,var(--room)-6rem),min(70dvh,var(--room)-9.0625rem))]';

/** Tells the styles where on the page the list begins: the filters above it take one row or several. */
function useListTop(box: RefObject<HTMLElement | null>) {
  const measure = useCallback(() => {
    const frame = box.current?.querySelector('table')?.parentElement;
    if (!frame) return;
    const top = Math.round(frame.getBoundingClientRect().top + window.scrollY);
    box.current?.style.setProperty('--list-top', `${top}px`);
  }, [box]);
  // Another filter draws this again. A narrower window or a hint below the search does not, nor does a
  // heading of the page that takes another row: with that, what is around the list gets another size.
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const around = box.current?.parentElement;
    if (!around) return;
    // In the next frame, as it makes the list, and so what is observed, another size.
    const observer = new ResizeObserver(() => requestAnimationFrame(measure));
    observer.observe(around);
    return () => observer.disconnect();
  }, [box, measure]);
}

/**
 * Headings only make sense in order of date. What is pending counts as the newest: the server puts it
 * first, or last when the oldest comes first.
 */
function sectionOf({ status, date }: TransactionRow, sort: SortState | null) {
  if (sort?.id !== 'date') return null;
  if (status === 'pending') return { key: 'pending', label: 'Pending', pinned: sort.desc };
  return { key: date.slice(0, 7), label: formatMonth(date.slice(0, 7)) };
}

/** The transactions a filter finds, with their totals. Of its own it only holds the selection. */
export function Register({
  filter: wanted,
  view,
  accountId,
  onFilterChange,
  sort,
  onSortChange,
  onOpen,
  onAdd,
}: RegisterProps) {
  const lookup = useLookup();
  const isNarrow = useMediaQuery('(width < 40rem)');
  // On the page of an account, nothing in the filter may lead out of it, or say that it does.
  const filter = accountId ? withoutFilter(wanted, 'account') : wanted;
  const query = accountId ? inAccount({ ...filter, view }, accountId) : { ...filter, view };
  const list = useInfiniteQuery(transactionsQuery(query, sort));
  const totals = useQuery(totalsQuery(query));
  const { data, isPlaceholderData } = list;

  // A row that changes between two requests could be in both pages.
  const rows = useMemo(
    () => [
      ...new Map(data?.pages.flatMap(({ items }) => items).map((row) => [row.id, row])).values(),
    ],
    [data],
  );
  const isGrouped = sort.id === 'date';
  const isOneAccount = onlyAccount(query) !== undefined;
  const { mutate: editRow } = useEditRow();
  const box = useRef<HTMLDivElement>(null);
  useListTop(box);
  const toTable = () => box.current?.querySelector('table') ?? null;
  const rule = useRuleFrom(toTable);
  const { open: linkSeries, dialog: linkDialog } = useLinkSeries(toTable);
  // Always the same function, or every render would make the columns anew.
  const createRule = useRef(rule.create);
  createRule.current = rule.create;
  const renderMenu = useCallback(
    (row: TransactionRow) => (
      <TransactionMenu
        row={row}
        onCreateRule={(row) => createRule.current(row)}
        onLinkSeries={linkSeries}
      />
    ),
    [linkSeries],
  );
  const columns = useMemo(
    () =>
      registerColumns({
        lookup,
        onEdit: (row, changes) => editRow({ row, changes }),
        isGrouped,
        isOneAccount,
        renderMenu,
      }),
    [lookup, editRow, isGrouped, isOneAccount, renderMenu],
  );

  const queryKey = queryName(query, sort);
  const rowIds = useMemo(() => rows.map(({ id }) => id), [rows]);
  const selection = useSelection(queryKey, isPlaceholderData ? undefined : rowIds);
  const found = totals.isPlaceholderData ? undefined : totals.data;
  // The query is another object each time, and its name says when it is another one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  const selected = useMemo(
    () => readSelection(selection.value, query, rows, found),
    [selection.value, queryKey, rows, found],
  );

  const isFiltered = Object.keys(filterToParams(filter)).length > 0;

  // Another filter takes the place of all of this one, and of what is being typed too.
  const [searchKey, setSearchKey] = useState(0);
  const replaceFilter = ({ view, ...next }: RegisterFilter) => {
    setSearchKey((key) => key + 1);
    onFilterChange(next, { view });
  };
  // They are for all accounts, so on the page of one they would not find what they say.
  const savedOnes = !accountId && {
    value: { ...filter, view },
    onApply: replaceFilter,
  };

  return (
    <div
      ref={box}
      aria-busy={isPlaceholderData}
      style={edges}
      className={cn('space-y-3', isPlaceholderData && '**:[tbody]:opacity-60')}
    >
      {/* The list only draws the rows in sight, which on paper would pass for all of them. */}
      <p className="hidden font-medium print:block">
        This page prints only the rows that are on screen. For every transaction of this list,
        choose Print beside Export.
      </p>
      {savedOnes && <PinnedFilters {...savedOnes} />}
      <DataTable<RegisterRow>
        label="Transactions"
        className={cn('[background:var(--edges)]', accountId ? 'max-h-[70dvh]' : ownPage)}
        rows={rows}
        queryKey={queryKey}
        columns={columns}
        columnsKey="transactions"
        getRowId={(row) => row.id}
        getRowLabel={(row) => `${payeeText(row)}, ${formatDate(row.date)}`}
        getSection={sectionOf}
        sort={sort}
        onSortChange={({ id, desc }) => onSortChange({ id: id as RegisterSort['id'], desc })}
        manualSort
        getSubRows={partRows}
        onRowActivate={(row) => onOpen(row.part?.whole ?? row)}
        keyHelp="C changes the category, T the tags, F the flag, and R whether it is reviewed, in the columns that are shown. M opens a menu of actions. The right arrow shows the parts of a split, and the left arrow hides them."
        selection={{
          value: selection.value,
          onChange: selection.set,
          matchingCount: found?.count,
          actions: <BulkBar selected={selected} onDone={() => selection.clear(selection.value)} />,
        }}
        stale={isPlaceholderData}
        more={moreRows(list)}
        onEndReached={() => void list.fetchNextPage()}
        // The rows of the filter before stay until the answer is there. If it had none, saying so
        // would be about the wrong filter.
        loading={list.isPending || (isPlaceholderData && rows.length === 0)}
        error={
          list.isError &&
          !data && (
            <ErrorState
              title="The transactions could not load"
              description={list.error.message}
              onRetry={() => void list.refetch()}
            />
          )
        }
        empty={
          view === 'review' && !isFiltered ? (
            <EmptyState
              icon={CircleCheck}
              title="Nothing left to review"
              description="Every transaction is reviewed and has a category."
              action={
                <Button variant="outline" onClick={() => replaceFilter({})}>
                  Show all transactions
                </Button>
              }
            />
          ) : isFiltered ? (
            <EmptyState
              icon={SearchX}
              title="Nothing matches"
              description="No transaction fits this search and these filters."
              action={
                <Button variant="outline" onClick={() => replaceFilter({})}>
                  Clear the search and filters
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={ReceiptText}
              title="No transactions yet"
              description="Add what you spend and receive by hand, or import a file from your bank."
              action={<Button onClick={onAdd}>Add transaction</Button>}
            />
          )
        }
        toolbar={
          <>
            <SearchBox
              key={searchKey}
              value={filter}
              onChange={onFilterChange}
              isOneAccount={accountId !== undefined}
            />
            {isNarrow && <SortSelect value={sort} onChange={onSortChange} />}
            {/* With one filter, however long its chip would be, all of this is one row at 1280 px. */}
            <div className="contents sm:[&_fieldset>span]:max-w-56">
              <FilterBar
                value={filter}
                onChange={onFilterChange}
                types={accountId ? typesInAccount : panelTypes}
                extra={[viewFilter(view)]}
              />
            </div>
            {savedOnes && <SavedFilters {...savedOnes} />}
            <a
              href={exportUrl(query)}
              download
              title="Download the transactions of this list as a CSV file"
              className={cn(buttonVariants({ variant: 'outline' }))}
            >
              <Download aria-hidden /> Export
            </a>
            <a
              href={printUrl(query, sort)}
              title="Every transaction of this list as a sheet to print"
              className={cn(buttonVariants({ variant: 'outline' }))}
            >
              <Printer aria-hidden /> Print
            </a>
          </>
        }
        footer={<RegisterTotals filter={query} />}
        renderCard={(row) => (
          <TransactionCard {...{ row, lookup, isOneAccount }} menu={renderMenu(row)} />
        )}
      />
      {rule.dialog}
      {linkDialog}
    </div>
  );
}

export const sortLabels: Record<`${RegisterSort['id']} ${'asc' | 'desc'}`, string> = {
  'date desc': 'Newest first',
  'date asc': 'Oldest first',
  'amount desc': 'Most money in first',
  'amount asc': 'Most money out first',
  'payee asc': 'Payee, A to Z',
  'payee desc': 'Payee, Z to A',
};
type SortChoice = keyof typeof sortLabels;

/** For cards, which have no column headings to sort by. */
function SortSelect({
  value,
  onChange,
}: {
  value: RegisterSort;
  onChange: (sort: RegisterSort) => void;
}) {
  return (
    <Select<SortChoice>
      items={sortLabels}
      value={`${value.id} ${value.desc ? 'desc' : 'asc'}`}
      onValueChange={(choice) => {
        const [id, order] = (choice ?? 'date desc').split(' ');
        onChange({ id: id as RegisterSort['id'], desc: order === 'desc' });
      }}
    >
      <SelectTrigger aria-label="Sort by">
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        {(Object.keys(sortLabels) as SortChoice[]).map((choice) => (
          <SelectItem key={choice} value={choice}>
            {sortLabels[choice]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
