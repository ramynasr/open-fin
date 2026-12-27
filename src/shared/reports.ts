import { z } from 'zod';
import type { ComparedRanges, PeriodComparison, RangeComparison } from './comparison.ts';
import {
  addDays,
  countPeriods,
  type DateRange,
  daysInRange,
  type PeriodUnit,
  periodOf,
  periodRange,
  periodsIn,
} from './dates.ts';
import {
  type Filter,
  hasRecords,
  joinPicked,
  none,
  noRecords,
  ownPrefix,
  type Picked,
  pickedIn,
  recordLists,
  tooMuchFor,
  withPicked,
} from './filters.ts';
import { idSchema } from './ids.ts';
import { countsIn, type LedgerFilter, type LedgerLine } from './ledger.ts';
import type { CategoryKind, colourNames } from './lists.ts';
import { type Currency, currencySchema, leadingFirst } from './money.ts';
import { shareOf } from './rounding.ts';

export const reportTypes = ['spending', 'income', 'net'] as const;
export const reportGroupings = ['category', 'payee', 'tag', 'account'] as const;
export const reportBuckets = ['month', 'quarter', 'year'] as const satisfies PeriodUnit[];
/** `net` takes refunds off the group they belong to; `separate` gives them as a figure of their own. */
export const refundPolicies = ['net', 'separate'] as const;
export const reportParts = ['income', 'spending', 'refunds'] as const;

/** What a report is about, as the search params of `/reports` and the query of its API say it. */
export const reportQuery = z.object({
  type: z.enum(reportTypes).default('spending'),
  by: z.enum(reportGroupings).default('category'),
  /** How deep in the category tree the groups are: 1 is the top. */
  level: z
    .string()
    .regex(/^[1-9]$/)
    .transform(Number)
    .default(1),
  bucket: z.enum(reportBuckets).default('month'),
  refunds: z.enum(refundPolicies).default('net'),
  /** `show` also counts what the owner left out of reports, transfers included. */
  excluded: z.literal('show').optional(),
});
/** Reports made in code can also be by day, for example to draw how a month adds up. */
export type ReportBucket = (typeof reportBuckets)[number] | 'day';
export type ReportConfig<Bucket extends ReportBucket = (typeof reportBuckets)[number]> = Omit<
  z.infer<typeof reportQuery>,
  'bucket'
> & { bucket: Bucket };
type AnyConfig = ReportConfig<ReportBucket>;
export type ReportPart = (typeof reportParts)[number];

/** One figure of a report: a drill-down with only a currency is its total. */
export interface Drill {
  currency: Currency;
  /** The key of a bucket, such as `2026-03`, or of the first and last of several: `2026-01..2026-03`. */
  period?: string;
  /** For net income, one side of it; `refunds` for the refunds of any report with spending. */
  part?: ReportPart;
  /** The lines in any of these groups, or with `except` the lines in any other group. */
  group?: { keys: string[]; except?: boolean };
}

/** The first and last bucket of a drill-down's `period`, the same one twice when it names only one. */
export function periodEnds(period: string): [first: string, last: string] {
  const [first = period, last = first] = period.split('..');
  return [first, last];
}

const except = 'not';
const isGroupKey = (key: string) =>
  key === none ||
  idSchema.safeParse(key.startsWith(ownPrefix) ? key.slice(ownPrefix.length) : key).success;

/** A drill-down as search params. Groups are written like the ids of a filter. */
export const drillQuery = z.object({
  currency: currencySchema,
  period: z
    .string()
    .regex(/^\d{4}(-Q[1-4]|-(0[1-9]|1[0-2]))?(\.\.\d{4}(-Q[1-4]|-(0[1-9]|1[0-2]))?)?$/)
    .refine((text) => {
      const [first, last] = periodEnds(text);
      return first.length === last.length && first <= last;
    }, 'Expected a period, or the first and last of several of one kind')
    .optional(),
  part: z.enum(reportParts).optional(),
  group: z
    .string()
    .regex(/^(not\.)?[\w-]+(\.[\w-]+)*$/)
    .transform((text): Drill['group'] => {
      const keys = text.split('.');
      return keys[0] === except ? { keys: keys.slice(1), except: true } : { keys };
    })
    .refine(
      (picked) => picked && picked.keys.length > 0 && picked.keys.every(isGroupKey),
      'Expected the ids of groups',
    )
    .optional(),
});
export const drillToParams = ({ group, ...rest }: Drill): z.input<typeof drillQuery> => ({
  ...rest,
  group: group && [...(group.except ? [except] : []), ...group.keys].join('.'),
});

