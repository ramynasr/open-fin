import { Link } from '@tanstack/react-router';
import { ArrowUpRight } from 'lucide-react';
import { type Ref, useEffect, useRef } from 'react';
import type { ExpectedEvent } from '@/shared/calendar';
import { filterToParams } from '@/shared/filters';
import type { CurrencyProjection } from '@/shared/projection';
import { Money } from '@/web/components/money';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/web/components/ui/sheet';
import { useTransactionEditor } from '@/web/features/transactions/use-transaction-editor';
import { formatDate } from '@/web/lib/date-text';
import {
  describeEvent,
  EventMarks,
  eventName,
  type NameOf,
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
  /** Where the focus goes when the panel closes. */
  finalFocus: () => HTMLElement | null;
}

/**
 * What happens on one day of a projection, in a panel at the side. While a transaction is open from
 * it, the panel stays, even when the day has passed since: what was typed would be lost with it.
 */
export function DayPanel({ open, nameOf, onClose, finalFocus }: DayPanelProps) {
  // What was open stays in the panel while it slides out.
  const last = useRef<OpenDay | null>(null);
  if (open) last.current = open;
  const title = useRef<HTMLHeadingElement>(null);
  const opener = useRef<Element | null>(null);
  const editor = useTransactionEditor({
    finalFocus: () => {
      const from = opener.current;
      return from instanceof HTMLElement && from.isConnected ? from : title.current;
    },
  });
  const { forget } = editor;
  const shown = open && `${open.date} ${open.projection.currency}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a transaction asked for from one day has no place on another, nor after closing
  useEffect(() => forget, [shown, forget]);
  const projection = open?.projection;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a transaction can leave the day with the new figures, and take its focused button with it
  useEffect(() => {
    if (!opener.current || opener.current.isConnected) return;
    opener.current = null;
    if (document.activeElement === document.body) title.current?.focus();
  }, [projection]);
  return (
    <Sheet open={open !== null || editor.isOpen} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <SheetContent
        finalFocus={finalFocus}
        className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-lg"
      >
        {last.current && (
          <Day
            {...last.current}
            nameOf={nameOf}
            titleRef={title}
            onOpenTransaction={(id, from) => {
              opener.current = from;
              editor.open(id);
            }}
          />
        )}
        {editor.dialog}
      </SheetContent>
    </Sheet>
  );
}

interface DayProps extends OpenDay {
  nameOf: NameOf;
  titleRef: Ref<HTMLHeadingElement>;
  onOpenTransaction: (id: string, from: Element) => void;
}

function Day({ date, projection, nameOf, titleRef, onOpenTransaction }: DayProps) {
  const { currency, days, accounts } = projection;
  const events = projection.events.filter((event) => event.day === date);
  const balance = days.find((day) => day.date === date)?.balance ?? 0;
  const entered = events.filter(({ source }) => source === 'transaction');
  return (
    <>
      <div className="space-y-1 border-b px-5 py-4 pr-12">
        <SheetTitle ref={titleRef} tabIndex={-1} className="outline-none">
          {formatDate(date)}
        </SheetTitle>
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
      {entered.length > 0 && (
        <div className="border-t bg-muted/50 px-5 py-3">
          <Link
            to="/transactions"
            // The register keeps its filter under the same names.
            search={
              filterToParams({
                accountIds: accounts.map(({ id }) => id),
                dates: { kind: 'fixed', from: date, to: date },
              }) as never
            }
            className={buttonVariants({ variant: 'outline' })}
          >
            Open in Transactions <ArrowUpRight aria-hidden />
          </Link>
        </div>
      )}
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
  const link = event.source === 'occurrence' ? seriesLink(event.seriesId) : null;
  return (
    <li className="space-y-2 py-3">
      <div className="flex items-baseline justify-between gap-4">
        <span className="min-w-0 font-medium break-words">
          {link ? <Link {...link}>{eventName(event)}</Link> : eventName(event)}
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
