import { Link } from '@tanstack/react-router';
import type { ExpectedEvent } from '@/shared/calendar';
import type { CurrencyProjection } from '@/shared/projection';
import { Money } from '@/web/components/money';
import { Button } from '@/web/components/ui/button';
import { SheetDescription } from '@/web/components/ui/sheet';
import { formatDate } from '@/web/lib/date-text';
import { DaySheet, DayTitle, type DayTools, RegisterLink } from './day-sheet';
import {
  describeEvent,
  EventMarks,
  eventName,
  type NameOf,
  refundLink,
  type ShownEvent,
  seriesLink,
} from './event-text';

interface OpenDay {
  date: string;
  projection: CurrencyProjection<ExpectedEvent>;
}

interface DayPanelProps {
  /** The panel is closed while it is null. */
  open: OpenDay | null;
  nameOf: NameOf;
  onClose: () => void;
  finalFocus: () => HTMLElement | null;
}

/** What happens on one day of a projection, in a panel at the side. */
export function DayPanel({ nameOf, ...props }: DayPanelProps) {
  return (
    <DaySheet {...props} keyOf={({ date, projection }) => `${date} ${projection.currency}`}>
      {(shown, tools) => <Day {...shown} {...tools} nameOf={nameOf} />}
    </DaySheet>
  );
}

function Day({
  date,
  projection,
  nameOf,
  titleRef,
  onOpenTransaction,
}: OpenDay & DayTools & { nameOf: NameOf }) {
  const { currency, days, accounts } = projection;
  const events = projection.events.filter((event) => event.day === date);
  const balance = days.find((day) => day.date === date)?.balance ?? 0;
  const entered = events.filter(({ source }) => source === 'transaction');
  return (
    <>
      <div className="space-y-1 border-b px-5 py-4 pr-12">
        <DayTitle date={date} titleRef={titleRef} />
        <SheetDescription>
          <Money amount={balance} currency={currency} /> at the end of the day
        </SheetDescription>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5">
        {events.length === 0 ? (
          <p className="py-4 text-muted-foreground">Nothing is known to come on this day.</p>
        ) : (
          <ul aria-label={`Events of ${formatDate(date)}`} className="divide-y">
            {events.map((event) => (
              <DayEvent key={event.id} event={event} nameOf={nameOf} currency={currency}>
                {event.source === 'transaction' && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={({ currentTarget }) =>
                      onOpenTransaction(event.transactionId, currentTarget)
                    }
                  >
                    Open transaction
                  </Button>
                )}
              </DayEvent>
            ))}
          </ul>
        )}
      </div>
      {entered.length > 0 && <RegisterLink date={date} accountIds={accounts.map(({ id }) => id)} />}
    </>
  );
}

function DayEvent({
  event,
  nameOf,
  currency,
  children,
}: {
  event: ShownEvent;
  nameOf: NameOf;
  currency: CurrencyProjection<ExpectedEvent>['currency'];
  children: React.ReactNode;
}) {
  return (
    <li className="space-y-2 py-3">
      <div className="flex items-baseline justify-between gap-4">
        <span className="min-w-0 font-medium break-words">
          {event.source === 'occurrence' ? (
            <Link {...seriesLink(event.seriesId)}>{eventName(event)}</Link>
          ) : event.source === 'refund' ? (
            <Link {...refundLink}>{eventName(event)}</Link>
          ) : (
            eventName(event)
          )}
        </span>
        <Money amount={event.amount} currency={currency} tone="direction" sign="always" />
      </div>
      <div className="flex items-baseline justify-between gap-4 text-xs text-muted-foreground">
        <span className="min-w-0 break-words">
          {describeEvent(event, nameOf)} · {nameOf(event.accountId)}
        </span>
        <span className="shrink-0">
          leaves <Money amount={event.balance} currency={currency} />
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        <EventMarks event={event} />
        {children}
      </div>
    </li>
  );
}
