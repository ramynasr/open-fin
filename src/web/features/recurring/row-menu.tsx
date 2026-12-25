import { Ellipsis } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Occurrence, Series } from '@/shared/recurring';
import { Button } from '@/web/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/web/components/ui/dropdown-menu';
import { formatDate } from '@/web/lib/date-text';
import type { Ask } from './dialogs';
import { focusAfter, menuId } from './labels';

interface RowMenuProps {
  id: string;
  name: string;
  children: ReactNode;
}

/** In a table it is not a Tab stop, like everything there, and M opens it in the active row. */
const RowMenu = ({ id, name, children }: RowMenuProps) => (
  <DropdownMenu>
    <DropdownMenuTrigger
      id={menuId(id)}
      render={
        <Button
          variant="ghost"
          size="icon"
          className="max-md:size-11"
          title="More actions (M)"
          aria-label={`Actions for ${name}`}
          aria-keyshortcuts="M"
        />
      }
    >
      <Ellipsis />
    </DropdownMenuTrigger>
    <DropdownMenuContent
      align="end"
      finalFocus={() => focusAfter(id)}
      className="w-56 max-md:[&_[role^=menuitem]]:min-h-10"
    >
      {children}
    </DropdownMenuContent>
  </DropdownMenu>
);

export function SeriesMenu({ series, onAsk }: { series: Series; onAsk: Ask }) {
  return (
    <RowMenu id={series.id} name={series.name}>
      <DropdownMenuItem onClick={() => onAsk({ name: 'edit', series })}>Edit…</DropdownMenuItem>
      {/* For what falls due once, dismissing its only date says the same. */}
      {!series.ended && series.schedule?.every !== 'once' && (
        <DropdownMenuItem onClick={() => onAsk({ name: 'end', series })}>
          End series…
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={() => onAsk({ name: 'delete', series })}>
        Delete…
      </DropdownMenuItem>
    </RowMenu>
  );
}

export interface OccurrenceMenuProps {
  occurrence: Occurrence;
  onAsk: Ask;
  onDismiss: (occurrence: Occurrence) => void;
  onRestore: (occurrence: Occurrence) => void;
  onUnlink: (occurrence: Occurrence) => void;
  /** Shows the transaction that paid it. */
  onOpenPayment: (transactionId: string) => void;
}

/** What can be done with one date. Marking it as paid has a button of its own beside it. */
export function OccurrenceMenu({ occurrence, onAsk, ...on }: OccurrenceMenuProps) {
  const { id, name, dueDate, status, transaction } = occurrence;
  return (
    <RowMenu id={id} name={`${name}, ${formatDate(dueDate)}`}>
      {status === 'open' && (
        <>
          <DropdownMenuItem onClick={() => onAsk({ name: 'link', occurrence })}>
            Link a transaction…
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onAsk({ name: 'change', occurrence })}>
            Change this date only…
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => on.onDismiss(occurrence)}>Dismiss</DropdownMenuItem>
        </>
      )}
      {status === 'dismissed' && (
        <DropdownMenuItem
          disabled={occurrence.afterEnd}
          onClick={() => on.onRestore(occurrence)}
          className="flex-col items-start gap-0 data-disabled:text-muted-foreground data-disabled:opacity-100"
        >
          Restore
          {occurrence.afterEnd && (
            <span className="text-xs">Not possible: the series ends before this date</span>
          )}
        </DropdownMenuItem>
      )}
      {transaction && (
        <>
          <DropdownMenuItem onClick={() => on.onOpenPayment(transaction.id)}>
            Open the transaction…
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => on.onUnlink(occurrence)}>
            Unlink the transaction
          </DropdownMenuItem>
        </>
      )}
    </RowMenu>
  );
}
