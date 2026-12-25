// Loads every feature, because each says itself what kinds of notice it has.
import '../../server/app.ts';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { listSpent } from '../../server/features/trackers/service.ts';
import { balanceSeries } from '../../server/lib/ledger.ts';
import { checkNotices, startAfresh } from '../../server/lib/notices.ts';
import { addDays, periodOf } from '../../shared/dates.ts';
import {
  accounts,
  notificationMarks as marks,
  notifications,
  notificationRules as rules,
} from '../schema/index.ts';
import type { SeedContext } from './index.ts';

const daysBack = 30;
const unread = 3;

/**
 * What the household would have been told in the past month: each day is looked at as if it were that
 * day. The demo server then starts afresh, so nothing is told just because it was started.
 */
export function seedNotifications({ db, today }: SeedContext) {
  const days = Array.from({ length: daysBack }, (_, index) => addDays(today, index - daysBack));
  db.insert(rules)
    .values([
      { kind: 'low_balance', settings: lowBalance(db, days) },
      { kind: 'tracker_target', settings: nearTarget(db, days) },
    ])
    .run();
  const lookOn = (day: string, only?: string[]) =>
    checkNotices(db, { only, isDaily: true, now: new Date(`${day}T12:00:00`) });

  // The first look only learns how things are, and the demo goal can be reached on the first of the days.
  // On the 16th that was a month ago, which can be a day too early to be told.
  lookOn(addDays(today, -daysBack - 1), ['goal_reached']);
  for (const [index, day] of days.entries()) {
    if (index === days.length - 1) {
      // Everything had been sorted, until what is left now came in.
      db.update(marks).set({ holds: false }).where(eq(marks.kind, 'uncategorised')).run();
    }
    lookOn(day);
  }

  const newest = db
    .select({ id: notifications.id })
    .from(notifications)
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .all();
  const isOlder = inArray(
    notifications.id,
    newest.slice(unread).map(({ id }) => id),
  );
  db.update(notifications)
    .set({ readAt: `${today}T00:00:00.000Z` })
    .where(isOlder)
    .run();
  startAfresh(db);
}

/**
 * Watches the account that fell furthest in one day below all days before it, with a limit that it
 * went below on that day.
 */
function lowBalance(db: SeedContext['db'], days: string[]) {
  const watched = db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.kind, 'cash'), eq(accounts.currency, 'CAD'), isNull(accounts.closedAt)))
    .all()
    .flatMap(({ id }) => {
      const balances = balanceSeries(db, id, days).map(({ balance }) => balance ?? 0);
      return balances.slice(1).map((balance, index) => {
        const least = Math.min(...balances.slice(0, index + 1));
        return { id, limit: Math.floor(least / 100_00) * 100_00, drop: least - balance };
      });
    })
    .toSorted((a, b) => b.drop - a.drop)[0];
  if (!watched) throw new Error('The demo data has no account that holds money');
  return { amounts: { CAD: watched.limit, USD: 100_00 }, accountIds: [watched.id] };
}

/** 80 %, or the next lower percentage of its target that a tracker passed on one of these days. */
function nearTarget(db: SeedContext['db'], days: string[]) {
  const perDay = days.map((day) =>
    listSpent(db, day).map(({ spent, target }) => (spent * 100) / target),
  );
  for (let percent = 80; percent > 0; percent -= 1) {
    const isPassed = days.slice(1).some((day, index) => {
      const isNewMonth = periodOf(day, 'month') !== periodOf(days[index] ?? day, 'month');
      return perDay[index + 1]?.some(
        (now, tracker) =>
          now >= percent && (isNewMonth || (perDay[index]?.[tracker] ?? 0) < percent),
      );
    });
    if (isPassed) return { percent };
  }
  return {};
}
