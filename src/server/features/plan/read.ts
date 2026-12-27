import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  planMonths,
  plannedItemMonths,
  plannedItems,
  planSettings,
  recurringOccurrences,
} from '../../../db/schema/index.ts';
import { addPeriods, formatMonth, periodOf, periodRange, today } from '../../../shared/dates.ts';
import type { Currency } from '../../../shared/money.ts';
import {
  buildPlan,
  defaultSettings,
  type ItemMonth,
  type PlanItem,
  type PlanOccurrence,
  type PlanSettings,
  type PlanSource,
  type PlanWhen,
  planLines,
  planRange,
  planReach,
  planState,
  wholeOf,
} from '../../../shared/plan.ts';
import type { PlanAnswer, PlanLinesPage, PlanLinesQuery } from '../../../shared/plan-api.ts';
import { readCategoryTree } from '../../lib/category-tree.ts';
import { fail } from '../../lib/errors.ts';
import { goalsInPlan, purchasesFromGoals, transfersToGoals } from '../../lib/goals.ts';
import { inIds } from '../../lib/in-ids.ts';
import { type LedgerLine, ledgerLines, recordsBegin } from '../../lib/ledger.ts';
import { readPreferences } from '../../lib/preferences.ts';
import { versionOf } from '../../lib/version.ts';
import { listOccurrences, readOccurrences } from '../recurring/read.ts';

/** The first and last month that has a plan. */
export function reachOf(on: string) {
  const current = periodOf(on, 'month');
  return { first: addPeriods(current, -planReach), last: addPeriods(current, planReach) };
}

export function checkReach(month: string, on: string) {
  const { first, last } = reachOf(on);
  if (month >= first && month <= last) return;
  fail(422, `The plan goes from ${formatMonth(first)} to ${formatMonth(last)}`, {
    code: 'out_of_reach',
  });
}

/** Every planned item, in order, with the months in which it is different. */
export function readItems(db: Db): PlanItem[] {
  const months = Map.groupBy(
    db.select().from(plannedItemMonths).all(),
    ({ plannedItemId }) => plannedItemId,
  );
  return db
    .select()
    .from(plannedItems)
    .orderBy(asc(plannedItems.position), asc(plannedItems.id))
    .all()
    .map(({ createdAt: _, updatedAt: __, ...item }) => ({
      ...item,
      months: (months.get(item.id) ?? []).map(
        ({ month, target, rolloverIn, released, skipped }): ItemMonth => ({
          ...{ month, target, rolloverIn, released, skipped },
        }),
      ),
    }));
}

/** What a form of an item shows in a month: the item itself, and what is different in that month. */
export const itemVersion = ({ months, ...item }: PlanItem, month: string): string => {
  const { name, categoryId, target, startMonth, endMonth, rollover, openingRollover } = item;
  const own = months.find((each) => each.month === month);
  return versionOf([
    ...[name, categoryId, target, startMonth, endMonth, rollover, openingRollover],
    ...[own?.target ?? null, own?.rolloverIn ?? null],
    ...[own?.released ?? false, own?.skipped ?? false],
  ]);
};

export function readSettings(db: Db, currency: Currency): PlanSettings {
  const row = db.select().from(planSettings).where(eq(planSettings.currency, currency)).get();
  if (!row) return defaultSettings(currency);
  const { createdAt: _, updatedAt: __, ...settings } = row;
  return settings;
}

export const settingsVersion = (settings: PlanSettings): string =>
  versionOf([
    ...[settings.otherSpendingMode, settings.otherSpendingAmount],
    ...[settings.averageMonths, settings.bufferPercent],
  ]);

export const monthVersion = (customIncome: number | null): string => versionOf([customIncome]);

/** The dates that these lines pay, and those that are open up to a day, however long ago. */
function occurrencesFor(
  db: Db,
  lines: readonly LedgerLine[],
  to: string,
  on: string,
): { horizon: string; occurrences: PlanOccurrence[] } {
  const isOut = eq(accounts.excludeFromPlan, true);
  const outside = new Set(
    db
      .select({ id: accounts.id })
      .from(accounts)
      .where(isOut)
      .all()
      .map(({ id }) => id),
  );
  const { horizon, occurrences: due } = listOccurrences(db, { status: 'open', to }, on);
  // By the lines and not by the day it was due: a payment can be from any other month.
  const named = new Set(lines.flatMap((line) => line.recurringOccurrenceId ?? []));
  const isPaid = and(
    eq(recurringOccurrences.status, 'paid'),
    inIds(recurringOccurrences.id, named),
  );
  const paid = readOccurrences(db, isPaid, on);
  const occurrences = [...due, ...paid].map((each): PlanOccurrence => {
    const { id, seriesId, name, kind, currency, status, dueDate, amount, isEstimate } = each;
    const isLeftOut =
      // The account of a payment is judged with its line: it can be another one than that of the series.
      each.excludeFromPlan || (status === 'open' && outside.has(each.accountId));
    return { id, seriesId, name, kind, currency, status, dueDate, amount, isEstimate, isLeftOut };
  });
  return { horizon, occurrences };
}

