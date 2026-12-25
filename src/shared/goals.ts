import { z } from 'zod';
import { addPeriods, periodOf } from './dates.ts';
import { idSchema } from './ids.ts';
import type { Currency } from './money.ts';

/**
 * Money set aside for something. No money moves: an entry says that a part of what an account holds is
 * meant for the goal, or no longer is. Everything a page or the plan says about a goal is worked out
 * here from its entries. Months are `YYYY-MM`, and the day it is always comes from the caller.
 */
export const goalStatuses = ['active', 'completed', 'archived'] as const;
export type GoalStatus = (typeof goalStatuses)[number];
export const contributionModes = ['auto', 'manual'] as const;
export type ContributionMode = (typeof contributionModes)[number];
/** What the owner can add. `opening` is what was there already when the goal was made. */
export const newEntryKinds = ['contribute', 'withdraw_spent', 'withdraw_released'] as const;
export type EntryKind = 'opening' | (typeof newEntryKinds)[number];

/** What the arithmetic needs to know of a goal. */
export interface GoalTerms {
  targetAmount: number;
  startDate: string;
  targetDate: string | null;
  /** `auto` spreads what is left over the months up to that of the target date. */
  contributionMode: ContributionMode;
  /** For `manual`. */
  monthlyAmount: number | null;
  /** The day it was completed, or archived without that. */
  endedOn: string | null;
}

export interface EntryAmount {
  accountId: string;
  date: string;
  /** Above zero; `kind` says which way. */
  amount: number;
  kind: EntryKind;
}

const sumOf = (entries: readonly EntryAmount[], ...kinds: EntryKind[]) =>
  entries.reduce((sum, { kind, amount }) => sum + (kinds.includes(kind) ? amount : 0), 0);

/** What an entry adds to the money set aside in its account. */
export const setAsideBy = ({ kind, amount }: Pick<EntryAmount, 'kind' | 'amount'>): number =>
  kind === 'opening' || kind === 'contribute' ? amount : -amount;

export interface GoalTotals {
  /** Put in and not released. What was spent on the goal still counts. */
  saved: number;
  spent: number;
  /** Still held in the accounts for the goal: `saved` without `spent`. */
  setAside: number;
}

export function goalTotals(entries: readonly EntryAmount[]): GoalTotals {
  const spent = sumOf(entries, 'withdraw_spent');
  const setAside = entries.reduce((sum, entry) => sum + setAsideBy(entry), 0);
  return { saved: setAside + spent, spent, setAside };
}

/**
 * The first entry that takes more out of its account than the goal had set aside there by that day.
 * On one day, what goes in comes first.
 */
export function overdrawn<E extends EntryAmount>(entries: readonly E[]): E | null {
  const held = new Map<string, number>();
  const inOrder = entries.toSorted(
    (a, b) => a.date.localeCompare(b.date) || Math.sign(setAsideBy(b)) - Math.sign(setAsideBy(a)),
  );
  for (const entry of inOrder) {
    const left = (held.get(entry.accountId) ?? 0) + setAsideBy(entry);
    if (left < 0) return entry;
    held.set(entry.accountId, left);
  }
  return null;
}

const monthOf = (date: string) => periodOf(date, 'month');
/** How many months `to` comes after `from`. */
const monthsBetween = (from: string, to: string) => {
  const [first, last] = [from, to].map(
    (month) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)),
  ) as [number, number];
  return last - first;
};

/** An amount shared out over the months from one to another, both included. The last one gets less. */
export const monthlyShare = (amount: number, from: string, to: string): number =>
  Math.ceil(Math.max(0, amount) / (monthsBetween(from, to) + 1));

/**
 * The even amount a month. For `auto` it shares out the target without the opening amount over all
 * months from the first to that of the target date, both included. It goes by the terms of the goal as
 * they are now, so a target that doubles halfway makes it larger for the months before as well.
 */
