import { useInfiniteQuery } from '@tanstack/react-query';
import { cn } from 'cn';
import { ReceiptText, SearchX } from 'lucide-react';
import { useMemo } from 'react';
import { type Filter, filterToParams } from '@/shared/filters';
import type { TransactionRow } from '@/shared/transactions';
import { DataTable, type SortState } from '@/web/components/data-table';
import { FilterBar } from '@/web/components/filter-bar';
import { EmptyState, ErrorState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/web/components/ui/select';
import { formatDate, formatMonth } from '@/web/lib/date-text';
import { filterTypes } from '@/web/lib/filter-chips';
import type { FilterChange, OwnParams } from '@/web/lib/url-filter';
import { useMediaQuery } from '@/web/lib/use-media-query';
import { payeeText } from './cells';
import { registerColumns, TransactionCard } from './columns';
import { useLookup } from './lookup';
import { type RegisterSort, transactionsQuery } from './queries';
import { QuickSearch } from './quick-search';
import { RegisterTotals } from './totals';

interface RegisterProps {
  filter: Filter;
  onFilterChange: (change: FilterChange, own?: OwnParams) => void;
  sort: RegisterSort;
  onSortChange: (sort: RegisterSort) => void;
  onOpen: (row: TransactionRow) => void;
  onAdd: () => void;
}

/** The text has a field of its own beside the panel. */
const panelTypes = filterTypes.filter((type) => type !== 'text');

/** Headings only make sense in order of date, where the server puts pending rows first. */
function sectionOf({ status, date }: TransactionRow, sort: SortState | null) {
  if (sort?.id !== 'date') return null;
  if (status === 'pending') return { key: 'pending', label: 'Pending', pinned: true };
  return { key: date.slice(0, 7), label: formatMonth(date.slice(0, 7)) };
}

/** The transactions a filter finds, with their totals. It holds no state of its own. */
export function Register({
  filter,
  onFilterChange,
  sort,
  onSortChange,
  onOpen,
  onAdd,
}: RegisterProps) {
  const lookup = useLookup();
  const isNarrow = useMediaQuery('(width < 40rem)');
  const list = useInfiniteQuery(transactionsQuery(filter, sort));
  const { data, isFetching, isPlaceholderData } = list;

  // A row that changes between two requests could be in both pages.
  const rows = useMemo(
    () => [
      ...new Map(data?.pages.flatMap(({ items }) => items).map((row) => [row.id, row])).values(),
    ],
    [data],
  );
  const isGrouped = sort.id === 'date';
  const columns = useMemo(() => registerColumns(lookup, isGrouped), [lookup, isGrouped]);

  const params = filterToParams(filter);
  const isFiltered = Object.keys(params).length > 0;
  // While the list refreshes, the next page has to wait: asking for it would stop the refresh. A
  // failed page counts as failed until its next answer, also while that is on its way.
  const more = isFetching ? 'loading' : list.isFetchNextPageError ? 'error' : 'idle';

  return (
    <div aria-busy={isPlaceholderData} className={cn(isPlaceholderData && '**:[tbody]:opacity-60')}>
      <DataTable
        label="Transactions"
        rows={rows}
        queryKey={JSON.stringify([params, sort])}
        columns={columns}
        columnsKey="transactions"
        getRowId={(row) => row.id}
        getRowLabel={(row) => `${payeeText(row)}, ${formatDate(row.date)}`}
        getSection={sectionOf}
        sort={sort}
        onSortChange={({ id, desc }) => onSortChange({ id: id as RegisterSort['id'], desc })}
        manualSort
        onRowActivate={onOpen}
        more={list.hasNextPage ? more : undefined}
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
          isFiltered ? (
            <EmptyState
              icon={SearchX}
              title="Nothing matches"
              description="No transaction fits this search and these filters."
              action={
                <Button variant="outline" onClick={() => onFilterChange({})}>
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
            <QuickSearch
              value={filter.text}
              onChange={(text) => onFilterChange((previous) => ({ ...previous, text }))}
            />
            {isNarrow && <SortSelect value={sort} onChange={onSortChange} />}
            <FilterBar value={filter} onChange={onFilterChange} types={panelTypes} />
          </>
        }
        footer={<RegisterTotals filter={filter} />}
        renderCard={(row) => <TransactionCard row={row} lookup={lookup} />}
      />
    </div>
  );
}

const sortLabels: Record<`${RegisterSort['id']} ${'asc' | 'desc'}`, string> = {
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