/** The page of lines to give: `cursor` is the `nextCursor` of the page before. */
export const pageQuery = z.object({
  cursor: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}_[\da-f-]{36}$/)
    .optional(),
  limit: z
    .string()
    .regex(/^\d{1,3}$/)
    .transform(Number)
    .pipe(z.int().min(1).max(200))
    .default(50),
});

/** The names behind the ids on a line. A `Reference` fits. Payees are named by the line itself. */
export interface ReportRecords {
  accounts: readonly { id: string; name: string }[];
  categories: readonly ReportCategory[];
  tags: readonly { id: string; name: string; colour: Colour | null }[];
  /** Whose section comes first. */
  defaultCurrency?: Currency;
}
interface ReportCategory {
  id: string;
  name: string;
  parentId: string | null;
  colour: Colour | null;
}
type Colour = (typeof colourNames)[number];

/** Amounts are in minor units. Money spent is positive, as is money that came in. */
export interface Figure {
  /** What the report is about: spending, income, or for net income what was left. */
  amount: number;
  income: number;
  /** Without the refunds when they are shown apart; otherwise they have been taken off. */
  spending: number;
  refunds: number;
  /** The lines that make up `amount`. */
  count: number;
  /** How many of those reports normally leave out. Only there when they are asked for. */
  leftOut?: number;
  /** The same for the refunds that are shown apart, and so are not among those of `amount`. */
  leftOutRefunds?: number;
}

export interface ReportGroup extends Figure {
  /**
   * The id of the record, `none` for lines without one, or for a category that has others under it
   * `own_<id>`: the lines directly in it.
   */
  key: string;
  name: string;
  /** The record's own colour. A category that takes it from the one above has none. */
  colour: Colour | null;
  /**
   * What it is of the total, as `shareOf` gives it. Null when the total is zero or less, and when it or
   * a group beside it is below zero: the others would then add up to more than the whole. Null as well
   * when one of them is more than the total, as a tag can be when money came back under another tag.
   */
  share: number | null;
  /** One for each of the report's periods. Null when the group has no lines in it. */
  periods: (Figure | null)[];
  /** The sub-categories, largest first. */
  children: ReportGroup[];
  /** The group in the dates compared with. Only there when a report has any. */
  other?: Figure;
}

export interface CurrencyReport {
  currency: Currency;
  /** Counts each line once, so groups by tag can add up to more. */
  total: Figure;
  /** The total of each of the report's periods. */
  periods: Figure[];
  /** Largest first, equal ones by name. Those that only the dates compared with have come last. */
  groups: ReportGroup[];
  /** The total of the dates compared with. Only there when a report has any. */
  other?: Figure;
}

/** The dates of a report as `resolveRange` gives them; null or missing where it has no limit. */
export type ReportRange = Partial<Report['range']>;

export interface Report<Bucket extends ReportBucket = (typeof reportBuckets)[number]>
  extends ReportConfig<Bucket> {
  range: { from: string | null; to: string | null };
  /** The day the records begin, null without any. The API adds it, for the averages. */
  since?: string | null;
  /** The day it is to the server. The API adds it. */
  today?: string;
  /** The keys of the buckets, in order and without gaps. */
  periods: string[];
  /** Only currencies with lines of this type, never added together. `leads.amount` comes first. */
  currencies: CurrencyReport[];
  /**
   * The currency to begin with when only one is drawn large, for each of these figures: the default
   * one if any period has something of it, otherwise the first by code that has. Null when none has.
   * With a comparison, something in either of the two periods will do.
   */
  leads: Record<'income' | 'spending' | 'amount', Currency | null>;
  /** Only there when a report is asked to compare. */
  comparison?: ReportComparison;
}