export function steadyAmount(goal: GoalTerms, entries: readonly EntryAmount[]): number {
  const { targetDate, startDate, targetAmount, monthlyAmount } = goal;
  if (goal.contributionMode === 'manual' || !targetDate) return monthlyAmount ?? 0;
  const missing = targetAmount - sumOf(entries, 'opening');
  return monthlyShare(missing, monthOf(startDate), monthOf(targetDate));
}

/** The amount that is due in a month, when `saved` was there as it began. */
function dueIn(month: string, saved: number, goal: GoalTerms, steady: number): number {
  const left = Math.max(0, goal.targetAmount - saved);
  const target = goal.targetDate && monthOf(goal.targetDate);
  if (goal.contributionMode === 'auto' && target && month <= target) {
    return monthlyShare(left, month, target);
  }
  return Math.min(steady || left, left);
}

export interface GoalMonth {
  /** What the goal asks for in this month: never more than what is left, and nothing once it is over. */
  due: number;
  contributed: number;
  /** Taken back for something else. */
  released: number;
  /**
   * What the plan takes off. For a month that is over, what really went in: `contributed` less
   * `released`. Before that, the larger of `due` and `contributed`, less `released`. Never below zero.
   */
  counted: number;
}

/**
 * One month of a goal, past, present or to come, seen on the day `on`.
 *
 * - A month that is over is a fact. It goes by its entries alone, so no change to the goal changes it.
 * - `due` goes by what was saved as the month began, so it stays the same while the owner contributes.
 *   What was there when the goal was made counts from the start of its first month.
 * - For a month to come, the ones before it are taken to go as planned.
 * - Nothing is due before the goal starts, nor once it has ended.
 */
export function goalMonth(
  goal: GoalTerms,
  entries: readonly EntryAmount[],
  month: string,
  on: string,
): GoalMonth {
  const within = entries.filter(({ date }) => monthOf(date) === month);
  const contributed = sumOf(within, 'contribute');
  const released = sumOf(within, 'withdraw_released');
  const isOpen = month >= monthOf(on) && month >= monthOf(goal.startDate) && !goal.endedOn;
  const due = isOpen ? dueOf(goal, entries, month, on) : 0;
  return {
    due,
    contributed,
    released,
    counted: Math.max(0, Math.max(due, contributed) - released),
  };
}

/** For the month of `on` and later ones. */
function dueOf(goal: GoalTerms, entries: readonly EntryAmount[], month: string, on: string) {
  const steady = steadyAmount(goal, entries);
  const current = monthOf(on);
  const savedBefore = (key: string) =>
    goalTotals(
      entries.filter(
        ({ date, kind }) => monthOf(date) < key || (monthOf(date) === key && kind === 'opening'),
      ),
    ).saved;
  const dueNow = dueIn(current, savedBefore(current), goal, steady);
  if (month === current) return dueNow;
  let saved = goalTotals(entries).saved + stillDue(dueNow, entries, current);
  for (let key = addPeriods(current, 1); key < month; key = addPeriods(key, 1)) {
    const due = dueIn(key, saved, goal, steady);
    // Reached: nothing is due from here on.
    if (due === 0) return 0;
    saved += due;
  }
  return dueIn(month, saved, goal, steady);
}

/**
 * What is still to come of an amount in the month. As in `counted`, what was released does not have to
 * go in again this month: the months after it make up for that.
 */
function stillDue(due: number, entries: readonly EntryAmount[], month: string): number {
  const within = entries.filter(({ date }) => monthOf(date) === month);
  return Math.max(0, due - sumOf(within, 'contribute'));
}

/** No goal is worked out further ahead than this. */
export const mostMonths = 1200;

/** The month in which the target is reached by putting in the same amount every month. */
function finishAt(
  amount: number,
  left: number,
  entries: readonly EntryAmount[],
  month: string,
): string {
  const later = left - stillDue(amount, entries, month);
  return later <= 0 ? month : addPeriods(month, Math.min(mostMonths, Math.ceil(later / amount)));
}

