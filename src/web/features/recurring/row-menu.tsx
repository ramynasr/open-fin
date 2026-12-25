import type { Occurrence, Series } from '@/shared/recurring';
import { DropdownMenuItem, DropdownMenuSeparator } from '@/web/components/ui/dropdown-menu';
import { formatDate } from '@/web/lib/date-text';
import { RowMenu } from '../records/parts';
import type { Ask } from './dialogs';
import { menuId } from './labels';

interface SeriesMenuProps {
  series: Series;
  onAsk: Ask;
  isInTable?: boolean;
}

export function SeriesMenu({ series, onAsk, isInTable }: SeriesMenuProps) {
  return (
    <RowMenu id={menuId(series.id)} name={series.name} shortcut={isInTable ? 'M' : undefined}>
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
  const reason = occurrence.afterEnd
    ? 'the series ends before this date'
    : occurrence.accountClosed && 'an account of the series is closed';
  return (
    <RowMenu id={menuId(id)} name={`${name}, ${formatDate(dueDate)}`} shortcut="M">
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
          disabled={Boolean(reason)}
          onClick={() => on.onRestore(occurrence)}
          className="flex-col items-start gap-0 data-disabled:text-muted-foreground data-disabled:opacity-100"
        >
          Restore
          {reason && <span className="text-xs">Not possible: {reason}</span>}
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
