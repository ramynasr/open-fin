import { and, asc, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { accounts, goalEntries, goals, transactions, transfers } from '../../db/schema/index.ts';
import { type DateRange, periodOf, periodRange, toIsoDate } from '../../shared/dates.ts';
import { type GoalMonth, goalMonth, setAsideBy } from '../../shared/goals.ts';
import type { Currency } from '../../shared/money.ts';
import { inIds } from './in-ids.ts';
import { ledgerLines } from './ledger.ts';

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
  /** The names of the goals that have entries there. */
  names: string[];
}

/** What goals have in each account, by its id. Accounts without an entry are not in it. */
export function goalsByAccount(db: Db): Map<string, AccountGoals> {
  const found = new Map<string, AccountGoals>();
  for (const { goal, entries } of readGoalRecords(db)) {
    for (const id of new Set(entries.map(({ accountId }) => accountId))) {
      const { setAside, names } = found.get(id) ?? { setAside: 0, names: [] };
      const own = entries.filter(({ accountId }) => accountId === id);
      const sum = own.reduce((total, entry) => total + setAsideBy(entry), setAside);
      found.set(id, { setAside: sum, names: [...names, goal.name] });
    }
  }
  return found;
}

/**
 * The goals that need an account to keep its currency and to hold money: those with entries there, or
 * that take their contributions from it. An archived goal has nothing there any more and needs nothing.
 */
export const goalsNeeding = (db: Db, accountId: string): string[] =>
  readGoalRecords(db)
    .filter(
      ({ goal, entries }) =>
        goal.status !== 'archived' &&
        (goal.accountId === accountId || entries.some((entry) => entry.accountId === accountId)),
    )
    .map(({ goal }) => goal.name);

/** For an account that no longer suits the archived goals that took their contributions from it. */
export function dropUsualAccount(db: Db, accountId: string) {
  const isArchived = and(eq(goals.accountId, accountId), eq(goals.status, 'archived'));
  db.update(goals).set({ accountId: null }).where(isArchived).run();
}

/** The entries that name these transactions, by the id of the transaction. */
export function entriesNaming(db: Db, transactionIds: Iterable<string>): Map<string, EntryRow[]> {
  const rows = db
    .select()
    .from(goalEntries)
    .where(inIds(goalEntries.transactionId, transactionIds))
    .orderBy(asc(goalEntries.id))
    .all();
  return Map.groupBy(rows, ({ transactionId }) => transactionId ?? '');
}

export interface PlannedGoal extends GoalMonth {
  id: string;
  name: string;
  currency: Currency;
  /**
   * What was bought from it in this month: the transactions that withdrawals for the goal are linked
   * to, by the date of the transaction. The plan has taken that money off as it was set aside, so it
   * leaves `amount` of each out of other spending. All amounts of a transaction together are never more
   * than it counts as spending in the plan.
   */
  purchases: { transactionId: string; amount: number }[];
}

/**
 * What each goal that is part of the plan takes in a month, seen on the day `on`. Give it the purchases
 * of a longer range when those are read already: a transaction has one date, so what each goal pays of
 * it is the same in any range that holds the month.
 */
export function goalsInPlan(
  db: Db,
  month: string,
  on: string,
  known: GoalPurchase[] = purchasesFromGoals(db, periodRange(month)),
): PlannedGoal[] {
  const inMonth = known.filter(({ date }) => periodOf(date, 'month') === month);
  const purchases = Map.groupBy(inMonth, ({ goalId }) => goalId);
  return readGoalRecords(db)
    .filter(({ goal }) => goal.includeInPlan)
    .map(({ goal, entries }) => {
      const { id, name, currency } = goal;
      const bought = (purchases.get(id) ?? []).map(({ transactionId, amount }) => ({
        ...{ transactionId, amount },
      }));
      return {
        ...{ id, name, currency, purchases: bought },
        ...goalMonth(goal, entries, month, on),
      };
    })
    .filter((goal) => goal.due + goal.contributed + goal.released + goal.purchases.length > 0);
}