/** What a report is compared with, and what the owner has to know about it. */
export interface ReportComparison
  extends Pick<ComparedRanges, 'cutFrom' | 'other' | 'missing' | 'inProgress'>,
    Pick<PeriodComparison, 'partlySince'> {
  compare: RangeComparison;
}

/** A report with the same figures of other dates beside its own, as `compareReports` makes it. */
export interface ComparedReport extends Report {
  comparison: ReportComparison;
  currencies: (CurrencyReport & { groups: ComparedGroup[]; other: Figure })[];
}
export interface ComparedGroup extends ReportGroup {
  children: ComparedGroup[];
  other: Figure;
}

/** Some of the lines behind a figure, newest first. All but `items` is about all of them. */
export interface ReportLinesPage {
  items: LedgerLine[];
  nextCursor: string | null;
  /** The same as the figure in the report. */
  total: Pick<Figure, 'amount' | 'count'>;
  /** The kinds of category among them, for `registerFilter`. */
  kinds: CategoryKind[];
  range: Report['range'];
}

const { compare } = new Intl.Collator('en-CA', { numeric: true });
export const ownName = (name: string) => `${name}, no sub-category`;

/**
 * The lines directly in a category, as a part of it. `buildReport` gives no parts to a category with
 * no other lines, so this is for setting it beside one that has some.
 */
export const ownPart = (group: ReportGroup): ReportGroup => ({
  ...group,
  key: ownPrefix + group.key,
  name: ownName(group.name),
  children: [],
});

/** A range with more periods than this is shown from its first line to its last: it may be "since year 1". */
const manyPeriods = 240;
const manyDays = 366;

const bucketOf = (date: string, bucket: ReportBucket) =>
  bucket === 'day' ? date : periodOf(date, bucket);

const isLong = (range: DateRange, bucket: ReportBucket) =>
  bucket === 'day' ? daysInRange(range) > manyDays : countPeriods(range, bucket) > manyPeriods;

/** Every bucket a range touches, in order and without gaps. */
const bucketsIn = (range: DateRange, bucket: ReportBucket): string[] =>
  bucket === 'day'
    ? Array.from({ length: Math.max(0, daysInRange(range)) }, (_, index) =>
        addDays(range.from, index),
      )
    : periodsIn(range, bucket);

/** The total a line adds to. What is left out counts like any other line once a report shows it. */
const sideOf = (line: LedgerLine, { excluded }: AnyConfig) =>
  line.countsAs ?? (excluded === 'show' ? countsIn({ ...line, inReports: true }, 'reports') : null);

/** Whether a line is part of what a report is about, or of one part of that. */
function isIn(line: LedgerLine, config: AnyConfig, part?: ReportPart): boolean {
  const { type, refunds } = config;
  const side = sideOf(line, config);
  if (side === null) return false;
  const isRefund = side === 'expense' && line.amount > 0;
  if (part === 'refunds') return type !== 'income' && isRefund;
  const wanted = part ?? type;
  if (wanted === 'net') return true;
  if (wanted === 'income') return side === 'income';
  return side === 'expense' && !(refunds === 'separate' && isRefund);
}

const isWithin = ({ date }: LedgerLine, { from, to }: ReportRange) =>
  (!from || date >= from) && (!to || date <= to);

const signOf = ({ type }: AnyConfig, part?: ReportPart) => ((part ?? type) === 'spending' ? -1 : 1);

/** The amount of the figure that these lines are behind, as the report shows it. */
export const sumLines = (
  lines: readonly LedgerLine[],
  config: AnyConfig,
  part?: ReportPart,
): number =>
  signed(
    lines.reduce((total, { amount }) => total + amount, 0),
    config,
    part,
  );
/** The plain sum of the lines behind a figure, as the report shows it. */
export const signed = (sum: number, config: AnyConfig, part?: ReportPart): number =>
  sum === 0 ? 0 : sum * signOf(config, part);

interface Tally {
  figure: Figure;
  periods: Map<string, Figure>;
  children: Map<string, Tally>;
}
const newFigure = (): Figure => ({ amount: 0, income: 0, spending: 0, refunds: 0, count: 0 });
const newTally = (): Tally => ({ figure: newFigure(), periods: new Map(), children: new Map() });

