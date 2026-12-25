import { type PeriodUnit, periodOf } from './dates.ts';
import type { Currency } from './money.ts';

export type LineKind = 'income' | 'expense' | 'transfer';

/** The unit every total is made of: an unsplit transaction, or one part of a split. */
export interface LedgerLine {
  id: string;
  /** The row the register shows: the line itself, or the split it belongs to. */
  transactionId: string;
  /** Set when the line is part of a split. */
  parentId: string | null;
  accountId: string;
  currency: Currency;
  date: string;
  amount: number;
  payeeId: string | null;
  payeeName: string | null;
  categoryId: string | null;
  rootCategoryId: string | null;
  /** Category ids from the root down to the line's own. Empty when uncategorised. */
  categoryPath: string[];
  /** The root category's kind; the amount's sign decides when there is no category. */
  kind: LineKind;
  /**
   * The total the line adds to. Transfers add to none, except those the owner let into the plan
   * or the reports: read with that scope, they count by their direction.
   */
  countsAs: 'income' | 'expense' | null;
  /** Its own tags and those of the split it belongs to. */
  tagIds: string[];
  notes: string | null;
  originalDescription: string | null;
  status: 'pending' | 'cleared';
  reviewed: boolean;
  flag: string | null;
  recurringOccurrenceId: string | null;
  planSection: 'income' | 'bill' | null;
  /** False when the line, the split it belongs to or its account is excluded. */
  inPlan: boolean;
  inReports: boolean;
}

/** Filters combine with AND; the values inside one combine with OR. An empty list is no filter. */
export interface LedgerFilter {
  /** `reports` and `plan` leave out what the owner excluded from them. */
  scope: 'reports' | 'plan' | 'all';
  accountIds?: string[];
  /** Each category includes everything under it. */
  categoryIds?: string[];
  /** Adds lines without a category to the ones `categoryIds` finds. */
  uncategorised?: boolean;
  tagIds?: string[];
  /** Adds lines without a tag to the ones `tagIds` finds. */
  untagged?: boolean;
  payeeIds?: string[];
  /** Turns these filters around, to keep everything they do not match. */
  exclude?: ('accounts' | 'categories' | 'tags' | 'payees')[];
  from?: string | null;
  to?: string | null;
  /** Sizes in minor units, whichever way the money went. */
  minAmount?: number;
  maxAmount?: number;
  status?: LedgerLine['status'];
  kinds?: LineKind[];
  reviewed?: boolean;
  flagged?: boolean;
}

export interface Totals {
  currency: Currency;
  income: number;
  /** Positive when money was spent. Refunds have already been taken off. */
  spending: number;
  /** The refunds inside `spending`; add them back to show spending and refunds apart. */
  refunds: number;
  net: number;
  count: number;
}

export interface GroupTotals extends Totals {
  /** Null for lines that have no category, tag or payee. */
  key: string | null;
}

export interface Summary {
  /** One row per group and currency, in the order the groups first appear. */
  groups: GroupTotals[];
  /** One row per currency. Counts each line once, even when it is in several groups. */
  totals: Totals[];
}

function add(totals: Totals, { countsAs, amount }: LedgerLine) {
  totals.count += 1;
  if (countsAs === null) return;
  totals.net += amount;
  if (countsAs === 'income') totals.income += amount;
  else {
    totals.spending -= amount;
    if (amount > 0) totals.refunds += amount;
  }
}

function summarise(
  lines: Iterable<LedgerLine>,
  keysOf: (line: LedgerLine) => (string | null)[],
): GroupTotals[] {
  const groups = new Map<string, GroupTotals>();
  for (const line of lines) {
    for (const key of keysOf(line)) {
      const id = `${line.currency} ${key}`;
      let group = groups.get(id);
      if (!group) {
        const { currency } = line;
        group = { key, currency, income: 0, spending: 0, refunds: 0, net: 0, count: 0 };
        groups.set(id, group);
      }
      add(group, line);
    }
  }
  return [...groups.values()];
}

/** Totals per currency, never added across currencies. */
export const totalsOf = (lines: Iterable<LedgerLine>): Totals[] =>
  summarise(lines, () => [null]).map(({ key: _, ...totals }) => totals);

const sumBy = (lines: LedgerLine[], keysOf: (line: LedgerLine) => (string | null)[]): Summary => ({
  groups: summarise(lines, (line) => {
    const keys = keysOf(line);
    return keys.length > 0 ? keys : [null];
  }),
  totals: totalsOf(lines),
});

/** A row for every category at every level; a parent's row includes everything under it. */
export const sumByCategory = (lines: LedgerLine[]) => sumBy(lines, (line) => line.categoryPath);
/** A line with several tags is in several rows, so the rows can add up to more than the total. */
export const sumByTag = (lines: LedgerLine[]) => sumBy(lines, (line) => line.tagIds);
export const sumByPayee = (lines: LedgerLine[]) => sumBy(lines, (line) => [line.payeeId]);
export const sumByAccount = (lines: LedgerLine[]) => sumBy(lines, (line) => [line.accountId]);
export const sumByPeriod = (lines: LedgerLine[], unit: PeriodUnit) =>
  sumBy(lines, (line) => [periodOf(line.date, unit)]);
