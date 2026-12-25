import type { TransactionRow } from '@/shared/transactions';
import type { DataColumn } from '@/web/components/data-table';
import { formatDate } from '@/web/lib/date-text';
import {
  AmountCell,
  CategoryCell,
  FlagMark,
  PendingMark,
  payeeText,
  ReviewedMark,
  TagsCell,
} from './cells';
import { allNotes, allTagIds, type Lookup } from './lookup';

/** `isGrouped` is while a heading above the rows says which of them are pending. */
export const registerColumns = (
  lookup: Lookup,
  isGrouped: boolean,
): DataColumn<TransactionRow>[] => [
  {
    id: 'date',
    header: 'Date',
    value: (row) => row.date,
    cell: (row) => (
      <>
        {formatDate(row.date)} {!isGrouped && row.status === 'pending' && <PendingMark />}
      </>
    ),
    sortDescFirst: true,
    hideable: false,
    width: 124,
  },
  {
    id: 'payee',
    header: 'Payee',
    value: payeeText,
    cell: (row) => row.payeeName ?? <span className="text-muted-foreground">{payeeText(row)}</span>,
    hideable: false,
  },
  {
    id: 'category',
    header: 'Category',
    cell: (row) => <CategoryCell row={row} lookup={lookup} />,
  },
  {
    id: 'amount',
    header: 'Amount',
    value: (row) => row.matchedAmount,
    cell: (row) => <AmountCell row={row} lookup={lookup} />,
    numeric: true,
    hideable: false,
    width: 140,
  },
  {
    id: 'account',
    header: 'Account',
    cell: (row) => lookup.accounts.get(row.accountId)?.name,
    width: 140,
  },
  {
    id: 'tags',
    header: 'Tags',
    cell: (row) => <TagsCell tagIds={allTagIds(row)} lookup={lookup} />,
    width: 120,
  },
  { id: 'notes', header: 'Notes', cell: allNotes, defaultHidden: true },
  {
    id: 'status',
    header: 'Status',
    cell: (row) => (row.status === 'pending' ? 'Pending' : 'Cleared'),
    defaultHidden: true,
    width: 90,
  },
  {
    id: 'reviewed',
    header: 'Reviewed',
    cell: (row) => <ReviewedMark reviewed={row.reviewed} />,
    align: 'center',
    width: 84,
  },
  {
    id: 'flag',
    header: 'Flag',
    cell: (row) => <FlagMark flag={row.flag} />,
    align: 'center',
    defaultHidden: true,
    width: 60,
  },
];

export function TransactionCard({ row, lookup }: { row: TransactionRow; lookup: Lookup }) {
  return (
    <div className="flex justify-between gap-3">
      <div className="min-w-0 space-y-0.5">
        <div className="truncate font-medium">{payeeText(row)}</div>
        <div className="truncate text-xs">
          <CategoryCell row={row} lookup={lookup} />
        </div>
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {formatDate(row.date)}
          {row.status === 'pending' && <PendingMark />}
          <FlagMark flag={row.flag} />
          {!row.reviewed && <ReviewedMark reviewed={false} />}
        </div>
      </div>
      <div className="flex max-w-[45%] shrink-0 flex-col items-end gap-0.5">
        <AmountCell row={row} lookup={lookup} />
        <span className="max-w-full truncate text-xs text-muted-foreground">
          {lookup.accounts.get(row.accountId)?.name}
        </span>
      </div>
    </div>
  );
}