function getOrAdd<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let value = map.get(key);
  if (value === undefined) {
    value = make();
    map.set(key, value);
  }
  return value;
}

function addTo(figure: Figure, line: LedgerLine, config: AnyConfig) {
  const { amount } = line;
  const isCounted = isIn(line, config);
  if (isCounted) {
    figure.amount += amount * signOf(config);
    figure.count += 1;
  }
  if (config.excluded === 'show') {
    const key = isCounted ? 'leftOut' : 'leftOutRefunds';
    figure.leftOut ??= 0;
    figure[key] = (figure[key] ?? 0) + Number(!line.inReports);
  }
  if (sideOf(line, config) === 'income') figure.income += amount;
  else {
    if (amount > 0) figure.refunds += amount;
    if (amount < 0 || config.refunds === 'net') figure.spending -= amount;
  }
}

/** The groups a line is in, each with the groups inside it that the line is in, outermost first. */
function trailsOf(
  { categoryPath, tagIds, payeeId, accountId }: LedgerLine,
  { by, level }: AnyConfig,
  parents: ReadonlySet<string | null>,
): string[][] {
  if (by === 'account') return [[accountId]];
  if (by === 'payee') return [[payeeId ?? none]];
  if (by === 'tag') return tagIds.length > 0 ? tagIds.map((id) => [id]) : [[none]];
  const last = categoryPath.at(-1);
  if (!last) return [[none]];
  const trail = categoryPath.slice(level - 1);
  if (parents.has(last)) trail.push(ownPrefix + last);
  return [trail.length > 0 ? trail : [last]];
}

const parentsIn = (categories: readonly Pick<ReportCategory, 'parentId'>[]) =>
  new Set(categories.map(({ parentId }) => parentId));

/**
 * Turns the lines of a range into a report. Give it every line of the range at once, read with
 * scope `reports`, or `all` when the report shows what is left out: it sorts out by itself which ones
 * count and in which period they fall. Lines outside the range are left out, so one read can serve
 * reports about several parts of it.
 */
export function buildReport<Bucket extends ReportBucket>(
  lines: readonly LedgerLine[],
  config: ReportConfig<Bucket>,
  records: ReportRecords,
  { from = null, to = null }: ReportRange,
  /** The buckets to show, in place of those of the range. None for figures of the whole range alone. */
  shownPeriods?: string[],
): Report<Bucket> {
  const parents = parentsIn(records.categories);
  const tallies = new Map<Currency, Tally>();
  const dates: string[] = [];
  for (const line of lines) {
    if (!isWithin(line, { from, to })) continue;
    if (!isIn(line, config) && !isIn(line, config, 'refunds')) continue;
    dates.push(line.date);
    const period = bucketOf(line.date, config.bucket);
    const total = getOrAdd(tallies, line.currency, newTally);
    const count = (tally: Tally) => {
      addTo(tally.figure, line, config);
      addTo(getOrAdd(tally.periods, period, newFigure), line, config);
    };
    count(total);
    for (const trail of trailsOf(line, config, parents)) {
      let tally = total;
      for (const key of trail) {
        tally = getOrAdd(tally.children, key, newTally);
        count(tally);
      }
    }
  }

  const periods = shownPeriods ?? periodsOf(dates.sort(), { from, to }, config.bucket);
  const label = labeller(lines, config, records);
  const shows = {
    income: ({ income }: Figure) => income !== 0,
    // Refunds are in it already unless they are shown apart.
    spending: ({ spending, refunds }: Figure) =>
      spending !== 0 || (config.refunds === 'separate' && refunds !== 0),
  };
  const own = config.type === 'net' ? [shows.income, shows.spending] : [shows[config.type]];
  const leadOf = (...sides: ((figure: Figure) => boolean)[]) => {
    const has = (currency: Currency) =>
      [...(tallies.get(currency)?.periods.values() ?? [])].some((figure) =>
        sides.some((isShown) => isShown(figure)),
      );
    const order = leadingFirst(has, records.defaultCurrency);
    return { order, lead: order.find(has) ?? null };
  };
  const { order, lead } = leadOf(...own);
  return {
    ...config,
    range: { from, to },
    periods,
    leads: {
      income: leadOf(shows.income).lead,
      spending: leadOf(shows.spending).lead,
      amount: lead,
    },
    currencies: order.flatMap((currency) => {
      const tally = tallies.get(currency);
      if (!tally) return [];
      const total = tally.figure;
      const groupsIn = ({ children }: Tally, isShared: boolean): ReportGroup[] => {
        const hasShares =
          isShared &&
          [...children.values()].every(
            ({ figure }) => figure.amount >= 0 && figure.amount <= total.amount,
          );
        return [...children]
          .map(([key, child]) => ({
            key,
            ...label(key),
            ...child.figure,
            share: hasShares ? shareOf(child.figure.amount, total.amount) : null,
            periods: periods.map((period) => child.periods.get(period) ?? null),
            // Lines directly in a category are only worth a row beside its sub-categories.
            children: [...child.children.keys()].every((id) => id.startsWith(ownPrefix))
              ? []
              : groupsIn(child, hasShares),
          }))
          .sort((a, b) => b.amount - a.amount || compare(a.name, b.name));
      };
      return {
        currency,
        total,
        periods: periods.map((period) => tally.periods.get(period) ?? newFigure()),
        groups: groupsIn(tally, total.amount > 0),
      };
    }),
  };
}

