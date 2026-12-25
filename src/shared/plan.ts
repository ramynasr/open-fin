import { addPeriods, type DateRange, daysLeft, periodOf, periodRange } from './dates.ts';
import { type Filter, none, tooMuchFor } from './filters.ts';
import { countsIn, type LedgerLine } from './ledger.ts';
import { type Currency, currencies, defaultCurrency, leadingFirst } from './money.ts';
import type { OccurrenceStatus, SeriesKind } from './recurring.ts';
import { fullPeriods } from './report-table.ts';
import { divide } from './rounding.ts';

/**
 * The plan of a month: what comes in, less the bills, the goals, what is planned and everything else.
 *
 *     available = income - bills - goals - planned - other
 *
 * It is pure: the caller gives the records and the day it is. Each line of the ledger goes to one place
 * (`placeOf`), so nothing counts twice. Every currency has a plan of its own. Amounts of a plan are above
 * zero when they are what their section is about: income that came in, money that went out.
 */

/** How many months before and after this one have a plan. */
export const planReach = 12;

export type PlanState = 'past' | 'current' | 'future';
export function planState(month: string, on: string): PlanState {
  const current = periodOf(on, 'month');
  return month === current ? 'current' : month < current ? 'past' : 'future';
}

/** One due date of a series: those that are open, and those that the lines pay. */
export interface PlanOccurrence {
  id: string;
  seriesId: string;
  name: string;
  kind: SeriesKind;
  currency: Currency;
  status: OccurrenceStatus;
  dueDate: string;
  /** In the bank's sign. */
  amount: number;
  isEstimate: boolean;
  /** The owner left it, its series or its account out of the plan. */
  isLeftOut: boolean;
}

/** What is different in one month of an item. Null is what the item says. */
export interface ItemMonth {
  month: string;
  target: number | null;
  rolloverIn: number | null;
  released: boolean;
  skipped: boolean;
}

/** Spending planned on a category and all that is under it. */
export interface PlanItem {
  id: string;
  name: string | null;
  categoryId: string;
  currency: Currency;
  target: number;
  startMonth: string;
  /** The last month. Null goes on. */
  endMonth: string | null;
  rollover: boolean;
  /** What it starts with, unless it carries on from another item. */
  openingRollover: number;
  /** Where it stands in the list. The rows that changes from a month on make of one item share it. */
  position?: number;
  months: readonly ItemMonth[];
}

/** Whether changes from a month on made these two rows of one item. */
export const isSameLine = (one: PlanItem, other: PlanItem): boolean =>
  one.position !== undefined && one.position === other.position;

/** Planned for one month alone: not a month of something that goes on before or after it. */
export const isOnce = (item: PlanItem, items: readonly PlanItem[]): boolean =>
  item.startMonth === item.endMonth &&
  !item.rollover &&
  !items.some((other) => other.id !== item.id && isSameLine(item, other));

export type CategoryPaths = ReadonlyMap<string, readonly string[]>;
const isWithin = (paths: CategoryPaths, id: string, top: string) =>
  id === top || (paths.get(id)?.includes(top) ?? false);

/** What a goal takes in the month; see `goalMonth`. */
export interface PlanGoal {
  id: string;
  name: string;
  currency: Currency;
  due: number;
  contributed: number;
  released: number;
  counted: number;
}

export const estimateModes = ['none', 'custom', 'average'] as const;
export type EstimateMode = (typeof estimateModes)[number];

/** How months to come estimate other spending. */
export interface PlanSettings {
  currency: Currency;
  otherSpendingMode: EstimateMode;
  otherSpendingAmount: number | null;
  averageMonths: number;
  /** Added on top of the average, in whole percents. */
  bufferPercent: number | null;
}
export const defaultSettings = (currency: Currency): PlanSettings => ({
  currency,
  otherSpendingMode: 'none',
  otherSpendingAmount: null,
  averageMonths: 12,
  bufferPercent: null,
});

/** Everything a plan is worked out from. `planRange` says which lines it needs. */
export interface PlanSource {
  /** With the scope `all`, so that a link to the register can tell what else it would find. */
  lines: readonly LedgerLine[];
  occurrences: readonly PlanOccurrence[];
  /** In their order. */
  items: readonly PlanItem[];
  goals: readonly PlanGoal[];
  /** What was paid from goals, over all the dates of the lines. */
  purchases: readonly { transactionId: string; amount: number }[];
  /** What was put into goals with a transfer, by the line that went out. See `transfersToGoals`. */
  movedToGoals: ReadonlyMap<string, number>;
  settings: readonly PlanSettings[];
  customIncome: ReadonlyMap<Currency, number>;
  accounts: readonly { id: string; currency: Currency }[];
  /** The ids from the top of the tree down to each category. */
  categoryPaths: CategoryPaths;
  /** The day the records begin. */
  since: string | null;
}
export interface PlanWhen {
  month: string;
  /** Today. */
  on: string;
}

