import {
  addDays,
  addPeriods,
  type DateRange,
  type DateRangeSpec,
  dateRangeSpec,
  isoDate,
  type PeriodUnit,
  periodOf,
  periodRange,
} from '../dates.ts';
import type { Filter } from '../filters.ts';
import { parseMoney, toDecimal } from '../money.ts';

/** The first and last day there can be, for a range that is open on one side. */
const firstDay = '0001-01-01';
const lastDay = '9999-12-31';
const units = ['month', 'quarter', 'year'] as const;

/** A comparison and what is after it, or the two sides of a range. */
function splitValue(text: string) {
  const [, operator = '', rest = ''] = /^(<=|>=|<|>|=)?(.*)$/s.exec(text) ?? [];
  const at = operator ? -1 : text.indexOf('..');
  if (at < 0) return { operator, from: rest.trim(), to: null };
  return { operator, from: text.slice(0, at).trim(), to: text.slice(at + 2).trim() };
}

/** The days of a date or a period written out. Years near the ends would not fit the calendar. */
function readDays(text: string, today: string): DateRange | null {
  if (text === 'today') return { from: today, to: today };
  if (text === 'yesterday') return { from: addDays(today, -1), to: addDays(today, -1) };
  if (isoDate.safeParse(text).success) return { from: text, to: text };
  const isPeriod = /^[1-9]\d{3}(-(0[1-9]|1[0-2]|q[1-4]))?$/.test(text) && !text.startsWith('9999');
  return isPeriod ? periodRange(text.toUpperCase()) : null;
}

/** Reads `this-month`, `last-3-months`, `2026-03`, `2026-01-15..` and the like. Null if it is none. */
export function readDates(value: string, today: string): DateRangeSpec | null {
  const text = value.trim().toLowerCase();
  const [, name, count, unit] =
    /^(this|last|recent)-(?:(\d{1,3})-)?(month|quarter|year)s?$/.exec(text) ?? [];
  /** Until today, as everywhere, unless that would be nothing at all. */
  const onwards = (from: string) =>
    from <= today ? { kind: 'since', from } : { kind: 'fixed', from, to: lastDay };
  const spec = () => {
    if (text === 'all') return { kind: 'all' };
    if (text === 'ytd') return { kind: 'recent', count: 1, unit: 'year' };
    if (name === 'this') return count ? null : { kind: 'recent', count: 1, unit };
    if (name === 'recent' && !count) return null;
    if (name)
      return { kind: name === 'last' ? 'last-full' : name, count: Number(count ?? 1), unit };

    const { operator, from, to } = splitValue(text);
    const start = readDays(from, today);
    if (to !== null) {
      const end = readDays(to, today);
      if (start && to === '') return onwards(start.from);
      if (start && to === 'today') return { kind: 'since', from: start.from };
      if (!end || (!start && from !== '')) return null;
      return { kind: 'fixed', from: start?.from ?? firstDay, to: end.to };
    }
    if (!start) return null;
    if (operator === '<') return { kind: 'fixed', from: firstDay, to: addDays(start.from, -1) };
    if (operator === '<=') return { kind: 'fixed', from: firstDay, to: start.to };
    if (operator === '' || operator === '=') return { kind: 'fixed', ...start };
    return onwards(operator === '>' ? addDays(start.to, 1) : start.from);
  };
  return dateRangeSpec.safeParse(spec()).data ?? null;
}

export function writeDates(spec: DateRangeSpec): string {
  switch (spec.kind) {
    case 'all':
      return 'all';
    case 'since':
      // Not with an open end, which goes on after today when it starts there.
      return `${spec.from}..today`;
    case 'last-full':
      return spec.count === 1 ? `last-${spec.unit}` : `last-${spec.count}-${spec.unit}s`;
    case 'recent':
      return spec.count === 1 ? `this-${spec.unit}` : `recent-${spec.count}-${spec.unit}s`;
    case 'fixed': {
      const { from, to } = spec;
      if (from === to) return from;
      if (from === firstDay) return `..${to}`;
      const period = units
        .map((unit: PeriodUnit) => periodOf(from, unit).toLowerCase())
        .find((key) => {
          const days = readDays(key, '');
          return days?.from === from && days.to === to;
        });
      return period ?? `${from}..${to}`;
    }
  }
}

type Sizes = Pick<Filter, 'minAmount' | 'maxAmount'>;

const readSize = (text: string) => (/^[\d$.,\s]*$/.test(text) ? parseMoney(text) : null);

/** Reads `50`, `>50`, `<=20` or `50..100`. Null if it is none of these. */
export function readAmounts(text: string): Sizes | null {
  // Far longer than any amount there is, and short enough to read at once.
  if (text.length > 80) return null;
  const { operator, from, to } = splitValue(text.trim());
  const [min, max] = [readSize(from), to === null ? null : readSize(to)];
  if (to !== null) {
    if ((min === null && from !== '') || (max === null && to !== '')) return null;
    if (min === null && max === null) return null;
    if (min !== null && max !== null && min > max) return null;
    return { ...(min !== null && { minAmount: min }), ...(max !== null && { maxAmount: max }) };
  }
  if (min === null) return null;
  if (operator === '>') return min < Number.MAX_SAFE_INTEGER ? { minAmount: min + 1 } : null;
  if (operator === '>=') return { minAmount: min };
  if (operator === '<') return min > 0 ? { maxAmount: min - 1 } : null;
  if (operator === '<=') return { maxAmount: min };
  return { minAmount: min, maxAmount: min };
}

const writeSize = (amount: number) => toDecimal(amount).replace(/\.00$/, '');

/** The values for `amount:`, of which there can be two. More than 50 is from 50.01. */
export function writeAmounts({ minAmount: min, maxAmount: max }: Sizes): string[] {
  if (min !== undefined && min === max) return [writeSize(min)];
  const isAbove = min !== undefined && min % 100 === 1;
  const isBelow = max !== undefined && max % 100 === 99;
  if (min !== undefined && max !== undefined && !(isAbove && isBelow)) {
    return [`${writeSize(min)}..${writeSize(max)}`];
  }
  return [
    ...(min === undefined ? [] : [isAbove ? `>${writeSize(min - 1)}` : `>=${writeSize(min)}`]),
    ...(max === undefined ? [] : [isBelow ? `<${writeSize(max + 1)}` : `<=${writeSize(max)}`]),
  ];
}

/** The periods to offer while a date is typed. */
export const datesToOffer = (today: string): string[] => [
  'this-month',
  'last-month',
  'last-3-months',
  'recent-3-months',
  'this-quarter',
  'last-quarter',
  'this-year',
  'last-year',
  'today',
  'yesterday',
  periodOf(today, 'month'),
  addPeriods(periodOf(today, 'year'), -1),
  'all',
];
