import { isNotNull } from 'drizzle-orm';
import { accounts, expectedRefunds as refunds } from '../../../db/schema/index.ts';
import { addDays, toIsoDate } from '../../../shared/dates.ts';
import { defineKind } from '../../lib/notices.ts';
import { listExpected } from './read.ts';

/** The kind of notice about refunds. It is registered in routes.ts. */
export const refundOverdue = defineKind({
  id: 'refund_overdue',
  name: 'Refund overdue',
  summary: 'A refund you expect has not come, or its transaction is not linked to it yet.',
  tells: 'each',
  fields: {
    days: {
      type: 'number',
      label: 'This long after its day',
      hint: 'You hear of each expected day once.',
      unit: 'days',
      unitOfOne: 'day',
      min: 1,
      max: 60,
      default: 1,
    },
  },
  look({ db, today, settings }) {
    const closed = db.select().from(accounts).where(isNotNull(accounts.closedAt)).all();
    const isClosed = new Set(closed.map(({ id }) => id));
    const added = new Map(
      db
        .select({ id: refunds.id, at: refunds.createdAt })
        .from(refunds)
        .all()
        .map(({ id, at }) => [id, toIsoDate(new Date(at))]),
    );
    const latest = addDays(today, -settings.days);
    return listExpected(db, today)
      .filter(({ expectedDate }) => expectedDate <= latest)
      .filter(({ accountId }) => !isClosed.has(accountId))
      .filter(({ id, expectedDate }) => {
        // Whoever enters one whose day is over knows that.
        return expectedDate >= (added.get(id) ?? '');
      })
      .map(({ id, payeeName, amount, currency, expectedDate }) => ({
        subject: id,
        // Another day is another promise, so it is news when that is over too.
        period: expectedDate,
        title: `Refund overdue: ${payeeName ?? 'no payee'}`,
        text: [{ amount, currency }, ' was expected on ', { date: expectedDate }],
        link: '/calendar/refunds',
      }));
  },
  sumUp: (rest) => [
    {
      title: `Refunds overdue: ${rest.length.toLocaleString('en-CA')} more`,
      text: [],
      link: '/calendar/refunds',
    },
  ],
});
