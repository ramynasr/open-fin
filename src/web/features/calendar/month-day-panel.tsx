import { Link } from '@tanstack/react-router';
import type { CalendarDay, CalendarEntry } from '@/shared/calendar';
import { Money } from '@/web/components/money';
import { Badge } from '@/web/components/ui/badge';
import { Button } from '@/web/components/ui/button';
import { SheetDescription } from '@/web/components/ui/sheet';
import { formatDate } from '@/web/lib/date-text';
import { DaySheet, DayTitle, type DayTools, RegisterLink } from './day-sheet';
import { countItems, describeEntry, entryName, statuses, statusOf, Totals } from './entry-text';
import { type NameOf, refundLink, seriesLink } from './event-text';

interface MonthDayPanelProps {
  /** The panel is closed while it is null. */
  open: CalendarDay | null;
  /** The accounts of the page, unless it is about all of them. */
  accountIds?: string[];
  nameOf: NameOf;
  onClose: () => void;
  finalFocus: () => HTMLElement | null;
}

/** What is due and what happened on one day of the calendar, in a panel at the side. */
export function MonthDayPanel({ accountIds, nameOf, ...props }: MonthDayPanelProps) {
  return (
    <DaySheet {...props} keyOf={({ date }) => date}>
      {(day, tools) => <Day {...{ day, accountIds, nameOf }} {...tools} />}
    </DaySheet>
  );
}

function Day({
  day: { date, entries, totals },
  accountIds,
  nameOf,
  titleRef,
  onOpenTransaction,
}: Pick<MonthDayPanelProps, 'accountIds' | 'nameOf'> & DayTools & { day: CalendarDay }) {
  const isMoved = entries.some(
    ({ amount, counted, ...entry }) =>
      !('status' in entry && entry.status === 'dismissed') && counted.in + counted.out !== amount,
  );
  return (
    <>
      <div className="flex items-start justify-between gap-4 border-b px-5 py-4 pr-14">
        <div className="space-y-1">
          <DayTitle date={date} titleRef={titleRef} />
          <SheetDescription>{countItems(entries.length)}</SheetDescription>
        </div>
        <div className="text-right">
          <Totals totals={totals} />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5">
        {entries.length === 0 ? (
          <p className="py-4 text-muted-foreground">Nothing is on this day.</p>
        ) : (
          <ul aria-label={`On ${formatDate(date)}`} className="divide-y">
            {entries.map((entry) => (
              <Entry
                key={entry.id}
                entry={entry}
                nameOf={nameOf}
                onOpen={(from) => onOpenTransaction(entry.id, from)}
              />
            ))}
          </ul>
        )}
        {isMoved && (
          <p className="border-t py-3 text-xs text-muted-foreground">
            What moves between the accounts shown here is not in the totals.
          </p>
        )}
      </div>
      {entries.some(({ source }) => source === 'transaction') && (
        <RegisterLink date={date} accountIds={accountIds} />
      )}
    </>
  );
}

interface EntryProps {
  entry: CalendarEntry;
  nameOf: NameOf;
  onOpen: (from: Element) => void;
}

function Entry({ entry, nameOf, onOpen }: EntryProps) {
  const status = statusOf(entry);
  const { label, icon: Icon } = statuses[status];
  const seriesId =
    entry.source === 'occurrence' ? entry.seriesId : 'paid' in entry && entry.paid?.seriesId;
  const link = seriesId ? seriesLink(seriesId) : entry.source === 'refund' && refundLink;
  return (
    <li className="space-y-2 py-3">
      <div className="flex items-baseline justify-between gap-4">
        <span className="min-w-0 font-medium break-words">
          {link ? <Link {...link}>{entryName(entry)}</Link> : entryName(entry)}
        </span>
        <Money
          amount={entry.amount}
          currency={entry.currency}
          tone="direction"
          sign="always"
          className={status === 'dismissed' ? 'line-through' : undefined}
        />
      </div>
      <p className="text-xs break-words text-muted-foreground">
        {describeEntry(entry, nameOf)} · {nameOf(entry.accountId)}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {status !== 'entered' && (
          <Badge variant={status === 'overdue' ? 'destructive' : 'outline'}>
            <Icon aria-hidden /> {label}
          </Badge>
        )}
        {entry.source === 'occurrence' && entry.isEstimate && (
          <Badge variant="outline">Estimate</Badge>
        )}
        {entry.source === 'transaction' && (
          <Button
            variant="outline"
            size="sm"
            aria-label={`Open transaction: ${entryName(entry)}`}
            onClick={({ currentTarget }) => onOpen(currentTarget)}
          >
            Open transaction
          </Button>
        )}
      </div>
    </li>
  );
}