export interface Pace {
  state: 'reached' | 'ahead' | 'on-track' | 'behind';
  /** How many months ahead or behind; zero for the others. */
  months: number;
}

/**
 * How a goal stands against its target date. It asks in which month the target would be reached by
 * putting in the even amount a month (`steadyAmount`), starting with what is still missing of it this
 * month, and compares that month with the month of the target date.
 *
 * - An earlier month is ahead, the same month on track, a later one behind, by the months between them.
 * - It looks at the past, and `goalFinish` ahead. After a missed month a goal is behind, also while the
 *   owner puts in what is `due`, which is more than the even amount and gets there in time.
 * - Once the target date itself has passed, it is behind by at least one month.
 * - With the target saved it is `reached`, whatever the date and however much more is there.
 * - Otherwise null without a target date, because then nothing can be late. Always null once the goal
 *   has ended.
 */
export function goalPace(
  goal: GoalTerms,
  entries: readonly EntryAmount[],
  on: string,
): Pace | null {
  if (goal.endedOn) return null;
  const left = goal.targetAmount - goalTotals(entries).saved;
  if (left <= 0) return { state: 'reached', months: 0 };
  if (!goal.targetDate) return null;
  // Only a goal that had it all at the start, and released some of it, has no amount.
  const finish = finishAt(steadyAmount(goal, entries) || left, left, entries, monthOf(on));
  const months = monthsBetween(finish, monthOf(goal.targetDate));
  if (on > goal.targetDate) return { state: 'behind', months: Math.max(1, -months) };
  if (months === 0) return { state: 'on-track', months: 0 };
  return { state: months > 0 ? 'ahead' : 'behind', months: Math.abs(months) };
}

/**
 * The month in which the target is reached when the owner puts in what is due from now on. Null when it
 * is reached or has ended. For `auto` that is the month of the target date until it has passed, also
 * for a goal that is behind, because what is due makes up for the past. For the owner's own amount, and
 * for `auto` after its date, it is the month that the same amount every month leads to.
 */
export function goalFinish(
  goal: GoalTerms,
  entries: readonly EntryAmount[],
  on: string,
): string | null {
  const left = goal.targetAmount - goalTotals(entries).saved;
  if (goal.endedOn || left <= 0) return null;
  const target = goal.targetDate && monthOf(goal.targetDate);
  if (goal.contributionMode === 'auto' && target && monthOf(on) <= target) return target;
  return finishAt(steadyAmount(goal, entries) || left, left, entries, monthOf(on));
}

/** Not before 1900: a mistyped year such as 0202 would make a goal that is ages behind. */
const day = z.iso
  .date('Choose a day')
  .refine((date) => date >= '1900-01-01', 'Choose a day after 1899');
const amount = z.int('Enter an amount').min(1, 'Enter an amount above zero');
const notes = z
  .string()
  .trim()
  .max(2000, 'Use at most 2000 characters')
  .nullable()
  .transform((text) => text || null);

const fields = {
  name: z.string().trim().min(1, 'Enter a name').max(80, 'Use at most 80 characters'),
  targetAmount: amount,
  startDate: day,
  targetDate: day.nullable(),
  /** Where contributions come from unless another account is chosen. */
  accountId: z.uuid('Choose an account'),
  contributionMode: z.enum(contributionModes),
  monthlyAmount: amount.nullable(),
  includeInPlan: z.boolean(),
  notes,
};

type Checked = Pick<GoalTerms, 'contributionMode' | 'targetDate' | 'monthlyAmount' | 'startDate'>;

/** What does not fit together in a goal, by the field to change. */
export function termsProblem(
  terms: Checked,
): { field: 'targetDate' | 'monthlyAmount'; message: string } | null {
  const { contributionMode, targetDate, monthlyAmount, startDate } = terms;
  if (targetDate && targetDate < startDate) {
    return { field: 'targetDate', message: 'Choose a day after the goal starts' };
  }
  if (contributionMode === 'auto' && !targetDate) {
    return { field: 'targetDate', message: 'Choose a date to work the monthly amount out from' };
  }
  if (contributionMode === 'manual' && !monthlyAmount) {
    return { field: 'monthlyAmount', message: 'Enter an amount a month' };
  }
  return null;
}

