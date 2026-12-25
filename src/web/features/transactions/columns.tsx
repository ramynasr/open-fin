import type { ReactNode } from 'react';
import type { DataColumn } from '@/web/components/data-table';
import { Money } from '@/web/components/money';
import { formatDate } from '@/web/lib/date-text';
import {
  AmountCell,
  CategoryCell,
  FlagMark,
  PartText,
  PendingMark,
  payeeText,
  ReviewedMark,
  TagsCell,
} from './cells';
import { EditableCategory, EditableReviewed, EditableTags, type EditRow } from './editable-cells';
import { allNotes, currencyOf, type Lookup } from './lookup';
import type { RegisterRow } from './part-rows';

const accountColumn = ({ accounts }: Lookup): DataColumn<RegisterRow> => ({
  id: 'account',
  header: 'Account',
  cell: (row) => accounts.get(row.accountId)?.name,
  width: 140,
});

const balanceColumn = (lookup: Lookup): DataColumn<RegisterRow> => ({
  id: 'balance',
  header: 'Balance',
  cell: (row) =>
    row.balance !== null && <Money amount={row.balance} currency={currencyOf(row, lookup)} />,
  numeric: true,
  defaultHidden: true,
  width: 130,
});

interface ColumnOptions {
  lookup: Lookup;
  onEdit: EditRow;
  /** A heading above the rows says which of them are pending. */
  isGrouped: boolean;
  /** All rows are of one account, which the filter or the page already names. */
  isOneAccount: boolean;
  /** The menu at the end of a row. */
  renderMenu: (row: RegisterRow) => ReactNode;
}

/** What the row of a part shows: what it has of its own. The rest is that of the row above it. */
const partCells = (lookup: Lookup): Record<string, (row: RegisterRow) => ReactNode> => ({
  payee: (row) => <PartText row={row} />,
  category: (row) => <CategoryCell row={row} lookup={lookup} />,
  amount: (row) => <AmountCell row={row} lookup={lookup} />,
  tags: ({ tagIds }) => <TagsCell tagIds={tagIds} lookup={lookup} />,
});

export function registerColumns(options: ColumnOptions): DataColumn<RegisterRow>[] {
  const ofParts = partCells(options.lookup);
  return wholeColumns(options).map((column) => ({
    ...column,
    cell: (row) => (row.part ? ofParts[column.id]?.(row) : column.cell?.(row)),
  }));
}

const wholeColumns = ({
  lookup,
  onEdit,
  isGrouped,
  isOneAccount,
  renderMenu,
}: ColumnOptions): DataColumn<RegisterRow>[] => [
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
    cell: (row) => <EditableCategory row={row} lookup={lookup} onEdit={onEdit} />,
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
  ...(isOneAccount ? [] : [accountColumn(lookup)]),
  // Only a list by date can be read as one balance leading to the next.
  ...(isOneAccount && isGrouped ? [balanceColumn(lookup)] : []),
  {
    id: 'tags',
    header: 'Tags',
    cell: (row) => <EditableTags row={row} lookup={lookup} onEdit={onEdit} />,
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
    cell: (row) => <EditableReviewed row={row} onEdit={onEdit} />,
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
  { id: 'actions', header: 'Actions', cell: renderMenu, align: 'end', hideable: false, width: 64 },
];

interface TransactionCardProps {
  row: RegisterRow;
  lookup: Lookup;
  /** All rows are of one account, so its name says nothing. */
  isOneAccount: boolean;
  menu: ReactNode;
}

export function TransactionCard({ row, lookup, isOneAccount, menu }: TransactionCardProps) {
  if (row.part) {
    return (
      <div className="flex justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <CategoryCell row={row} lookup={lookup} />
          <div className="truncate text-xs">
            <PartText row={row} />
          </div>
        </div>
        <AmountCell row={row} lookup={lookup} />
      </div>
    );
  }
  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1 space-y-0.5">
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
      <div className="flex max-w-[45%] shrink-0 flex-col items-end gap-0.5 self-start">
        <AmountCell row={row} lookup={lookup} />
        {!isOneAccount && (
          <span className="max-w-full truncate text-xs text-muted-foreground">
            {lookup.accounts.get(row.accountId)?.name}
          </span>
        )}
      </div>
      <div className="-ml-2">{menu}</div>
    </div>
  );
}
