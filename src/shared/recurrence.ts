import { z } from 'zod';
import { type DateRange, isoDate } from './dates.ts';

/*
 * When something that repeats falls due. Plain calendar arithmetic on `YYYY-MM-DD` text: there is no
 * time of day, no time zone and no clock in here, so the caller says what today is.
 *
 * - A series starts on its start date, and that date is where intervals are counted from. "Every 3
 *   months" counts from the month of the start, "every 2 weeks" from its week, which begins on Monday.
 *   Every date is worked out from the start and never from the date before it, so nothing drifts.
 * - A day that a month does not have is the last day of that month, and only there: a series on the
 *   31st falls on 31 January, 28 February and 31 March. The same goes for 29 February in a yearly
 *   series or a list of dates. Two days that become the same one count once.
 * - A fifth weekday that a month does not have is left out. Ask for the last one (-1) instead.
 * - The start and the end date are both included. Dates of the schedule before the start do not count,
 *   so the first one can be later than the start.
 */

const weekday = z.int().min(0).max(6);
export const longestIntervals = { day: 999, week: 104, month: 120, year: 50 };
const interval = (unit: keyof typeof longestIntervals) =>
  z.int().min(1).max(longestIntervals[unit]);
/** Sorted and without doubles, so that equal schedules are stored alike. */
const several = <T extends string | number>(item: z.ZodType<T, T>) =>
  z
    .array(item)
    .min(1, 'Choose at least one')
    .transform((items) => [...new Set(items)].sort((a, b) => (a < b ? -1 : 1)));

/** `MM-DD`, with 29 February. */
const monthDay = z
  .string()
  .regex(/^\d{2}-\d{2}$/)
  .refine((text) => isoDate.safeParse(`2000-${text}`).success, 'Not a day of the year');

/** Weekdays run from 0, Sunday, to 6. */
export const scheduleSchema = z.union([
  z.strictObject({ every: z.literal('once') }),
  z.strictObject({ every: z.literal('day'), interval: interval('day') }),
  z.strictObject({ every: z.literal('year'), interval: interval('year') }),
  z.strictObject({
    every: z.literal('week'),
    interval: interval('week'),
    /** Left out, it is the weekday of the start date. */
    weekdays: several(weekday).optional(),
  }),
  /** Quarterly is an interval of 3; twice a month is two days. */
  z.strictObject({
    every: z.literal('month'),
    interval: interval('month'),
    days: several(z.int().min(1).max(31)),
  }),
  /** `nths` are 1 to 5, or -1 for the last one in the month. */
  z.strictObject({
    every: z.literal('month'),
    interval: interval('month'),
    weekday,
    nths: several(z.literal([1, 2, 3, 4, 5, -1])),
  }),
  /** The same dates every year. */
  z.strictObject({ every: z.literal('dates'), dates: several(monthDay) }),
]);
export type Schedule = z.infer<typeof scheduleSchema>;

export interface Recurrence {
  schedule: Schedule;
  startDate: string;
  /** The last day it can fall due. Null never ends. */
  endDate: string | null;
}

const dayMs = 86_400_000;
/** Days since 1 January 1970, which was a Thursday. */
const toDay = (date: string) => Date.parse(`${date}T00:00:00Z`) / dayMs;
const toDate = (day: number) => new Date(day * dayMs).toISOString().slice(0, 10);
const lastDay = toDay('9999-12-31');

export const weekdayOf = (date: string): number => (((toDay(date) + 4) % 7) + 7) % 7;

/** Months since the year 0. */
const monthOf = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const dayOfMonth = (date: string) => Number(date.slice(8));
const pad = (value: number, length: number) => String(value).padStart(length, '0');
const firstOf = (month: number) =>
  toDay(`${pad(Math.floor(month / 12), 4)}-${pad((month % 12) + 1, 2)}-01`);

function monthLength(month: number): number {
  const year = Math.floor(month / 12);
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month % 12] ?? 31;
}