/** The buckets of a range, which without a limit is as long as the lines need. `dates` are sorted. */
function periodsOf(dates: string[], range: ReportRange, bucket: ReportBucket): string[] {
  const [first, last] = [dates[0], dates.at(-1)];
  const [from, to] = [range.from ?? first, range.to ?? last];
  if (from && to && !isLong({ from, to }, bucket)) return bucketsIn({ from, to }, bucket);
  return first && last ? bucketsIn({ from: first, to: last }, bucket) : [];
}

/**
 * The buckets of a range for a report with averages. Where the range has no limit, or has too many
 * buckets, they go from the day the records begin until today: from its first line to its last, a
 * report of a few lines would miss the periods without any. `lines` are sorted by date.
 */
export function periodsShown(
  lines: readonly LedgerLine[],
  bucket: ReportBucket,
  { from = null, to = null }: ReportRange,
  { on, since }: { on: string; since: string | null },
): string[] {
  if (from && to && !isLong({ from, to }, bucket)) return bucketsIn({ from, to }, bucket);
  // A line can be of a day to come. One from before the records begin would only lack a column.
  const [first] = [since, lines[0]?.date].filter((day) => day != null).sort();
  if (!first) return [];
  const last = [on, lines.at(-1)?.date ?? on].sort().at(-1) ?? on;
  const shown = { from: from && from > first ? from : first, to: to && to < last ? to : last };
  return shown.from <= shown.to ? bucketsIn(shown, bucket) : [];
}

/** Gives the name and colour that go with the key of a group. */
function labeller(
  lines: readonly LedgerLine[],
  { by }: AnyConfig,
  { accounts, categories, tags }: ReportRecords,
): (key: string) => Pick<ReportGroup, 'name' | 'colour'> {
  const labels = new Map<string, Pick<ReportGroup, 'name' | 'colour'>>();
  const missing = { category: 'Uncategorised', payee: 'No payee', tag: 'Untagged', account: '' };
  labels.set(none, { name: missing[by], colour: null });
  if (by === 'account') for (const { id, name } of accounts) labels.set(id, { name, colour: null });
  if (by === 'tag') for (const { id, name, colour } of tags) labels.set(id, { name, colour });
  if (by === 'payee') {
    for (const { payeeId, payeeName } of lines) {
      if (payeeId) labels.set(payeeId, { name: payeeName ?? '', colour: null });
    }
  }
  if (by === 'category') {
    const byId = new Map(categories.map((category) => [category.id, category]));
    for (const { id, name, parentId, colour } of categories) {
      // Sub-categories in the colour of the category above could not be told apart in a chart.
      const own = colour === byId.get(parentId ?? '')?.colour ? null : colour;
      labels.set(id, { name, colour: own });
      labels.set(ownPrefix + id, { name: ownName(name), colour: own });
    }
  }
  return (key) => labels.get(key) ?? { name: 'Unknown', colour: null };
}