const isActive = ({ startMonth, endMonth }: PlanItem, month: string) =>
  startMonth <= month && (endMonth === null || month <= endMonth);
const monthOf = (item: PlanItem, month: string): ItemMonth =>
  item.months.find((own) => own.month === month) ?? {
    ...{ month, target: null, rolloverIn: null, released: false, skipped: false },
  };
const isSkipped = (item: PlanItem, month: string) => monthOf(item, month).skipped;
const targetIn = (item: PlanItem, month: string) => monthOf(item, month).target ?? item.target;
const isCovering = (item: PlanItem, month: string) =>
  isActive(item, month) && !isSkipped(item, month);

/**
 * The item that another one carries on from: with rollover, for the same category, and over in the month
 * before. A change from a month on makes such a pair, and after a merge each still goes on with its own.
 * What is left over from another goes to the first that has none of its own.
 */
export function carriesOnFrom(item: PlanItem, items: readonly PlanItem[]): PlanItem | undefined {
  if (!item.rollover) return undefined;
  const alike = items.filter(
    (each) =>
      each.rollover && each.categoryId === item.categoryId && each.currency === item.currency,
  );
  const before = addPeriods(item.startMonth, -1);
  const starting = alike.filter(({ startMonth }) => startMonth === item.startMonth);
  const ended = alike.filter(({ endMonth }) => endMonth === before);
  const ownOf = (each: PlanItem) => ended.find((other) => isSameLine(each, other));
  const own = ownOf(item);
  if (own || starting.find((each) => !ownOf(each))?.id !== item.id) return own;
  return ended.find((each) => !starting.some((other) => isSameLine(each, other)));
}

/** An item with those it carries on from, oldest first. */
function chainOf(item: PlanItem, items: readonly PlanItem[]): PlanItem[] {
  const chain = [item];
  for (let before = carriesOnFrom(item, items); before; before = carriesOnFrom(before, items)) {
    chain.unshift(before);
  }
  return chain;
}

/** The completed months that an average may be taken of, whatever the records cover. */
const monthsBefore = (on: string, count: number) => {
  const current = periodOf(on, 'month');
  return Array.from({ length: count }, (_, index) => addPeriods(current, index - count));
};

/** The dates of the lines a plan needs: its month, what carries over, and the months of an average. */
export function planRange(
  { items, settings }: Pick<PlanSource, 'items' | 'settings'>,
  { month, on }: PlanWhen,
): DateRange {
  const carried = items
    .filter((item) => item.rollover && isActive(item, month))
    .map((item) => chainOf(item, items)[0]?.startMonth ?? month);
  const averaged =
    planState(month, on) === 'future'
      ? settings
          .filter(({ otherSpendingMode }) => otherSpendingMode === 'average')
          .map(({ averageMonths }) => addPeriods(periodOf(on, 'month'), -averageMonths))
      : [];
  const first = [month, ...carried, ...averaged].sort()[0] ?? month;
  return { from: periodRange(first).from, to: periodRange(month).to };
}

export const planSections = ['income', 'bills', 'planned', 'other'] as const;
/**
 * Why something is listed and not counted: the owner left it out, it is a transfer that is still to come,
 * or it is income that belongs to no series and that the owner has not counted in.
 */
export type LeftOut = 'excluded' | 'transfer' | 'one-off';

/** Where a line counts in the plan of its month. */
interface Place {
  section: 'income' | 'bills' | 'spending';
  /** The occurrence it pays, or its transaction. */
  key: string;
  leftOut: LeftOut | null;
}

/**
 * The one place of a line, or null when it is out of the plan.
 *
 * - What pays a series counts with that series, whatever its category.
 * - What the owner marked counts as marked.
 * - A transfer is here only when the owner counts it in: as a bill when money goes out, else as income.
 * - Other income is listed and does not count.
 * - The rest is spending, planned or not. Money back for it is spending below zero.
 */