/** A schedule cut into equal steps from its start, so that any step is reached without the others. */
interface Steps {
  /** The step a day belongs to. Below zero is before the start. */
  stepOf: (day: number) => number;
  /** No day of a step, or of a later one, comes before this. */
  beginOf: (step: number) => number;
  /** In no particular order, and possibly with doubles. */
  daysOf: (step: number) => number[];
}

const everyDays = (from: number, length: number, daysOf: (begin: number) => number[]): Steps => ({
  stepOf: (day) => Math.floor((day - from) / length),
  beginOf: (step) => from + step * length,
  daysOf: (step) => daysOf(from + step * length),
});

const everyMonths = (from: number, length: number, daysOf: (month: number) => number[]): Steps => ({
  stepOf: (day) => Math.floor((monthOf(toDate(day)) - from) / length),
  beginOf: (step) => firstOf(from + step * length),
  daysOf: (step) => daysOf(from + step * length),
});

/** A day of a month, or its last one when it is shorter. */
const dayIn = (month: number, day: number) =>
  firstOf(month) + Math.min(day, monthLength(month)) - 1;

/** The nth of a weekday in a month, counted from its end when below zero. */
function nthIn(month: number, wanted: number, nth: number): number[] {
  const first = firstOf(month);
  const length = monthLength(month);
  const day = ((wanted - ((first + 4) % 7) + 14) % 7) + 1;
  const inMonth = Array.from({ length: Math.floor((length - day) / 7) + 1 }, (_, i) => day + 7 * i);
  const found = inMonth.at(nth > 0 ? nth - 1 : nth);
  return found === undefined ? [] : [first + found - 1];
}

function stepsOf(schedule: Schedule, startDate: string): Steps {
  const start = toDay(startDate);
  const month = monthOf(startDate);
  switch (schedule.every) {
    case 'once':
      return everyDays(start, lastDay - start + 1, (day) => [day]);
    case 'day':
      return everyDays(start, schedule.interval, (day) => [day]);
    case 'week': {
      const { weekdays = [weekdayOf(startDate)] } = schedule;
      const monday = start - ((weekdayOf(startDate) + 6) % 7);
      return everyDays(monday, 7 * schedule.interval, (begin) =>
        weekdays.map((each) => begin + ((each + 6) % 7)),
      );
    }
    case 'month':
      return everyMonths(month, schedule.interval, (each) =>
        'days' in schedule
          ? schedule.days.map((day) => dayIn(each, day))
          : schedule.nths.flatMap((nth) => nthIn(each, schedule.weekday, nth)),
      );
    case 'year':
      return everyMonths(month, 12 * schedule.interval, (each) => [
        dayIn(each, dayOfMonth(startDate)),
      ]);
    case 'dates':
      return everyMonths(month - (month % 12), 12, (january) =>
        schedule.dates.map((date) =>
          dayIn(january + Number(date.slice(0, 2)) - 1, Number(date.slice(3))),
        ),
      );
  }
}

/** The dates from one day on, in order and each once. It looks at no step before the first of them. */
function* datesFrom({ schedule, startDate, endDate }: Recurrence, from: string, to: string | null) {
  const { stepOf, beginOf, daysOf } = stepsOf(schedule, startDate);
  const first = Math.max(toDay(from), toDay(startDate));
  const last = Math.min(to ? toDay(to) : lastDay, endDate ? toDay(endDate) : lastDay, lastDay);
  if (first > last) return;
  for (let step = Math.max(0, stepOf(first)); beginOf(step) <= last; step++) {
    for (const day of [...new Set(daysOf(step))].sort((a, b) => a - b)) {
      if (day >= first && day <= last) yield toDate(day);
    }
  }
}

/** The dates in a range, both ends included. The work depends on the range and not on the start. */
export const occurrencesBetween = (recurrence: Recurrence, { from, to }: DateRange): string[] => [
  ...datesFrom(recurrence, from, to),
];

/** The first dates on or after a day. Fewer when the series ends before. */
export function nextOccurrences(recurrence: Recurrence, from: string, count: number): string[] {
  const dates: string[] = [];
  if (count < 1) return dates;
  for (const date of datesFrom(recurrence, from, null)) {
    if (dates.push(date) >= count) break;
  }
  return dates;
}