/**
 * Exactly the lines behind a figure of a report, from the same lines that the report was made of.
 * `sumLines` of them gives the figure. Give it the range as well when there are lines outside it.
 */
export function reportLines(
  lines: readonly LedgerLine[],
  config: AnyConfig,
  { categories }: Pick<ReportRecords, 'categories'>,
  { currency, period, part, group }: Drill,
  range: ReportRange = {},
): LedgerLine[] {
  const parents = parentsIn(categories);
  const keys = new Set(group?.keys);
  const [first, last] = periodEnds(period ?? '');
  const isInPeriod = ({ date }: LedgerLine) => {
    const key = bucketOf(date, config.bucket);
    return key >= first && key <= last;
  };
  // From the top of the tree, because a sub-category can be asked for at any level.
  const isInGroup = (line: LedgerLine) =>
    trailsOf(line, { ...config, level: 1 }, parents).some(
      (trail) => trail.some((key) => keys.has(key)) !== (group?.except ?? false),
    );
  return lines.filter(
    (line) =>
      line.currency === currency &&
      isWithin(line, range) &&
      isIn(line, config, part) &&
      (!period || isInPeriod(line)) &&
      (!group || isInGroup(line)),
  );
}

/** The days of a report's buckets from one key to another, which may be keys of another bucket. */
function daysOf(period: string, bucket: ReportConfig['bucket']): DateRange {
  const [first, last] = periodEnds(period);
  const monthsOf = (key: string) => {
    const year = key.slice(0, 4);
    return periodsIn({ from: `${year}-01`, to: `${year}-12` }, 'month');
  };
  const start = monthsOf(first).find((month) => periodOf(month, bucket) >= first);
  const end = monthsOf(last).findLast((month) => periodOf(month, bucket) <= last);
  // Dates compare as text, so these need not be days that there are. Without a month in the year of the
  // key it is what comes after all days of that year, and before them.
  return {
    from: `${start ?? first.slice(0, 4)}-${start ? '01' : '99'}`,
    to: `${end ?? last.slice(0, 4)}-${end ? '31' : '00'}`,
  };
}

/**
 * What `reportLines` picks, as a filter for the ledger: among the lines of the report, those behind one
 * figure of it. Null when there can be none.
 */
export function figureFilter(
  config: ReportConfig,
  {
    categories,
    tags,
  }: { categories: readonly Pick<ReportCategory, 'parentId'>[]; tags: readonly { id: string }[] },
  { currency, period, part, group }: Drill,
): LedgerFilter | null {
  const { type, by, bucket, refunds } = config;
  const side = part ?? type;
  if (side === 'refunds' && type === 'income') return null;
  const found: LedgerFilter = {
    ...{ scope: 'all', currency },
    ...(side !== 'net' && { wouldCountAs: side === 'income' ? 'income' : 'expense' }),
    ...(side === 'refunds' && { direction: 'in' }),
    ...(side === 'spending' && refunds === 'separate' && { direction: 'out' }),
    ...(period && daysOf(period, bucket)),
  };
  if (!group) return found;

  const { ids, own, none: hasNone } = readKeys(group.keys);
  const parents = parentsIn(categories);
  const named: Picked = {
    ids,
    // Only a category that has others under it has a part of its own.
    own: by === 'category' ? own.filter((id) => parents.has(id)) : [],
    none: hasNone && by !== 'account',
  };
  if (group.except && by === 'tag') {
    // A line can have one of these tags and another one too, and is then in the group of that.
    const others = {
      ...noRecords,
      ids: tags.map(({ id }) => id).filter((id) => !ids.includes(id)),
      none: !hasNone,
    };
    return hasRecords(others)
      ? { ...found, ...withPicked({}, 'tags', { wanted: others, left: noRecords }) }
      : null;
  }
  if (!hasRecords(named)) return group.except ? found : null;
  const picked = group.except
    ? { wanted: noRecords, left: named }
    : { wanted: named, left: noRecords };
  return { ...found, ...withPicked({}, recordLists[by], picked) };
}