const checkFit = (terms: Checked, context: z.RefinementCtx) => {
  const problem = termsProblem(terms);
  if (problem) context.addIssue({ code: 'custom', path: [problem.field], ...problem });
};

/** `POST /api/goals`. */
export const goalCreate = z
  .strictObject({
    ...fields,
    /** What is there for the goal already, by account. */
    opening: z
      .array(z.strictObject({ accountId: z.uuid('Choose an account'), amount }))
      .max(20)
      .refine(
        (rows) => new Set(rows.map(({ accountId }) => accountId)).size === rows.length,
        'An account is listed twice',
      )
      .default([]),
  })
  .superRefine(checkFit);
export type GoalCreate = z.infer<typeof goalCreate>;

/** `PATCH /api/goals/:goalId`: only what changes. */
export const goalUpdate = z
  .strictObject({
    ...fields,
    /** Null for no usual account. The goal keeps its currency. */
    accountId: fields.accountId.nullable(),
    status: z.enum(goalStatuses),
  })
  .partial();
export type GoalUpdate = z.infer<typeof goalUpdate>;

/** The form of a goal that is there already: all its fields, of which only what changed is sent. */
export const goalEdit = goalUpdate.omit({ status: true }).required().superRefine(checkFit);

const entryFields = {
  accountId: z.uuid('Choose an account'),
  date: day,
  amount,
  /** The transaction it goes with, such as a transfer to savings. Only a note: neither changes the other. */
  transactionId: idSchema.nullable(),
  notes,
};

/** `POST /api/goals/:goalId/entries`. */
export const entryCreate = z
  .strictObject({ ...entryFields, kind: z.enum(newEntryKinds) })
  .partial({ transactionId: true, notes: true });
export type EntryCreate = z.infer<typeof entryCreate>;

/**
 * `PATCH /api/goals/:goalId/entries/:entryId`: only what changes. Only the two kinds of withdrawal can
 * change into each other.
 */
export const entryUpdate = z
  .strictObject({ ...entryFields, kind: z.enum(['opening', ...newEntryKinds]) })
  .partial();
export type EntryUpdate = z.infer<typeof entryUpdate>;

export interface GoalAccount {
  accountId: string;
  /** What this goal has there. */
  setAside: number;
  balance: number;
  /** The balance without what all goals have set aside. Below zero when the money has gone since. */
  available: number;
}

export interface Goal extends Omit<GoalTerms, 'endedOn'>, GoalTotals {
  id: string;
  name: string;
  currency: Currency;
  /** Null when the owner chose none, and once that account is deleted. */
  accountId: string | null;
  includeInPlan: boolean;
  status: GoalStatus;
  endedOn: string | null;
  notes: string | null;
  /** Still to save; zero once the target is reached. */
  left: number;
  thisMonth: GoalMonth;
  pace: Pace | null;
  /** The month in which the target is reached by putting in what is due from now on. */
  finish: string | null;
  /** The accounts it uses: the usual one first, then others with entries. */
  accounts: GoalAccount[];
}

export interface GoalEntry extends EntryAmount {
  id: string;
  notes: string | null;
  transactionId: string | null;
  transaction: LinkedTransaction | null;
}

export interface LinkedTransaction {
  id: string;
  date: string;
  amount: number;
  /**
   * That of its account. A link starts out in the goal's currency, and is in another one once the
   * transaction moves or its account changes. Its amount then says nothing about the goal.
   */
  currency: Currency;
  payee: string | null;
  /** The link stays, and is good again once the transaction is restored. */
  deleted: boolean;
}

export interface GoalList {
  goals: Goal[];
}

export interface GoalDetail {
  goal: Goal;
  /** Latest first. */
  entries: GoalEntry[];
}