function placeOf(line: LedgerLine, paid: PlanOccurrence | undefined): Place | null {
  const side = countsIn(line, 'plan');
  if (side === null) return null;
  const single = { key: line.transactionId, leftOut: null };
  if (paid) {
    const section = paid.kind === 'income' ? 'income' : 'bills';
    return { section, key: paid.id, leftOut: paid.isLeftOut ? 'excluded' : null };
  }
  if (line.planSection) {
    return { ...single, section: line.planSection === 'income' ? 'income' : 'bills' };
  }
  if (line.kind === 'transfer') {
    return { ...single, section: side === 'income' ? 'income' : 'bills' };
  }
  if (side === 'income') return { ...single, section: 'income', leftOut: 'one-off' };
  return { ...single, section: 'spending' };
}

/** A line in its place, with what it counts for there. */
export interface PlacedLine extends Place {
  line: LedgerLine;
  /** The part of it that was paid from goals, which the plan took off as it was set aside. */
  fromGoals: number;
  /** The part of a transfer that went into goals, which count it. */
  toGoals: number;
  /** For income what came in, and for the others what went out, less `fromGoals` and `toGoals`. */
  counted: number;
}

/**
 * Puts every line in its place. What was paid from a goal comes off the spending of its transaction. Of
 * a split, that is the parts with money going out, in the order they are stored, each to nothing before
 * the next. Money that came back and income are left as they are. What a transfer put into a goal counts
 * with the goal, and comes off the transfer.
 */
function placeLines(source: PlanSource): PlacedLine[] {
  const { lines, occurrences, purchases, movedToGoals } = source;
  const byId = new Map(occurrences.map((occurrence) => [occurrence.id, occurrence]));
  const left = new Map<string, number>();
  for (const { transactionId, amount } of purchases) {
    left.set(transactionId, (left.get(transactionId) ?? 0) + amount);
  }
  const stored = left.size === 0 ? lines : lines.toSorted((a, b) => (a.id < b.id ? -1 : 1));
  const fromGoals = new Map<string, number>();
  for (const line of stored) {
    const due = left.get(line.transactionId) ?? 0;
    if (due === 0 || line.amount >= 0 || countsIn(line, 'plan') !== 'expense') continue;
    const taken = Math.min(due, -line.amount);
    fromGoals.set(line.id, taken);
    left.set(line.transactionId, due - taken);
  }
  return lines.flatMap((line) => {
    const place = placeOf(line, byId.get(line.recurringOccurrenceId ?? ''));
    if (!place) return [];
    const paid = fromGoals.get(line.id) ?? 0;
    const moved = movedToGoals.has(line.id)
      ? Math.min(movedToGoals.get(line.id) ?? 0, 0 - line.amount - paid)
      : 0;
    const taken = paid + moved;
    // From zero, because the opposite of zero would be minus zero.
    const counted = place.section === 'income' ? line.amount + taken : 0 - line.amount - taken;
    return [{ ...place, line, fromGoals: paid, toGoals: moved, counted }];
  });
}

/**
 * The item that a line of spending belongs to: the one with the nearest category, and of two for one
 * category the first. New items never overlap, but categories can be merged and moved afterwards.
 */
const itemFor = (line: LedgerLine, items: readonly PlanItem[]): PlanItem | undefined =>
  items
    .filter(
      (item) => item.currency === line.currency && line.categoryPath.includes(item.categoryId),
    )
    .reduce<PlanItem | undefined>((nearest, item) => {
      const depth = (each: PlanItem) => line.categoryPath.indexOf(each.categoryId);
      return nearest && depth(nearest) >= depth(item) ? nearest : item;
    }, undefined);

const sumOf = (placed: readonly PlacedLine[]) =>
  placed.reduce((sum, { counted }) => sum + counted, 0);

/** Answers from lines that are grouped by month once, however many months and items ask. */
function reader(source: PlanSource) {
  const placed = placeLines(source);
  const byMonth = Map.groupBy(placed, ({ line }) => periodOf(line.date, 'month'));
  const inMonth = (month: string) => byMonth.get(month) ?? [];
  const spending = (month: string) =>
    inMonth(month).filter(({ section }) => section === 'spending');
  /** By the id of the item, and by null what none of them covers. */
  const assigned = new Map<string, Map<string | null, PlacedLine[]>>();
  const byItem = (month: string) => {
    const known = assigned.get(month);
    if (known) return known;
    const covering = source.items.filter((item) => isCovering(item, month));
    const found = Map.groupBy(spending(month), ({ line }) => itemFor(line, covering)?.id ?? null);
    assigned.set(month, found);
    return found;
  };
  return {
    inMonth,
    spending,
    ofItem: (id: string | null, month: string) => byItem(month).get(id) ?? [],
  };
}
type Reader = ReturnType<typeof reader>;

