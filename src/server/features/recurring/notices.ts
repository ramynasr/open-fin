import { addDays } from '../../../shared/dates.ts';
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
      min: 0,
      max: 60,
      default: 3,
    },
  },
  look: ({ db, today, settings }) =>
    listOccurrences(
      db,
      { from: today, to: addDays(today, settings.days), status: 'open' },
      today,
    ).occurrences.flatMap(({ id, kind, name, dueDate, expected, currency }) =>
      kind === 'income'
        ? []
        : {
            subject: id,
            title: `Due soon: ${name}`,
            text: [{ amount: Math.abs(expected), currency }, ' on ', { date: dueDate }],
            link: '/recurring',
          },
    ),
});