export interface RegisterFilter {
  filter: Filter;
  /**
   * False when it can find other lines as well: a filter has one place for tags, where two conditions
   * do not always fit, and cannot tell what a transfer counts as that is left out of reports. Apart
   * from this, the register always shows splits whole.
   */
  isExact: boolean;
}

/**
 * Whether a report has such a figure at all. After the report was changed, a URL can still name a
 * period, a part or a group of what it was before.
 */
function hasFigure(
  { type, by, bucket }: ReportConfig,
  { period, part, group }: Drill,
  categories: readonly Pick<ReportCategory, 'id' | 'parentId'>[],
): boolean {
  const isBucket = (key: string) => periodOf(periodRange(key).from, bucket) === key;
  if (period && !periodEnds(period).every(isBucket)) return false;
  if (part === 'refunds' ? type === 'income' : part && part !== type && type !== 'net')
    return false;
  // Only a category that has others under it has a part of its own.
  return readKeys(group?.keys ?? []).own.every(
    (id) => by === 'category' && categories.some(({ parentId }) => parentId === id),
  );
}

/**
 * The filter that shows the lines of a drill-down in the register. It finds all of them. Null when
 * there is none to offer: for a figure the report does not have, for a period outside its range, or
 * when the filter would name more records than the register takes.
 */
export function registerFilter({
  filter,
  config,
  drill,
  kinds = [],
  categories,
  accounts,
  tags,
  range,
}: {
  filter: Filter;
  config: ReportConfig;
  drill: Drill;
  /** Those of the lines, for a report that shows what is left out. Without them it is not exact. */
  kinds?: CategoryKind[];
  categories: readonly Pick<ReportCategory, 'id' | 'parentId'>[];
  accounts: readonly { id: string; currency: Currency }[];
  /** Every tag, to say "any other tag than these". */
  tags?: readonly { id: string }[];
  range?: Report['range'];
}): RegisterFilter | null {
  if (!hasFigure(config, drill, categories)) return null;
  const { type, by, refunds, excluded } = config;
  const { currency, period, part, group } = drill;
  let next: Filter = { ...filter };
  const side = part ?? type;
  if (excluded !== 'show') {
    // What counts as either is not excluded from reports.
    if (side === 'net') next.inReports = true;
    else next.countsAs = side === 'income' ? 'income' : 'expense';
  } else if (side !== 'net' && kinds.length > 0) next.kinds = kinds;
  if (side === 'refunds') next.direction = 'in';
  if (side === 'spending' && refunds === 'separate') next.direction = 'out';
  // A report about what the filter leaves out has no lines, and there is no filter for that.
  let isExact = (['inReports', 'countsAs', 'direction'] as const).every(
    (key) => filter[key] === undefined || filter[key] === next[key],
  );
  if (excluded === 'show' && side !== 'net') {
    // What is left out counts by its kind, but a transfer by the way the money went.
    const way = side === 'income' ? 'in' : 'out';
    isExact &&= kinds.length > 0 && (!kinds.includes('transfer') || next.direction === way);
  }

  if (period) {
    const dates = datesWithin(period, range);
    if (dates.from > dates.to) return null;
    next.dates = dates;
  }
  if (by === 'account' || accounts.some((account) => account.currency !== currency)) {
    const { wanted, left } = pickedIn(filter, 'accounts');
    const ids = accounts
      .filter((account) => account.currency === currency)
      .map(({ id }) => id)
      .filter((id) => (!hasRecords(wanted) || wanted.ids.includes(id)) && !left.ids.includes(id))
      .filter((id) => by !== 'account' || !group || group.keys.includes(id) !== !!group.except);
    if (ids.length === 0) isExact = false;
    next = withPicked(next, 'accounts', { wanted: { ...noRecords, ids }, left: noRecords });
  }
  if (group && by !== 'account') {
    const list = recordLists[by];
    const { wanted, left } = pickedIn(filter, list);
    const named = readKeys(group.keys);
    if (group.except && by !== 'tag') {
      const picked = { wanted: without(wanted, named), left: joinPicked(left, named) };
      next = withPicked(next, list, picked);
    } else {
      const found =
        by !== 'tag'
          ? commonRecords(wanted, named, categories)
          : group.except
            ? otherTags(wanted, named, tags)
            : commonTags(wanted, named);
      if (!found) isExact = false;
      next = withPicked(next, list, { wanted: found ?? (group.except ? wanted : named), left });
    }
  }
  return tooMuchFor(next) ? null : { filter: tidy(next), isExact };
}

