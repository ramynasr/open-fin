import { Ellipsis } from 'lucide-react';
import { useRef } from 'react';
import type { TransactionRow } from '@/shared/transactions';
import { Button } from '@/web/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/web/components/ui/dropdown-menu';
import { payeeText } from './cells';

interface TransactionMenuProps {
  row: TransactionRow;
  onCreateRule: (row: TransactionRow) => void;
}

/** What can be done with a transaction besides opening it and changing its cells. */
export function TransactionMenu({ row, onCreateRule }: TransactionMenuProps) {
  const button = useRef<HTMLButtonElement>(null);
  const opensDialog = useRef(false);
  // Rules pass over a split, and one without any text says nothing to look for.
  if (row.parts.length > 0 || !(row.originalDescription?.trim() || row.payeeName)) {
    return <span className="block size-7 max-sm:size-10" />;
  }
  return (
    <DropdownMenu
      onOpenChange={(isOpen) => {
        if (isOpen) opensDialog.current = false;
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button
            ref={button}
            variant="ghost"
            size="icon-sm"
            className="max-sm:size-10"
            // Like the other controls of a row it has a key, and is no Tab stop.
            tabIndex={-1}
            aria-keyshortcuts="M"
            title="Actions (M)"
            aria-label={`Actions for ${payeeText(row)}`}
          />
        }
      >
        <Ellipsis />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        // The table, whose arrow keys go on from this row. A dialog has the focus by the time the
        // menu is gone, and must keep it.
        finalFocus={() => (opensDialog.current ? false : button.current?.closest('table'))}
        className="w-64 max-md:[&_[role=menuitem]]:min-h-10"
      >
        <DropdownMenuItem
          onClick={() => {
            opensDialog.current = true;
            onCreateRule(row);
          }}
        >
          Create rule from this transaction…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