/**
 * What an item brings along into a month from the one before: target + what it had brought along - spent,
 * above or below zero. A month that was skipped passes it on. For the month in progress it is what is
 * left by now, and later months are taken to go as planned, so they only pass on what goes over.
 */
function rolloverInto(
  item: PlanItem,
  { month, on }: PlanWhen,
  { items }: PlanSource,
  read: Reader,
): number {
  if (!item.rollover) return 0;
  let carry: number | null = null;
  for (const each of chainOf(item, items)) {
    for (let key = each.startMonth; isActive(each, key); key = addPeriods(key, 1)) {
      const own = monthOf(each, key);
      const into: number = own.rolloverIn ?? carry ?? each.openingRollover;
      if (key === month) return into;
      const target = targetIn(each, key);
      const spent = sumOf(read.ofItem(each.id, key));
      const used = planState(key, on) === 'future' ? Math.max(target, spent) : spent;
      carry = own.skipped ? into : into + target - used;
    }
  }
  return 0;
}

/** A link to the register. See `RegisterFilter` in reports.ts for the promise of `isExact`. */
export interface PlanRegister {
  filter: Filter;
  isExact: boolean;
}

export interface MoneyRow {
  /** The id of the occurrence, or of the transaction when it belongs to no series. */
  key: string;
  kind: SeriesKind | 'one-time';
  /** Null for a transaction without a payee, a bank text or notes. */
  name: string | null;
  /** The day of the transaction, or else the day it is due. */
  date: string;
  /** What it counts for, above zero. */
  amount: number;
  state: 'done' | 'expected' | 'overdue';
  /** Still to come, and it can well be another amount. */
  isEstimate: boolean;
  seriesId: string | null;
  occurrenceId: string | null;
  transactionId: string | null;
  /** The part that was paid from goals and is not in `amount`. */
  fromGoals: number;
  /** The part that went into goals and counts there, and is not in `amount`. */
  toGoals: number;
  leftOut: LeftOut | null;
  /** Left out as a one-off, and the owner can count it in: a mark is for a whole split, which came in. */
  canCount: boolean;
}

export interface MoneySection {
  total: number;
  /** Received or paid. */
  done: number;
  /** Still to come, `overdue` included. */
  expected: number;
  /** Open, and due before today. */
  overdue: number;
  rows: MoneyRow[];
  /** Listed and not counted. */
  leftOut: MoneyRow[];
}

export interface IncomeSection extends MoneySection {
  /** What the rows add up to. `total` is that, or `custom`. */
  calculated: number;
  /** The amount the owner gave for this month. */
  custom: number | null;
}

export interface PlannedRow {
  id: string;
  name: string | null;
  categoryId: string;
  startMonth: string;
  endMonth: string | null;
  /** Planned for this month alone. */
  once: boolean;
  /** For this month. */
  target: number;
  /** That of the other months, when this one has another. */
  usualTarget: number | null;
  rollover: boolean;
  /** Brought along. Below zero it shows as already spent. */
  rolloverIn: number;
  /** The owner gave `rolloverIn` for this month. */
  hasOwnRollover: boolean;
  spent: number;
  fromGoals: number;
  /** `target` + `rolloverIn` - `spent`. */
  left: number;
  /** How far it is over that, or zero. */
  over: number;
  released: boolean;
  /** What the plan takes off. */
  counted: number;
  /** How many lines are behind `spent`. */
  count: number;
  /** Another item that covers the same category, or one above or under it. */
  overlaps: string | null;
  register: PlanRegister | null;
}

export interface PlannedSection {
  total: number;
  /** The plain sum of the targets. `total` is this + `overCounted` - `givenBack`. */
  targets: number;
  /** What items without rollover are over. Those with it make up for it in the next month. */
  overCounted: number;
  givenBack: number;
  spent: number;
  /** Of every item, with and without rollover. */
  over: number;
  rows: PlannedRow[];
  /** The items that are left out of this month. */
  skipped: { id: string; name: string | null; categoryId: string }[];
}

export interface OtherGroup {
  /** The id of a category at the top, or `none`. */
  key: string;
  amount: number;
  fromGoals: number;
  count: number;
  register: PlanRegister | null;
}

export interface OtherEstimate {
  mode: EstimateMode;
  /** Null when there are no months to take an average of. */
  amount: number | null;
  /** For `average`. */
  average: {
    /** How many months the owner asked for. The records may cover fewer from their first day. */
    asked: number;
    /** Those it is taken of, oldest first, with what they spent on what is not planned in this month. */
    months: { month: string; amount: number }[];
    /** Null without months. */
    amount: number | null;
    /** What the percentage on top comes to. */
    buffer: number;
  } | null;
}

