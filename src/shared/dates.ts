import { z } from 'zod';

/**
 * Dates are `YYYY-MM-DD` text, so they compare with `<` and `>`. Periods are `YYYY-MM`,
 * `YYYY-Qn` or `YYYY`. Everything here is plain calendar arithmetic: no time zones after `today()`.
 */
export const isoDate = z.iso.date();
export const monthKey = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Expected a month as YYYY-MM');

/**
 * Whether a date or period is in the years 1900 to 2199. Another year is a typing mistake, and what
 * draws every day or month up to it would never end. For the years before 100 `Date` even takes
 * another one.
 */
export const isUsualYear = (key: string): boolean => key >= '1900' && key < '2200';

export type PeriodUnit = 'month' | 'quarter' | 'year';
export interface DateRange {
  from: string;
  to: string;
}

const monthsIn = { month: 1, quarter: 3, year: 12 } as const;
const dayMs = 86_400_000;
const pad = (value: number, length = 2) => String(value).padStart(length, '0');

/** The calendar date on this machine's clock. */
export function toIsoDate(moment: Date): string {
  return `${pad(moment.getFullYear(), 4)}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`;
}

export const today = (): string => toIsoDate(new Date());

const day = new Intl.DateTimeFormat('en-CA', { dateStyle: 'medium', timeZone: 'UTC' });
/** "Mar 9, 2026": how the app writes a date, also in what the server says. */
export const formatDate = (date: string): string => day.format(new Date(date));

const month = new Intl.DateTimeFormat('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
/** "March 2026", for a month key */
export const formatMonth = (key: string): string => month.format(new Date(`${key}-01`));

/** On every answer of the API: the day it is to the server, which pages go by. See `useToday`. */
export const todayHeader = 'Open-Fin-Today';

const toUtc = (date: string) => Date.parse(`${date}T00:00:00Z`);
const fromUtc = (time: number) => new Date(time).toISOString().slice(0, 10);

export const addDays = (date: string, days: number): string => fromUtc(toUtc(date) + days * dayMs);

/** Moves a date by whole months, keeping to the last day when the target month is shorter. */
export function addMonths(date: string, months: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new RangeError(`Expected a date, got "${date}". To move a period, use addPeriods.`);
  }
  const [year = 0, month = 0, day = 0] = date.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  return fromUtc(Date.UTC(year, month - 1 + months, Math.min(day, lastDay)));
}

/** Number of days in a range, counting both ends. */
export const daysInRange = ({ from, to }: DateRange): number =>
  (toUtc(to) - toUtc(from)) / dayMs + 1;

/** The key of the period a date falls in. */
export function periodOf(date: string, unit: PeriodUnit): string {
  if (unit === 'month') return date.slice(0, 7);
  const year = date.slice(0, 4);
  return unit === 'year' ? year : `${year}-Q${Math.ceil(Number(date.slice(5, 7)) / 3)}`;
}

function parsePeriod(key: string): { unit: PeriodUnit; from: string } {
  if (monthKey.safeParse(key).success) return { unit: 'month', from: `${key}-01` };
  const [, year, quarter] = /^(\d{4})(?:-Q([1-4]))?$/.exec(key) ?? [];
  if (!year) throw new RangeError(`Not a period: "${key}"`);
  if (!quarter) return { unit: 'year', from: `${year}-01-01` };
  return { unit: 'quarter', from: `${year}-${pad(Number(quarter) * 3 - 2)}-01` };
}

/** Whether a key is of a month, a quarter or a year. */
export const periodUnit = (key: string): PeriodUnit => parsePeriod(key).unit;

/** First and last day of a period. */
export function periodRange(key: string): DateRange {
  const { unit, from } = parsePeriod(key);
  return { from, to: addDays(addMonths(from, monthsIn[unit]), -1) };
}

export function addPeriods(key: string, count: number): string {
  const { unit, from } = parsePeriod(key);
  return periodOf(addMonths(from, count * monthsIn[unit]), unit);
}

/** Counts whole periods since the year 0, so that no step goes past the last year there is. */
const periodNumber = (date: string, unit: PeriodUnit) =>
  Math.floor((Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1) / monthsIn[unit]);

/** How many periods a range touches, without listing them: a range can be thousands of years long. */
export const countPeriods = ({ from, to }: DateRange, unit: PeriodUnit): number =>
  Math.max(0, periodNumber(to, unit) - periodNumber(from, unit) + 1);

/** Every period a range touches, in order and without gaps. */
export function periodsIn(range: DateRange, unit: PeriodUnit): string[] {
  const first = periodNumber(range.from, unit);
  return Array.from({ length: countPeriods(range, unit) }, (_, index) => {
    const months = (first + index) * monthsIn[unit];
    return periodOf(`${pad(Math.floor(months / 12), 4)}-${pad((months % 12) + 1)}`, unit);
  });
}

/** Days left in a period, counting today. All of them if it has not begun, none if it is over. */
export function daysLeft(key: string, on: string): number {
  const { from, to } = periodRange(key);
  return on > to ? 0 : daysInRange({ from: on > from ? on : from, to });
}

const periods = { count: z.int().min(1).max(120), unit: z.enum(['month', 'quarter', 'year']) };

