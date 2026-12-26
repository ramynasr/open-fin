import type { Db } from '../../../db/client.ts';
import { recurringSeries as series } from '../../../db/schema/index.ts';
import { addDays, toIsoDate } from '../../../shared/dates.ts';
import type { Occurrence } from '../../../shared/recurring.ts';
import { defineKind } from '../../lib/notices.ts';
import { listOccurrences } from './read.ts';

/** The kinds of notice about what repeats. They are registered in routes.ts. */
export const billDue = defineKind({
  id: 'bill_due',
  name: 'Bill due soon',
  summary: 'A bill, a subscription or a transfer that repeats falls due soon and is not paid yet.',
  tells: 'each',
  fields: {
    days: {
      type: 'number',
      label: 'This long ahead',
      unit: 'days',
      unitOfOne: 'day',
      min: 0,
      max: 60,
      default: 3,
    },
    daysLate: {
      type: 'number',
      label: 'If it was missed, up to',
      hint: 'For a bill that fell due while Open Fin was not running. You hear of each date once.',
      unit: 'days later',
      unitOfOne: 'day later',
      min: 0,
      max: 60,
      default: 7,
    },
  },
  look({ db, today, settings }) {
    const range = { from: addDays(today, -settings.daysLate), to: addDays(today, settings.days) };
    const { occurrences } = listOccurrences(db, { ...range, status: 'open' }, today);
    const isExpected = readExpected(db, today);
    return occurrences.filter(isExpected).map(({ seriesId, name, dueDate, expected, currency }) => {
      const isLate = dueDate < today;
      return {
        // Not the occurrence: one that is moved is news for its new day, and a schedule that is changed
        // and changed back makes new ones for days that were told.
        subject: seriesId,
        period: dueDate,
        title: `${isLate ? 'Overdue' : 'Due soon'}: ${name}`,
        text: [
          { amount: Math.abs(expected), currency },
          isLate ? ' was due on ' : ' on ',
          { date: dueDate },
        ],
        link: '/recurring',
      };
    });
  },
});

/**
 * Whether the owner has to pay it, as far as that can be known. `listOccurrences` leaves out what falls
 * due from the day an account was closed.
 */
function readExpected(db: Db, today: string) {
  const added = new Map(
    db
      .select({ id: series.id, at: series.createdAt })
      .from(series)
      .all()
      .map(({ id, at }) => [id, toIsoDate(new Date(at))]),
  );
  return ({ kind, seriesId, dueDate }: Occurrence) =>
    kind !== 'income' &&
    // What was due before the owner entered the bill at all is history.
    (dueDate >= today || dueDate >= (added.get(seriesId) ?? ''));
}