export interface OtherSection {
  /** `actual`, or for a month to come the larger of that and the estimate. */
  total: number;
  /** What was spent, less what came back. */
  actual: number;
  count: number;
  groups: OtherGroup[];
  /** Only for months to come. */
  estimate: OtherEstimate | null;
}

export interface CurrencyPlan {
  currency: Currency;
  /** There is nothing to show in this month. */
  isEmpty: boolean;
  income: IncomeSection;
  bills: MoneySection;
  goals: { total: number; rows: PlanGoal[] };
  planned: PlannedSection;
  other: OtherSection;
  available: number;
  /** Days that are left with today, all days of a month to come, and null for a month that is over. */
  days: number | null;
  /** `available` for each of them, to the nearest cent. */
  perDay: number | null;
  /** Due before this month and still open. It counts in its own month and not here. */
  earlier: { income: Unsettled; bills: Unsettled } | null;
}
export interface Unsettled {
  count: number;
  amount: number;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byDate = (a: MoneyRow, b: MoneyRow) => byText(a.date, b.date) || byText(a.key, b.key);

/** What is still open: a transfer that is to come does not count, as its transaction would not. */
const whyOut = ({ isLeftOut, kind }: PlanOccurrence): LeftOut | null =>
  isLeftOut ? 'excluded' : kind === 'transfer' ? 'transfer' : null;
const expectedSize = ({ kind, amount }: PlanOccurrence) =>
  kind === 'income' ? amount : 0 - amount;
const isOpenIn = (section: 'income' | 'bills') => (occurrence: PlanOccurrence) =>
  occurrence.status === 'open' && (occurrence.kind === 'income') === (section === 'income');

/** What a transaction comes to with all its parts, also those that count elsewhere or not at all. */
export const wholeOf = ({ lines }: Pick<PlanSource, 'lines'>, transactionId: string): number =>
  lines.reduce((sum, line) => sum + (line.transactionId === transactionId ? line.amount : 0), 0);

function moneySection(
  section: 'income' | 'bills',
  placed: readonly PlacedLine[],
  open: readonly PlanOccurrence[],
  source: PlanSource,
  { on }: PlanWhen,
): MoneySection {
  const { occurrences } = source;
  const byId = new Map(occurrences.map((occurrence) => [occurrence.id, occurrence]));
  const own = placed.filter((each) => each.section === section);
  const done = [...Map.groupBy(own, ({ key }) => key)].flatMap(([key, group]): MoneyRow[] =>
    // Of a split, some parts can be marked and others not.
    [...Map.groupBy(group, ({ leftOut }) => leftOut)].map(([leftOut, lines]) => {
      const paid = byId.get(key);
      const { line } = lines[0] as PlacedLine;
      const isTransfer = lines.every((each) => each.line.kind === 'transfer');
      return {
        ...{ key, leftOut, date: line.date, transactionId: line.transactionId },
        kind: paid?.kind ?? (isTransfer ? 'transfer' : 'one-time'),
        name: paid?.name ?? line.payeeName ?? line.originalDescription ?? line.notes,
        ...{ amount: sumOf(lines), state: 'done', isEstimate: false },
        ...{ seriesId: paid?.seriesId ?? null, occurrenceId: paid?.id ?? null },
        fromGoals: lines.reduce((sum, { fromGoals }) => sum + fromGoals, 0),
        toGoals: lines.reduce((sum, { toGoals }) => sum + toGoals, 0),
        canCount: leftOut === 'one-off' && wholeOf(source, line.transactionId) > 0,
      };
    }),
  );
  const expected = open.filter(isOpenIn(section)).map((occurrence): MoneyRow => {
    const { id, seriesId, kind, name, dueDate, isEstimate } = occurrence;
    return {
      ...{ key: id, kind, name, seriesId, occurrenceId: id, transactionId: null },
      ...{ date: dueDate, amount: expectedSize(occurrence), isEstimate },
      state: dueDate < on ? 'overdue' : 'expected',
      leftOut: whyOut(occurrence),
      ...{ fromGoals: 0, toGoals: 0, canCount: false },
    };
  });
  const all = [...done, ...expected].sort(byDate);
  const rows = all.filter(({ leftOut }) => leftOut === null);
  const sum = (...states: MoneyRow['state'][]) =>
    rows.reduce((total, { state, amount }) => total + (states.includes(state) ? amount : 0), 0);
  return {
    total: sum('done', 'expected', 'overdue'),
    done: sum('done'),
    expected: sum('expected', 'overdue'),
    overdue: sum('overdue'),
    rows,
    leftOut: all.filter(({ leftOut }) => leftOut !== null),
  };
}

/** Whether two items plan for the same category in one month, or for one inside the other. */
export const doOverlap = (one: PlanItem, other: PlanItem, paths: CategoryPaths): boolean =>
  one.id !== other.id &&
  one.currency === other.currency &&
  (one.endMonth === null || other.startMonth <= one.endMonth) &&
  (other.endMonth === null || one.startMonth <= other.endMonth) &&
  (isWithin(paths, one.categoryId, other.categoryId) ||
    isWithin(paths, other.categoryId, one.categoryId));

/** The filter for a category without what the items inside it cover. */
function categoryPart(top: string, covering: readonly PlanItem[], paths: CategoryPaths) {
  const inside = covering
    .map(({ categoryId }) => categoryId)
    .filter((id) => id !== top && isWithin(paths, id, top));
  return {
    categoryIds: [top],
    ...(inside.length > 0 && { except: { categoryIds: [...new Set(inside)] } }),
  };
}

function plannedRow(
  item: PlanItem,
  when: PlanWhen,
  source: PlanSource,
  read: Reader,
): Omit<PlannedRow, 'overlaps' | 'register'> {
  const { id, name, categoryId, startMonth, endMonth, rollover } = item;
  const own = monthOf(item, when.month);
  const lines = read.ofItem(id, when.month);
  const target = targetIn(item, when.month);
  const spent = sumOf(lines);
  const rolloverIn = rolloverInto(item, when, source, read);
  const left = target + rolloverIn - spent;
  // What a rollover item has left or is short of goes to the next month, so only its target counts.
  const released = own.released && !rollover;
  const counted = rollover ? target : released ? spent : Math.max(target, spent);
  return {
    ...{ id, name, categoryId, startMonth, endMonth, rollover, target, rolloverIn, spent, left },
    usualTarget: target === item.target ? null : item.target,
    once: isOnce(item, source.items),
    hasOwnRollover: rollover && own.rolloverIn !== null,
    fromGoals: lines.reduce((sum, { fromGoals }) => sum + fromGoals, 0),
    over: Math.max(0, 0 - left),
    ...{ released, counted, count: lines.length },
  };
}

/**
 * The filter for some lines of a month, and whether the register then shows just those. It is compared
 * with every line there is, so what is left out of the plan, or counts elsewhere in it, is noticed.
 */
function registerFor(
  lines: readonly PlacedLine[],
  part: Pick<Filter, 'categoryIds' | 'uncategorised' | 'direction' | 'except'>,
  { lines: all, accounts }: PlanSource,
  { month }: PlanWhen,
): PlanRegister | null {
  const currency = lines[0]?.line.currency;
  if (!currency) return null;
  const { from, to } = periodRange(month);
  const isUnder = ({ categoryPath }: LedgerLine, ids: string[] = []) =>
    ids.some((id) => categoryPath.includes(id));
  const found = all.filter(
    (line) =>
      line.date >= from &&
      line.date <= to &&
      (part.uncategorised ? line.categoryId === null : isUnder(line, part.categoryIds)) &&
      !isUnder(line, part.except?.categoryIds) &&
      (part.direction !== 'out' || line.amount <= 0),
  );
  const isMixed = found.some((line) => line.currency !== currency);
  const accountIds = accounts.filter((each) => each.currency === currency).map(({ id }) => id);
  const filter: Filter = {
    ...{ ...part, dates: { kind: 'fixed', from, to } },
    ...(isMixed && { accountIds }),
  };
  if (tooMuchFor(filter)) return null;
  const wanted = new Set(lines.map(({ line }) => line.id));
  const shown = found.filter((line) => line.currency === currency);
  const isExact =
    shown.length === wanted.size &&
    shown.every(({ id }) => wanted.has(id)) &&
    // The register shows whole amounts.
    lines.every(({ fromGoals }) => fromGoals === 0);
  return { filter, isExact };
}

/** The lines of a finished month that an average for `month` counts: what no item of that month covers. */
function averagedLines(
  finished: string,
  currency: Currency,
  { items }: PlanSource,
  { month }: PlanWhen,
  read: Reader,
): PlacedLine[] {
  const covering = items.filter((item) => isCovering(item, month));
  return read
    .spending(finished)
    .filter(({ line }) => line.currency === currency && !itemFor(line, covering));
}

/**
 * What a month to come is likely to spend on what is not planned. An average goes by the items of the
 * month it is for: what has an item of its own there is not estimated once more. It only takes months
 * that are over and that the records cover from their first day, and it is never below zero.
 */
function estimateOther(
  settings: PlanSettings,
  source: PlanSource,
  when: PlanWhen,
  read: Reader,
): OtherEstimate {
  const { otherSpendingMode: mode, otherSpendingAmount, averageMonths, bufferPercent } = settings;
  if (mode === 'none') return { mode, amount: 0, average: null };
  if (mode === 'custom') return { mode, amount: otherSpendingAmount ?? 0, average: null };
  const periods = monthsBefore(when.on, averageMonths);
  const range = { from: null, to: null };
  const span = fullPeriods({ periods, range, bucket: 'month' }, when.on, source.since);
  const months = (span ? periods.slice(-span.count) : []).map((month) => ({
    month,
    amount: sumOf(averagedLines(month, settings.currency, source, when, read)),
  }));
  const found = { asked: averageMonths, months };
  if (months.length === 0) {
    return { mode, amount: null, average: { ...found, amount: null, buffer: 0 } };
  }
  const sum = Math.max(
    0,
    months.reduce((total, { amount }) => total + amount, 0),
  );
  // Both rounded once from the sum, and the buffer is what lies between them.
  const amount = divide(sum * (100 + (bufferPercent ?? 0)), months.length * 100);
  const plain = divide(sum, months.length);
  return { mode, amount, average: { ...found, amount: plain, buffer: amount - plain } };
}

function otherSection(
  currency: Currency,
  source: PlanSource,
  when: PlanWhen,
  read: Reader,
): OtherSection {
  const lines = read.ofItem(null, when.month).filter(({ line }) => line.currency === currency);
  const covered = source.items.filter(
    (item) => item.currency === currency && isCovering(item, when.month),
  );
  const groups = [...Map.groupBy(lines, ({ line }) => line.rootCategoryId ?? none)]
    .map(([key, own]): OtherGroup => {
      const part =
        key === none
          ? { uncategorised: true, direction: 'out' as const }
          : categoryPart(key, covered, source.categoryPaths);
      return {
        ...{ key, amount: sumOf(own), count: own.length },
        fromGoals: own.reduce((sum, { fromGoals }) => sum + fromGoals, 0),
        register: registerFor(own, part, source, when),
      };
    })
    .sort((a, b) => b.amount - a.amount || byText(a.key, b.key));
  const actual = sumOf(lines);
  const settings =
    source.settings.find((each) => each.currency === currency) ?? defaultSettings(currency);
  const estimate =
    planState(when.month, when.on) === 'future'
      ? estimateOther(settings, source, when, read)
      : null;
  // What is entered already is a part of what was estimated, unless it is more.
  const isEstimated = estimate !== null && estimate.mode !== 'none' && estimate.amount !== null;
  const total = isEstimated ? Math.max(estimate.amount ?? 0, actual) : actual;
  return { total, actual, count: lines.length, groups, estimate };
}

function plannedSection(
  currency: Currency,
  source: PlanSource,
  when: PlanWhen,
  read: Reader,
): PlannedSection {
  const active = source.items.filter(
    (item) => item.currency === currency && isActive(item, when.month),
  );
  const covering = active.filter((item) => !isSkipped(item, when.month));
  const paths = source.categoryPaths;
  const rows = covering.map(
    (item): PlannedRow => ({
      ...plannedRow(item, when, source, read),
      overlaps: covering.find((other) => doOverlap(item, other, paths))?.id ?? null,
      register: registerFor(
        read.ofItem(item.id, when.month),
        categoryPart(item.categoryId, covering, paths),
        source,
        when,
      ),
    }),
  );
  const sum = (of: (row: PlannedRow) => number) => rows.reduce((total, row) => total + of(row), 0);
  return {
    total: sum(({ counted }) => counted),
    targets: sum(({ target }) => target),
    overCounted: sum(({ counted, target }) => Math.max(0, counted - target)),
    givenBack: sum(({ counted, target }) => Math.max(0, target - counted)),
    spent: sum(({ spent }) => spent),
    over: sum(({ over }) => over),
    rows,
    skipped: active
      .filter((item) => isSkipped(item, when.month))
      .map(({ id, name, categoryId }) => ({ id, name, categoryId })),
  };
}

function currencyPlan(
  currency: Currency,
  source: PlanSource,
  when: PlanWhen,
  read: Reader,
): CurrencyPlan {
  const { from } = periodRange(when.month);
  const state = planState(when.month, when.on);
  const placed = read.inMonth(when.month).filter(({ line }) => line.currency === currency);
  const open = source.occurrences.filter((each) => each.currency === currency);
  const due = open.filter(({ dueDate }) => periodOf(dueDate, 'month') === when.month);
  const money = moneySection('income', placed, due, source, when);
  const custom = source.customIncome.get(currency) ?? null;
  const income = { ...money, total: custom ?? money.total, calculated: money.total, custom };
  const bills = moneySection('bills', placed, due, source, when);
  const goals = source.goals.filter((goal) => goal.currency === currency);
  const saved = goals.reduce((sum, { counted }) => sum + counted, 0);
  const planned = plannedSection(currency, source, when, read);
  const other = otherSection(currency, source, when, read);
  const available = income.total - bills.total - saved - planned.total - other.total;
  const days = state === 'past' ? null : daysLeft(when.month, when.on);
  const unsettled = (section: 'income' | 'bills'): Unsettled => {
    const before = open
      .filter(isOpenIn(section))
      .filter((each) => each.dueDate < from && whyOut(each) === null);
    const amount = before.reduce((sum, each) => sum + expectedSize(each), 0);
    return { count: before.length, amount };
  };
  const earlier =
    state === 'current' ? { income: unsettled('income'), bills: unsettled('bills') } : null;
  const isEmpty =
    [
      income.rows,
      income.leftOut,
      bills.rows,
      bills.leftOut,
      goals,
      planned.rows,
      planned.skipped,
    ].every(({ length }) => length === 0) &&
    custom === null &&
    !(earlier && earlier.income.count + earlier.bills.count > 0) &&
    other.count === 0 &&
    other.total === 0;
  return {
    ...{ currency, isEmpty, income, bills, goals: { total: saved, rows: goals }, planned, other },
    ...{ available, days, perDay: days === null ? null : divide(available, days) },
    earlier,
  };
}

/** A plan can have rows and still come to nothing, such as one of what was left out. */
const hasFigures = ({ income, bills, goals, planned, other }: CurrencyPlan) =>
  [income, bills, goals, planned, other].some(({ total }) => total !== 0);

/**
 * The plan of each currency that has something to show in the month, those with figures first and among
 * equals that of `first`, the owner's default. When none has, it is an empty plan, so there always is
 * one: in the default currency, unless the owner only has accounts in another.
 */
export function buildPlan(
  source: PlanSource,
  when: PlanWhen,
  first: Currency = defaultCurrency,
): CurrencyPlan[] {
  const read = reader(source);
  const plans = currencies.map((currency) => currencyPlan(currency, source, when, read));
  const has = (currency: Currency) =>
    plans.some((plan) => plan.currency === currency && hasFigures(plan));
  const order = leadingFirst(has, first);
  const shown = plans
    .filter(({ isEmpty }) => !isEmpty)
    .sort((a, b) => order.indexOf(a.currency) - order.indexOf(b.currency));
  if (shown.length > 0) return shown;
  const own = source.accounts.map(({ currency }) => currency);
  const fallback = own.includes(first) ? first : (own[0] ?? first);
  return plans.filter(({ currency }) => currency === fallback);
}

/** Which figure of a plan to open. */
export interface PlanDrill {
  currency: Currency;
  /** `average` is for a month to come: what one of the months of its average spent. */
  section: (typeof planSections)[number] | 'average';
  /**
   * The key of a row of income or bills, the id of an item, the key of a group of other spending, or the
   * month of an average. Without one it is every line that the section counts.
   */
  key?: string;
}

/** The lines behind a figure. What they count for adds up to it, without what is still to come. */
export function planLines(
  source: PlanSource,
  when: PlanWhen,
  { currency, section, key }: PlanDrill,
): PlacedLine[] {
  const read = reader(source);
  if (section === 'average') {
    return key ? averagedLines(key, currency, source, when, read) : [];
  }
  const own = (lines: PlacedLine[]) => lines.filter(({ line }) => line.currency === currency);
  if (section === 'income' || section === 'bills') {
    return own(read.inMonth(when.month)).filter(
      (each) => each.section === section && (key ? each.key === key : each.leftOut === null),
    );
  }
  if (section === 'planned') {
    const ids = source.items.map(({ id }) => id).filter((id) => !key || id === key);
    return ids.flatMap((id) => own(read.ofItem(id, when.month)));
  }
  return own(read.ofItem(null, when.month)).filter(
    ({ line }) => !key || (line.rootCategoryId ?? none) === key,
  );
}