/** A date range as it is stored: all kinds but `fixed` move with today's date. */
export const dateRangeSpec = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all') }),
  z
    .object({ kind: z.literal('fixed'), from: isoDate, to: isoDate })
    .refine(({ from, to }) => from <= to, 'The range ends before it starts'),
  /** From a date until today. */
  z.object({ kind: z.literal('since'), from: isoDate }),
  /** The latest completed periods, without the current one. */
  z.object({ kind: z.literal('last-full'), ...periods }),
  /** The current period so far, plus the ones before it to make up the count. */
  z.object({ kind: z.literal('recent'), ...periods }),
]);
export type DateRangeSpec = z.infer<typeof dateRangeSpec>;

export const dateRangePresets = {
  'month-to-date': { kind: 'recent', count: 1, unit: 'month' },
  'quarter-to-date': { kind: 'recent', count: 1, unit: 'quarter' },
  'year-to-date': { kind: 'recent', count: 1, unit: 'year' },
  'last-month': { kind: 'last-full', count: 1, unit: 'month' },
  'last-quarter': { kind: 'last-full', count: 1, unit: 'quarter' },
  'last-year': { kind: 'last-full', count: 1, unit: 'year' },
  'recent-2-months': { kind: 'recent', count: 2, unit: 'month' },
  'recent-3-months': { kind: 'recent', count: 3, unit: 'month' },
  'recent-6-months': { kind: 'recent', count: 6, unit: 'month' },
  'recent-12-months': { kind: 'recent', count: 12, unit: 'month' },
  'all-time': { kind: 'all' },
} as const satisfies Record<string, DateRangeSpec>;

/** The dates a stored range means on a given day. `from` is null when it has no beginning. */
export function resolveRange(spec: DateRangeSpec, on: string): { from: string | null; to: string } {
  switch (spec.kind) {
    case 'all':
      return { from: null, to: on };
    case 'fixed':
      return { from: spec.from, to: spec.to };
    case 'since':
      return { from: spec.from, to: on };
    case 'last-full': {
      const current = periodOf(on, spec.unit);
      return {
        from: periodRange(addPeriods(current, -spec.count)).from,
        to: periodRange(addPeriods(current, -1)).to,
      };
    }
    case 'recent':
      return {
        from: periodRange(addPeriods(periodOf(on, spec.unit), 1 - spec.count)).from,
        to: on,
      };
  }
}

/**
 * The days of the period `key` to compare with another period, of the same unit, up to its day
 * `lastDay`. That is all of them when the other one is finished. When it is in progress on the day
 * `on`, or `lastDay` is before its end, it is as many days as it has had, and no more than there are.
 */
export function sameDays(key: string, lastDay: string, on: string): DateRange {
  const { unit, from } = parsePeriod(key);
  const { to } = periodRange(key);
  const other = periodRange(periodOf(lastDay, unit));
  const isWhole = lastDay === other.to && lastDay !== on;
  const sameDay = addDays(from, daysInRange({ from: other.from, to: lastDay }) - 1);
  if (isWhole || sameDay > to) return { from, to };
  return { from, to: sameDay };
}

/**
 * The range that "prior period" means for `range`, as many `unit`s earlier as it covers.
 *
 * - Finished periods, and ranges that have not begun, are compared whole.
 * - The period in progress on the day `on` is compared by days: its day 1 to N against day 1 to N
 *   of its counterpart, or all of that when it is shorter. Comparing it whole would make every
 *   current month look cheap. A range that stops inside a period is treated the same way.
 * - `unit` null, for a range not made of whole periods: as many days, just before it, and only the
 *   first N of them on its day N.
 */
export function priorRange(range: DateRange, unit: PeriodUnit | null, on: string): DateRange {
  if (!unit) {
    const isInProgress = on >= range.from && on < range.to;
    const days = isInProgress ? daysInRange({ from: range.from, to: on }) : daysInRange(range);
    const from = addDays(range.from, -daysInRange(range));
    return { from, to: addDays(from, days - 1) };
  }
  if (periodRange(periodOf(range.from, unit)).from !== range.from) {
    throw new RangeError(`${range.from} is not the first day of a ${unit}`);
  }

  return earlierRange(range, unit, countPeriods(range, unit), on);
}

/**
 * The same range one year earlier, by the same rule as `priorRange`: whole periods against whole ones,
 * and the period in progress by days. With `unit` null, from the same day to the same day.
 */
export function lastYearRange(range: DateRange, unit: PeriodUnit | null, on: string): DateRange {
  if (!unit) {
    const lastDay = on >= range.from && on < range.to ? on : range.to;
    return { from: addMonths(range.from, -12), to: addMonths(lastDay, -12) };
  }
  return earlierRange(range, unit, 12 / monthsIn[unit], on);
}

/** The counterpart, `count` periods earlier, of a range that starts on the first day of a period. */
function earlierRange(range: DateRange, unit: PeriodUnit, count: number, on: string): DateRange {
  const hasBegun = on >= range.from;
  const lastDay = hasBegun && on < range.to ? on : range.to;
  const counterpart = addPeriods(periodOf(lastDay, unit), -count);
  return {
    from: addMonths(range.from, -count * monthsIn[unit]),
    to: sameDays(counterpart, lastDay, on).to,
  };
}
