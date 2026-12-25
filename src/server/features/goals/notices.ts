import { isNotNull } from 'drizzle-orm';
import { accounts } from '../../../db/schema/index.ts';
import { goalTotals, setAsideBy } from '../../../shared/goals.ts';
import { readGoalRecords } from '../../lib/goals.ts';
import { defineKind } from '../../lib/notices.ts';

/** The kind of notice about goals. It is registered in routes.ts. */
export const goalReached = defineKind({
  id: 'goal_reached',
  name: 'Goal reached',
  summary:
    'All that a goal needs is saved. You hear it again only after it has been below its target.',
  tells: 'change',
  fields: {},
  look({ db, today }) {
    const closed = new Set(
      db
        .select({ id: accounts.id })
        .from(accounts)
        .where(isNotNull(accounts.closedAt))
        .all()
        .map(({ id }) => id),
    );
    return readGoalRecords(db).map(({ goal, entries }) => {
      const { id, name, currency, targetAmount, status } = goal;
      const { saved } = goalTotals(entries.filter(({ date }) => date <= today));
      const inClosed = entries
        .filter(({ accountId }) => closed.has(accountId))
        .reduce((sum, entry) => sum + setAsideBy(entry), 0);
      return {
        subject: id,
        holds: saved >= targetAmount,
        // Remembered all the same, so that reopening the goal or the account is no news either.
        isQuiet: status !== 'active' || inClosed > 0,
        title: `Goal reached: ${name}`,
        text: [
          { amount: saved, currency },
          ' saved, of a target of ',
          { amount: targetAmount, currency },
        ],
        link: `/goals/${id}`,
      };
    });
  },
  sumUp: (rest) => [
    {
      title: `Goals reached: ${rest.length.toLocaleString('en-CA')} more`,
      text: [],
      link: '/goals',
    },
  ],
});