/** Everything the plan of a month is made of, with one read of the ledger. */
function readSource(db: Db, when: PlanWhen): { source: PlanSource; horizon: string } {
  const { month, on } = when;
  const items = readItems(db);
  const settings = db.select().from(planSettings).all();
  const range = planRange({ items, settings }, when);
  const lines = ledgerLines(db, { scope: 'all', ...range });
  const { horizon, occurrences } = occurrencesFor(db, lines, range.to, on);
  const purchases = purchasesFromGoals(db, range);
  const custom = db.select().from(planMonths).where(eq(planMonths.month, month)).all();
  const source: PlanSource = {
    lines,
    occurrences,
    items,
    goals: goalsInPlan(db, month, on, purchases).map(({ purchases: _, ...goal }) => goal),
    purchases,
    movedToGoals: transfersToGoals(db, range),
    settings,
    customIncome: new Map(
      custom.flatMap(({ currency, customIncome }): [Currency, number][] =>
        customIncome === null ? [] : [[currency, customIncome]],
      ),
    ),
    accounts: db
      .select({ id: accounts.id, currency: accounts.currency })
      .from(accounts)
      .orderBy(asc(accounts.sortOrder), asc(accounts.id))
      .all(),
    categoryPaths: new Map([...readCategoryTree(db)].map(([id, { path }]) => [id, path])),
    since: recordsBegin(db, 'plan'),
  };
  return { source, horizon };
}

export function readPlan(db: Db, asked?: string, on = today()): PlanAnswer {
  const month = asked ?? periodOf(on, 'month');
  checkReach(month, on);
  const { source, horizon } = readSource(db, { month, on });
  const range = periodRange(month);
  const { since, items, customIncome } = source;
  const byId = new Map(items.map((item) => [item.id, item]));
  const versioned = <T extends { id: string }>(row: T) => {
    const item = byId.get(row.id);
    return { ...row, version: item ? itemVersion(item, month) : '' };
  };
  const covers =
    since === null || since > range.to ? 'none' : since <= range.from ? 'all' : 'partly';
  const plans = buildPlan(source, { month, on }, readPreferences(db).currency);
  return {
    ...{ month, today: on, state: planState(month, on), range, ...reachOf(on) },
    records: { since, covers },
    missingAfter: horizon < range.to ? horizon : null,
    currencies: plans.map((plan) => {
      const settings = readSettings(db, plan.currency);
      return {
        ...plan,
        planned: {
          ...plan.planned,
          rows: plan.planned.rows.map(versioned),
          skipped: plan.planned.skipped.map(versioned),
        },
        version: monthVersion(customIncome.get(plan.currency) ?? null),
        settings: { ...settings, version: settingsVersion(settings) },
      };
    }),
  };
}

export function readPlanLines(db: Db, query: PlanLinesQuery): PlanLinesPage {
  const { month, currency, section, key, cursor, limit } = query;
  const when = { month, on: today() };
  checkReach(month, when.on);
  const { source } = readSource(db, when);
  // Of an average, a mark would change another month than the one that is shown.
  const isSpending = section === 'planned' || section === 'other';
  const found = planLines(source, when, { currency, section, key })
    .map(({ line, counted, fromGoals, toGoals }) => ({ ...line, counted, fromGoals, toGoals }))
    .sort((a, b) => (cursorOf(a) < cursorOf(b) ? 1 : -1));
  // By value and not by position, so that a line that is gone since does not lose the place.
  const rest = cursor ? found.filter((line) => cursorOf(line) < cursor) : found;
  const items = rest.slice(0, limit).map((line) => ({
    ...line,
    canBeBill: isSpending && line.amount < 0 && wholeOf(source, line.transactionId) < 0,
  }));
  const last = items.at(-1);
  const amount = found.reduce((sum, { counted }) => sum + counted, 0);
  return {
    items,
    nextCursor: last && rest.length > limit ? cursorOf(last) : null,
    total: { currency, amount, count: found.length },
  };
}
const cursorOf = ({ date, id }: { date: string; id: string }) => `${date}_${id}`;
