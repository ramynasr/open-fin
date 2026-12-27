import { type PeriodUnit, periodOf } from './dates.ts';
import type { CategoryKind, directions, transactionFlags, transactionStatuses } from './lists.ts';
import { byCurrency, type Currency } from './money.ts';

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
  kind: CategoryKind;
  /**
   * The total the line adds to: `countsIn` the plan when read with that scope, otherwise the
   * reports. Null when it is excluded from there and must not be added up.
   */
  countsAs: 'income' | 'expense' | null;
  /** Its own tags and those of the split it belongs to. */
  tagIds: string[];
  notes: string | null;
  originalDescription: string | null;
  status: (typeof transactionStatuses)[number];
  reviewed: boolean;
  flag: (typeof transactionFlags)[number] | null;
  recurringOccurrenceId: string | null;
  planSection: 'income' | 'bill' | null;
  /** False when the line, the split it belongs to or its account is excluded. */
  inPlan: boolean;
  inReports: boolean;
}

/**
 * How a line counts in the plan or the reports: null when it is excluded there. A transfer the
 * owner included counts by its direction, where nothing at all is not money in: a transfer of zero is
 * spending, as the filter for `direction` has it.
 */
export function countsIn(
  line: Pick<LedgerLine, 'kind' | 'amount' | 'inPlan' | 'inReports'>,
  target: 'plan' | 'reports',
): 'income' | 'expense' | null {
  if (!(target === 'plan' ? line.inPlan : line.inReports)) return null;
  if (line.kind !== 'transfer') return line.kind;
  return line.amount <= 0 ? 'expense' : 'income';
}

/** The records a filter names. An empty list is no filter. */
export interface RecordFilter {
  accountIds?: string[];
  /** Each category includes everything under it. */
  categoryIds?: string[];
  /** Adds the lines directly in these categories, without what is under them. */
  ownCategoryIds?: string[];
  /** Adds lines without a category to the ones `categoryIds` finds. */
  uncategorised?: boolean;
  tagIds?: string[];
  /** Adds lines without a tag to the ones `tagIds` finds. */
  untagged?: boolean;
  payeeIds?: string[];
  /** Adds lines without a payee to the ones `payeeIds` finds. */
  noPayee?: boolean;
}

/** Filters combine with AND; the values inside one combine with OR. An empty list is no filter. */
export interface LedgerFilter extends RecordFilter {
  /** `reports` and `plan` leave out what the owner excluded from them. */
  scope: 'reports' | 'plan' | 'all';
  /** Exactly these transactions, with all their parts. Unlike elsewhere, an empty list is none. */
  transactionIds?: string[];
  /** Found in the payee, the notes or the bank's text, whatever the case. */
  text?: string;
  /** Turns these filters around, to keep everything they do not match. */
  exclude?: ('accounts' | 'categories' | 'tags' | 'payees')[];
  /** Leaves lines with any of these out of what the others find. */
  except?: RecordFilter;
  from?: string | null;
  to?: string | null;
  /** Sizes in minor units, whichever way the money went. */
  minAmount?: number;
  maxAmount?: number;
  /** Above zero, or not. A refund is `in` that counts as `expense`. */
  direction?: (typeof directions)[number];
  status?: LedgerLine['status'];
  /** Kinds of category. Included transfers are `transfer` here, whatever they count as. */
  kinds?: CategoryKind[];
  /**
   * What `line.countsAs` says, so nothing that is excluded. Use this one for what a spending or
   * income total is made of.
   */
  countsAs?: 'income' | 'expense';
  /** The same as if nothing was excluded: of what is, also what it would count as. */
  wouldCountAs?: 'income' | 'expense';
  /** What `line.inReports` says. */
  inReports?: boolean;
  reviewed?: boolean;
  flagged?: boolean;
  /** Files belong to the whole transaction, so each part of a split has those of the whole. */
  hasFiles?: boolean;
  /** What is not reviewed, or has no category. */
  toReview?: boolean;
  currency?: Currency;
  /** Only among the lines that this filter finds as well. */
  within?: LedgerFilter;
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
  /** One row per currency, the default one first. Counts each line once, even when it is in several groups. */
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

/** Totals per currency, never added across currencies. `first`, the owner's default, leads. */
export const totalsOf = (lines: Iterable<LedgerLine>, first?: Currency): Totals[] =>
  summarise(lines, () => [null])
    .map(({ key: _, ...totals }) => totals)
    .sort((a, b) => byCurrency(first)(a.currency, b.currency));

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
