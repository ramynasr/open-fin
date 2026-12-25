import { z } from 'zod';

/**
 * Dates are `YYYY-MM-DD` text, so they compare with `<` and `>`. Periods are `YYYY-MM`,
 * `YYYY-Qn` or `YYYY`. Everything here is plain calendar arithmetic: no time zones after `today()`.
 */
export const isoDate = z.iso.date();
export const monthKey = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Expected a month as YYYY-MM');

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

const toUtc = (date: string) => Date.parse(`${date}T00:00:00Z`);
const fromUtc = (time: number) => new Date(time).toISOString().slice(0, 10);

export const addDays = (date: string, days: number): string => fromUtc(toUtc(date) + days * dayMs);

/** Moves by whole months, keeping to the last day when the target month is shorter. */
export function addMonths(date: string, months: number): string {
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

/** First and last day of a period. */
export function periodRange(key: string): DateRange {
  const { unit, from } = parsePeriod(key);
  return { from, to: addDays(addMonths(from, monthsIn[unit]), -1) };
}

export function addPeriods(key: string, count: number): string {
  const { unit, from } = parsePeriod(key);
  return periodOf(addMonths(from, count * monthsIn[unit]), unit);
}

/** Every period a range touches, in order and without gaps. */
export function periodsIn({ from, to }: DateRange, unit: PeriodUnit): string[] {
  const keys: string[] = [];
  const last = periodOf(to, unit);
  for (let key = periodOf(from, unit); key <= last; key = addPeriods(key, 1)) keys.push(key);
  return keys;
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
 * The range that "prior period" means for `range`, which must start on the first day of a `unit`.
 *
 * - Finished: the same number of whole periods just before it.
 * - Still in progress on the day `on`: day 1 to N of the prior period against day 1 to N of this
 *   one, never the whole prior period, which would make every current month look cheap.
 * - `unit` null, for a range not made of whole periods: as many days, just before it.
 */
export function priorRange(range: DateRange, unit: PeriodUnit | null, on: string): DateRange {
  const before = addDays(range.from, -1);
  if (!unit) return { from: addDays(range.from, -daysInRange(range)), to: before };

  const covered = periodsIn(range, unit);
  const from = addMonths(range.from, -covered.length * monthsIn[unit]);
  const end = periodRange(periodOf(range.to, unit)).to;
  if (on > end) return { from, to: before };

  const elapsed = daysInRange({ from: range.from, to: on < range.to ? on : range.to });
  const to = addDays(from, elapsed - 1);
  // The prior period can be shorter: 31 March is compared with all of February.
  if (to > before) return { from, to: before };
  return { from, to };
}