/** What a goal paid of a transaction, with the date of that. */
export interface GoalPurchase {
  goalId: string;
  transactionId: string;
  date: string;
  amount: number;
}

/**
 * What was bought from the goals in the plan, by the date of the transaction. Deleted transactions,
 * those that are now in another currency and those that are no spending are not in it. When more is
 * linked to a transaction than was spent, the entries that were made first have it. A goal that is not
 * in the plan pays for nothing here: the plan did not count what was set aside for it either.
 */
export function purchasesFromGoals(db: Db, { from, to }: DateRange): GoalPurchase[] {
  const rows = db
    .select({
      goalId: goalEntries.goalId,
      transactionId: transactions.id,
      date: transactions.date,
      amount: goalEntries.amount,
    })
    .from(goalEntries)
    .innerJoin(goals, eq(goals.id, goalEntries.goalId))
    .innerJoin(transactions, eq(transactions.id, goalEntries.transactionId))
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(
      and(
        eq(goalEntries.kind, 'withdraw_spent'),
        eq(goals.includeInPlan, true),
        eq(accounts.currency, goals.currency),
        isNull(transactions.deletedAt),
        gte(transactions.date, from),
        lte(transactions.date, to),
      ),
    )
    .orderBy(asc(transactions.date), asc(goalEntries.id))
    .all();
  const left = new Map<string, number>();
  const transactionIds = rows.map(({ transactionId }) => transactionId);
  for (const line of ledgerLines(db, { scope: 'plan', countsAs: 'expense', transactionIds })) {
    left.set(line.transactionId, (left.get(line.transactionId) ?? 0) - line.amount);
  }
  return rows.flatMap((row) => {
    const spent = left.get(row.transactionId) ?? 0;
    const amount = Math.min(row.amount, spent);
    if (amount <= 0) return [];
    left.set(row.transactionId, spent - amount);
    return [{ ...row, amount }];
  });
}

/**
 * What was put into the goals in the plan with transfers that count there too, by the line that went out.
 * The entry names the transfer, by either side. Only as much as the goal still counts: not what was
 * released in the month of the entry. With both of its sides in the plan a transfer cancels itself, so
 * it is not here.
 */
export function transfersToGoals(db: Db, range: DateRange): Map<string, number> {
  const found = new Map<string, number>();
  const sent = ledgerLines(db, {
    ...{ scope: 'plan', kinds: ['transfer'], countsAs: 'expense', ...range },
  });
  if (sent.length === 0) return found;
  const sentIds = sent.map(({ id }) => id);
  const pairs = db.select().from(transfers).where(inIds(transfers.outTransactionId, sentIds)).all();
  const transactionIds = pairs.map(({ inTransactionId }) => inTransactionId);
  const arrived = ledgerLines(db, { scope: 'all', transactionIds });
  const named = sent.flatMap((line) => {
    const pair = pairs.find(({ outTransactionId }) => outTransactionId === line.id);
    const other = arrived.find(({ id }) => id === pair?.inTransactionId);
    return other?.inPlan ? [] : [{ line, by: [line.transactionId, other?.transactionId] }];
  });
  for (const { goal, entries } of readGoalRecords(db)) {
    if (!goal.includeInPlan) continue;
    for (const own of Map.groupBy(entries, ({ date }) => periodOf(date, 'month')).values()) {
      const sum = (kind: EntryRow['kind']) =>
        own.reduce((total, entry) => total + (entry.kind === kind ? entry.amount : 0), 0);
      let left = sum('contribute') - sum('withdraw_released');
      for (const { kind, transactionId, amount } of own) {
        if (kind !== 'contribute' || !transactionId) continue;
        let due = Math.min(amount, left);
        for (const { line, by } of named) {
          if (!by.includes(transactionId) || line.currency !== goal.currency) continue;
          const before = found.get(line.id) ?? 0;
          const taken = Math.max(0, Math.min(due, 0 - line.amount - before));
          found.set(line.id, before + taken);
          due -= taken;
          left -= taken;
        }
      }
    }
  }
  return found;
}