/** The records that the keys of groups stand for. */
function readKeys(keys: string[]): Picked {
  const ids = keys.filter((key) => key !== none);
  return {
    ids: ids.filter((key) => !key.startsWith(ownPrefix)),
    own: ids.filter((key) => key.startsWith(ownPrefix)).map((key) => key.slice(ownPrefix.length)),
    none: keys.includes(none),
  };
}

/** Leaves out of a list what is left out of the filter anyway, unless nothing would be left. */
function without(wanted: Picked, left: Picked): Picked {
  const rest = {
    ids: wanted.ids.filter((id) => !left.ids.includes(id)),
    own: wanted.own.filter((id) => !left.own.includes(id)),
    none: wanted.none && !left.none,
  };
  return hasRecords(rest) ? rest : wanted;
}

/** What is in both, for records of which a line has one. Null when that is nothing. */
function commonRecords(
  wanted: Picked,
  named: Picked,
  categories: readonly Pick<ReportCategory, 'id' | 'parentId'>[],
): Picked | null {
  if (!hasRecords(wanted)) return named;
  const parentOf = new Map(categories.map(({ id, parentId }) => [id, parentId]));
  const isUnder = (id: string | null | undefined, top: string): boolean =>
    !!id && (id === top || isUnder(parentOf.get(id), top));
  const isIn = (id: string, { ids }: Picked) => ids.some((top) => isUnder(id, top));
  const ids = [
    ...named.ids.filter((id) => isIn(id, wanted)),
    ...wanted.ids.filter((id) => isIn(id, named)),
  ];
  const own = [
    ...named.own.filter((id) => isIn(id, wanted) || wanted.own.includes(id)),
    ...wanted.own.filter((id) => isIn(id, named)),
  ];
  const whole = new Set(
    // A category stays whole, whatever else there is inside it.
    ids.filter((id) => !ids.some((other) => other !== id && isUnder(id, other))),
  );
  const common: Picked = {
    ids: [...whole],
    own: own.filter((id) => ![...whole].some((top) => isUnder(id, top))),
    none: wanted.none && named.none,
  };
  return hasRecords(common) ? common : null;
}

const tagKeys = ({ ids, none: hasNone }: Picked) => [...ids, ...(hasNone ? [none] : [])];

/** A line can have both one of these tags and one of those, unless one list is within the other. */
function commonTags(wanted: Picked, named: Picked): Picked | null {
  const [some, others] = [tagKeys(wanted), tagKeys(named)];
  if (some.length === 0 || others.every((key) => some.includes(key))) return named;
  return some.every((key) => others.includes(key)) ? wanted : null;
}

/** Any other tag than those named, or no tag if that is not among them. */
function otherTags(
  wanted: Picked,
  named: Picked,
  tags: readonly { id: string }[] = [],
): Picked | null {
  const isNamed = new Set(tagKeys(named));
  if (hasRecords(wanted)) return tagKeys(wanted).some((key) => isNamed.has(key)) ? null : wanted;
  const others: Picked = {
    ...noRecords,
    ids: tags.map(({ id }) => id).filter((id) => !isNamed.has(id)),
    none: !named.none,
  };
  return tags.length > 0 && tags.length <= mostTags && hasRecords(others) ? others : null;
}
/** More would make too long a URL. */
const mostTags = 200;

/** Ends before it starts when they have no day in common. */
function datesWithin(period: string, range?: Report['range']) {
  const [first, last] = periodEnds(period);
  const { from } = periodRange(first);
  const { to } = periodRange(last);
  return {
    kind: 'fixed' as const,
    from: range?.from && range.from > from ? range.from : from,
    to: range?.to && range.to < to ? range.to : to,
  };
}

/** Without the parts that are empty. */
const tidy = (filter: Filter): Filter =>
  Object.fromEntries(
    Object.entries(filter).filter(
      ([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0),
    ),
  );
