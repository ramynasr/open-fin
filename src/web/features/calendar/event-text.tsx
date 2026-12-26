import type { ReactNode } from 'react';
import type { ExpectedEvent } from '@/shared/calendar';
import type { ProjectedEvent } from '@/shared/projection';
import { Badge } from '@/web/components/ui/badge';
import { formatDate } from '@/web/lib/date-text';

export type ShownEvent = ProjectedEvent<ExpectedEvent>;
type Due = Extract<ExpectedEvent, { source: 'occurrence' }>;
/** The name of an account by its id. */
export type NameOf = (accountId: string) => string;

const linkLook =
  'tap-text rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring';

/** Where a refund leads to. */
export const refundLink = { to: '/calendar/refunds', className: linkLook } as const;

/** Where a recurring item leads to. */
export const seriesLink = (seriesId: string) =>
  ({
    ...{ to: '/recurring/$seriesId', params: { seriesId } },
    className: linkLook,
  }) as const;

export function eventName(event: ExpectedEvent): string {
  switch (event.source) {
    case 'occurrence':
      return event.name;
    case 'transaction':
      return event.name ?? 'No payee';
    case 'refund':
      return event.name ?? 'Refund';
    case 'balance':
      return 'Known balance';
  }
}

export const expectedRefund = 'Expected refund';

/** What kind of thing it is, in a few words. */
export function describeEvent(event: ExpectedEvent, nameOf: NameOf): string {
  switch (event.source) {
    case 'occurrence':
      return describeKind(event, nameOf);
    case 'transaction':
      return 'Entered ahead';
    case 'refund':
      return expectedRefund;
    case 'balance':
      return 'Balance reported for this day';
  }
}
/** "Bill", or "Transfer to Savings" */
export function describeKind(
  { kind, otherAccountId, amount }: Pick<Due, 'kind' | 'otherAccountId' | 'amount'>,
  nameOf: NameOf,
): string {
  if (!otherAccountId) return kindNames[kind];
  return `Transfer ${amount < 0 ? 'to' : 'from'} ${nameOf(otherAccountId)}`;
}
const kindNames = {
  income: 'Income',
  bill: 'Bill',
  subscription: 'Subscription',
  transfer: 'Transfer',
};

/** Marks for what is not as sure, or not as timely, as the rest. `isShort` leaves out since when. */
export function EventMarks({
  event,
  isShort,
}: {
  event: ShownEvent;
  isShort?: boolean;
}): ReactNode {
  return (
    <>
      {event.isLate && (
        <Badge variant="destructive">
          {isShort ? 'Overdue' : `Overdue since ${formatDate(event.date)}`}
        </Badge>
      )}
      {event.source === 'occurrence' && event.isEstimate && (
        <Badge variant="outline">Estimate</Badge>
      )}
    </>
  );
}
