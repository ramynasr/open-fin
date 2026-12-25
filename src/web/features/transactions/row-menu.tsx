import type { TransactionRow } from '@/shared/transactions';
import { DropdownMenuItem } from '@/web/components/ui/dropdown-menu';
import { formatDate } from '@/web/lib/date-text';
import { RowMenu } from '../records/parts';
import { menuId } from '../recurring/labels';
import { payeeText } from './cells';

interface TransactionMenuProps {
  row: TransactionRow;
  onLinkSeries: (row: TransactionRow) => void;
}

/** What else can be done with one transaction. */
export function TransactionMenu({ row, onLinkSeries }: TransactionMenuProps) {
  return (
    <RowMenu id={menuId(row.id)} name={`${payeeText(row)}, ${formatDate(row.date)}`} isInTable>
      <DropdownMenuItem onClick={() => onLinkSeries(row)}>
        {row.recurringOccurrenceId
          ? 'Linked to a recurring series…'
          : 'Link to a recurring series…'}
      </DropdownMenuItem>
    </RowMenu>
  );
}
