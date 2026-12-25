import { Ban, CircleCheck, Clock, type LucideIcon, Receipt, TriangleAlert } from 'lucide-react';
import type { CalendarEntry, CalendarTotal } from '@/shared/calendar';
import { formatMoney } from '@/shared/money';
import { Money, useAmountsHidden } from '@/web/components/money';
import { formatDate } from '@/web/lib/date-text';
import { describeKind, expectedRefund, type NameOf } from './event-text';

type EntryStatus = 'upcoming' | 'overdue' | 'paid' | 'dismissed' | 'entered';

/** Each has a shape of its own, so that none is told by its colour. */
export const statuses: Record<EntryStatus, { label: string; icon: LucideIcon; look?: string }> = {
  overdue: { label: 'Overdue', icon: TriangleAlert, look: 'text-destructive' },
  upcoming: { label: 'Upcoming', icon: Clock },
  paid: { label: 'Paid', icon: CircleCheck, look: 'text-money-in' },
  dismissed: { label: 'Dismissed', icon: Ban },
  entered: { label: 'Transaction', icon: Receipt },
};
export function statusOf(entry: CalendarEntry): EntryStatus {
  if (entry.source !== 'transaction') return entry.status;
  return entry.paid ? 'paid' : 'entered';
}

/** What repeats goes by the name of its series, also once it is paid. */
export const entryName = (entry: CalendarEntry): string =>
  (entry.source === 'transaction' && entry.paid?.name) ||
  (entry.name ?? (entry.source === 'refund' ? 'Refund' : 'No payee'));

export const countItems = (count: number) =>
  count === 1 ? '1 item' : `${count.toLocaleString('en-CA')} items`;

/** What kind of thing it is, in a few words. */
export function describeEntry(entry: CalendarEntry, nameOf: NameOf): string {
  if (entry.source === 'occurrence') return describeKind(entry, nameOf);
  if (entry.source === 'refund') return expectedRefund;
  if (!entry.paid) return 'Transaction';
  const { dueDate } = entry.paid;
  return dueDate === entry.date ? 'Paid on the day' : `Paid, was due ${formatDate(dueDate)}`;
}

/** Money in and out of a day or month, on a line for each currency. */
export function Totals({ totals }: { totals: CalendarTotal[] }) {
  return totals.map(({ currency, in: into, out }) => (
    <span key={currency} className="flex flex-wrap justify-end gap-x-2">
      {into !== 0 && <Money amount={into} currency={currency} tone="direction" sign="always" />}
      {out !== 0 && <Money amount={out} currency={currency} />}
    </span>
  ));
}

/** The same in words, for the name of a day. */
export function useTotalsText() {
  const isHidden = useAmountsHidden();
  return (totals: CalendarTotal[]): string[] =>
    totals.flatMap(({ currency, in: into, out }) => {
      const text = (amount: number) =>
        isHidden ? 'amount hidden' : formatMoney(Math.abs(amount), currency);
      return [into !== 0 && `in ${text(into)}`, out !== 0 && `out ${text(out)}`].filter(
        (part) => part !== false,
      );
    });
}
