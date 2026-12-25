import { asc, inArray } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { goalEntries, goals } from '../../db/schema/index.ts';
import { toIsoDate } from '../../shared/dates.ts';
import { type GoalMonth, goalMonth, setAsideBy } from '../../shared/goals.ts';
import type { Currency } from '../../shared/money.ts';

type GoalRow = typeof goals.$inferSelect;
type EntryRow = typeof goalEntries.$inferSelect;

/** A goal as `src/shared/goals.ts` works with it. */
export interface GoalRecord {
  goal: GoalRow & { endedOn: string | null };
  /** Oldest first. */
  entries: EntryRow[];
}

/** The goals with these ids, or all of them, in their order. */
export function readGoalRecords(db: Db, ids?: string[]): GoalRecord[] {
  const rows = db
    .select()
    .from(goals)
    .where(ids && inArray(goals.id, ids))
    .orderBy(asc(goals.position), asc(goals.id))
    .all();
  const entries = db
    .select()
    .from(goalEntries)
    .where(ids && inArray(goalEntries.goalId, ids))
    .orderBy(asc(goalEntries.date), asc(goalEntries.id))
    .all();
  const byGoal = Map.groupBy(entries, ({ goalId }) => goalId);
  return rows.map((row) => ({
    goal: { ...row, endedOn: row.completedAt && toIsoDate(new Date(row.completedAt)) },
    entries: byGoal.get(row.id) ?? [],
  }));
}

export interface AccountGoals {
  /** What all goals have set aside in the account. */
  setAside: number;
  /** The names of the goals that have entries there, or take their contributions from it. */
  names: string[];
}

/** What goals have to do with each account, by its id. Accounts without a goal are not in it. */
export function goalsByAccount(db: Db): Map<string, AccountGoals> {
  const found = new Map<string, AccountGoals>();
  for (const { goal, entries } of readGoalRecords(db)) {
    const used = new Set([...entries.map(({ accountId }) => accountId), goal.accountId]);
    for (const id of used) {
      if (id === null) continue;
      const { setAside, names } = found.get(id) ?? { setAside: 0, names: [] };
      const own = entries.filter(({ accountId }) => accountId === id);
      const sum = own.reduce((total, entry) => total + setAsideBy(entry), setAside);
      found.set(id, { setAside: sum, names: [...names, goal.name] });
    }
  }
  return found;
}

export interface PlannedGoal extends GoalMonth {
  id: string;
  name: string;
  currency: Currency;
}

/** What each goal that is part of the plan takes in a month, seen on the day `on`. */
export const goalsInPlan = (db: Db, month: string, on: string): PlannedGoal[] =>
  readGoalRecords(db)
    .filter(({ goal }) => goal.includeInPlan)
    .map(({ goal, entries }) => {
      const { id, name, currency } = goal;
      return { id, name, currency, ...goalMonth(goal, entries, month, on) };
    })
    .filter(({ due, contributed, released }) => due + contributed + released > 0);
