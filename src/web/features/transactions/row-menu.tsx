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
  onOpen: (row: TransactionRow) => void;
  onCreateRule: (row: TransactionRow) => void;
}

/** What can be done with a transaction besides changing its cells. */
export function TransactionMenu({ row, onOpen, onCreateRule }: TransactionMenuProps) {
  // Rules pass over a split, and the text of one without a name says nothing to look for.
  const canCreateRule =
    row.parts.length === 0 && !!(row.originalDescription?.trim() || row.payeeName);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <DropdownMenu>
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
            title="More (M)"
            aria-label={`More for ${payeeText(row)}`}
          />
        }
      >
        <Ellipsis />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        // The table, whose arrow keys go on from this row.
        finalFocus={() => button.current?.closest('table') ?? null}
        className="w-64 max-md:[&_[role=menuitem]]:min-h-10"
      >
        <DropdownMenuItem onClick={() => onOpen(row)}>Edit transaction…</DropdownMenuItem>
        <DropdownMenuItem disabled={!canCreateRule} onClick={() => onCreateRule(row)}>
          Create rule from this transaction…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
