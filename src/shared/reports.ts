import { z } from 'zod';
import type { ComparedRanges, PeriodComparison, RangeComparison } from './comparison.ts';
import {
  addDays,
  countPeriods,
  type DateRange,
  type DateRangeSpec,
  daysInRange,
  type PeriodUnit,
  periodOf,
  periodRange,
  periodsIn,
} from './dates.ts';
import { type Filter, none } from './filters.ts';
import { countsIn, type LedgerLine } from './ledger.ts';
import type { CategoryKind, colourNames } from './lists.ts';
import { type Currency, currencies, currencySchema, defaultCurrency } from './money.ts';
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
  /** What it is of the total, as `shareOf` gives it. Null when the total is zero or less. */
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
  /** The keys of the buckets, in order and without gaps. */
  periods: string[];
  /** Only currencies with lines of this type, the default one first. Never added together. */
  currencies: CurrencyReport[];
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
/** Starts the key of the lines directly in a category that has others under it. */
export const ownPrefix = 'own_';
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
): number => {
  const sum = lines.reduce((total, { amount }) => total + amount, 0);
  return sum === 0 ? 0 : sum * signOf(config, part);
};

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

const parentsIn = (categories: readonly ReportCategory[]) =>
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
  return {
    ...config,
    range: { from, to },
    periods,
    currencies: currencies
      .toSorted((a, b) => Number(b === defaultCurrency) - Number(a === defaultCurrency))
      .flatMap((currency) => {
        const tally = tallies.get(currency);
        if (!tally) return [];
        const total = tally.figure;
        const groupsIn = ({ children }: Tally): ReportGroup[] =>
          [...children]
            .map(([key, child]) => ({
              key,
              ...label(key),
              ...child.figure,
              share: total.amount > 0 ? shareOf(child.figure.amount, total.amount) : null,
              periods: periods.map((period) => child.periods.get(period) ?? null),
              // Lines directly in a category are only worth a row beside its sub-categories.
              children: [...child.children.keys()].every((id) => id.startsWith(ownPrefix))
                ? []
                : groupsIn(child),
            }))
            .sort((a, b) => b.amount - a.amount || compare(a.name, b.name));
        return {
          currency,
          total,
          periods: periods.map((period) => tally.periods.get(period) ?? newFigure()),
          groups: groupsIn(tally),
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
  const isInGroup = (line: LedgerLine) => {
    if (group?.except) {
      return trailsOf(line, config, parents).some(([key = none]) => !keys.has(key));
    }
    // From the top of the tree, because a sub-category can be asked for at any level.
    return trailsOf(line, { ...config, level: 1 }, parents)
      .flat()
      .some((key) => keys.has(key));
  };
  return lines.filter(
    (line) =>
      line.currency === currency &&
      isWithin(line, range) &&
      isIn(line, config, part) &&
      (!period || isInPeriod(line)) &&
      (!group || isInGroup(line)),
  );
}

export interface RegisterFilter {
  filter: Filter;
  /**
   * False when it can find other lines as well, because a filter cannot say everything a report can,
   * such as "no payee". Apart from this, the register always shows splits whole and also lists what is
   * excluded from reports.
   */
  isExact: boolean;
}

/** The filter that shows the lines of a drill-down in the register. It finds all of them. */
export function registerFilter({
  filter,
  config: { type, by, refunds },
  drill: { currency, period, part, group },
  kinds,
  categories,
  accounts,
  range,
}: {
  filter: Filter;
  config: ReportConfig;
  drill: Drill;
  /** The kinds of category among the lines, which tell included transfers from spending. */
  kinds: CategoryKind[];
  categories: readonly Pick<ReportCategory, 'id' | 'parentId'>[];
  accounts: readonly { id: string; currency: Currency }[];
  range?: Report['range'];
}): RegisterFilter {
  const next: Filter = { ...filter, kinds };
  // A filter knows the kinds of category, but not which way the money went.
  const side = part ?? type;
  const isSideExact =
    kinds.length > 0 &&
    side !== 'refunds' &&
    !(side === 'spending' && refunds === 'separate') &&
    (side === 'net' || !kinds.includes('transfer'));
  const answer = (isExact: boolean): RegisterFilter => ({
    filter: tidy(next),
    isExact: isExact && isSideExact,
  });
  if (period) next.dates = datesWithin(period, range);
  if (by === 'account' || accounts.some((account) => account.currency !== currency)) {
    const isKept = (id: string, ids: string[] | undefined, isExcluded = false) =>
      !ids?.length || ids.includes(id) !== isExcluded;
    next.accountIds = accounts
      .filter((account) => account.currency === currency)
      .map(({ id }) => id)
      .filter((id) => isKept(id, filter.accountIds, filter.exclude?.includes('accounts')))
      .filter((id) => by !== 'account' || isKept(id, group?.keys, group?.except));
    next.exclude = filter.exclude?.filter((name) => name !== 'accounts');
  }
  if (!group || by === 'account') return answer(true);

  const [idsKey, name, noneKey] = filterFields[by];
  const ids = filter[idsKey] ?? [];
  const isFiltered = ids.length > 0 || Boolean(noneKey && filter[noneKey]);
  const isExcluded = isFiltered && Boolean(filter.exclude?.includes(name));
  const hasNone = group.keys.includes(none);
  const groupIds = group.keys.filter((key) => key !== none);

  if (group.except) {
    // The other tags of a line, and lines directly in a category, have no counterpart there.
    const isSayable =
      by !== 'tag' && !groupIds.some((key) => key.startsWith(ownPrefix)) && (noneKey || !hasNone);
    if (!isSayable || isFiltered) return answer(false);
    next[idsKey] = groupIds;
    if (noneKey && hasNone) next[noneKey] = true;
    next.exclude = [...(next.exclude ?? []), name];
    return answer(true);
  }

  if (hasNone && !noneKey) return answer(false);
  const asked = group.keys.map((key) => key.replace(ownPrefix, ''));
  const allowed = noneKey && filter[noneKey] ? [...ids, none] : ids;
  let kept = asked;
  let isKept = !isExcluded && !group.keys.some((key) => key.startsWith(ownPrefix));
  if (isFiltered && !isExcluded) {
    if (by === 'tag') {
      // A line can have a tag of each list, so only a list that is all in the other one will do.
      if (allowed.every((key) => asked.includes(key))) kept = allowed;
      else isKept &&= asked.every((key) => allowed.includes(key));
    } else {
      const parentOf = new Map(categories.map(({ id, parentId }) => [id, parentId]));
      const isUnder = (id: string | null | undefined, top: string): boolean =>
        !!id && (id === top || isUnder(parentOf.get(id), top));
      // A category that the filter has whole stays whole, whatever else the filter has inside it.
      kept = asked.flatMap((key) =>
        allowed.some((top) => isUnder(key, top)) ? [key] : allowed.filter((id) => isUnder(id, key)),
      );
      // The figure has no lines then, but a filter without ids would find them all.
      if (kept.length === 0) [kept, isKept] = [asked, false];
    }
  }
  next[idsKey] = kept.filter((key) => key !== none);
  if (noneKey) next[noneKey] = kept.includes(none) || undefined;
  next.exclude = next.exclude?.filter((other) => other !== name);
  return answer(isKept);
}

const filterFields = {
  category: ['categoryIds', 'categories', 'uncategorised'],
  tag: ['tagIds', 'tags', 'untagged'],
  payee: ['payeeIds', 'payees', undefined],
} as const;

function datesWithin(period: string, range?: Report['range']): DateRangeSpec {
  const [first, last] = periodEnds(period);
  const { from } = periodRange(first);
  const { to } = periodRange(last);
  return {
    kind: 'fixed',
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
