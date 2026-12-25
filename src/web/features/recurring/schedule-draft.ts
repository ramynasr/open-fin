import { type Schedule, scheduleSchema, weekdayOf } from '@/shared/recurrence';
import { monthNames, parseDate } from '@/web/lib/date-text';

/**
 * A schedule while it is edited. It holds the fields of every kind of schedule, so that switching to
 * another kind and back loses nothing, and what was not filled in is null.
 */
export interface ScheduleDraft {
  /** The first date that the fields below follow. */
  start: string;
  every: Schedule['every'];
  interval: number | null;
  weekdays: number[];
  /** Whether a month goes by the number of the day or by weekday. */
  monthBy: 'day' | 'weekday';
  days: number[] | null;
  weekday: number;
  nths: number[];
  dates: string[] | null;
}

const dayOf = (date: string) => Number(date.slice(8));
/** The 29th to 31st is the last of its weekday in the month, or as good as. */
const nthOf = (date: string) => (dayOf(date) > 28 ? -1 : Math.ceil(dayOf(date) / 7));

/** The fields that follow from the first date, until the owner chooses others. */
const startValues = (date: string) => ({
  weekdays: [weekdayOf(date)],
  days: [dayOf(date)],
  weekday: weekdayOf(date),
  nths: [nthOf(date)],
  dates: [date.slice(5)],
});

export function toDraft(schedule: Schedule, startDate: string): ScheduleDraft {
  const draft: ScheduleDraft = {
    start: startDate,
    every: schedule.every,
    interval: 'interval' in schedule ? schedule.interval : 1,
    monthBy: 'nths' in schedule ? 'weekday' : 'day',
    ...startValues(startDate),
  };
  if (schedule.every === 'week' && schedule.weekdays) draft.weekdays = schedule.weekdays;
  if ('days' in schedule) draft.days = schedule.days;
  if ('nths' in schedule) Object.assign(draft, { weekday: schedule.weekday, nths: schedule.nths });
  if (schedule.every === 'dates') draft.dates = schedule.dates;
  return draft;
}

/** Null while something is missing or out of range. */
export function toSchedule(draft: ScheduleDraft): Schedule | null {
  const { every, interval, weekdays, monthBy, days, weekday, nths, dates } = draft;
  const fields = {
    once: {},
    day: { interval },
    week: { interval, weekdays },
    month: monthBy === 'day' ? { interval, days } : { interval, weekday, nths },
    year: { interval },
    dates: { dates },
  }[every];
  return scheduleSchema.safeParse({ every, ...fields }).data ?? null;
}

/** Gives it another first date. What still is as the old one had it moves along. */
export function moveStart(draft: ScheduleDraft, to: string): ScheduleDraft {
  const [before, after] = [startValues(draft.start), startValues(to)];
  const follows = (key: keyof typeof before) => String(draft[key]) === String(before[key]);
  const keys = Object.keys(before) as (keyof typeof before)[];
  return {
    ...draft,
    start: to,
    ...Object.fromEntries(keys.filter(follows).map((key) => [key, after[key]])),
  };
}

const parts = (text: string) => text.split(/,|;|&|\band\b/i).map((part) => part.trim());

/** Reads "1, 15" or "1 and last". The last day is 31, which shorter months turn into their own. */
export function parseDays(text: string): number[] | null {
  const days = parts(text).map((part) =>
    /^last( day)?$/i.test(part)
      ? 31
      : /^\d{1,2}(st|nd|rd|th)?$/i.test(part)
        ? parseInt(part, 10)
        : 0,
  );
  if (days.some((day) => day < 1 || day > 31)) return null;
  return [...new Set(days)].sort((a, b) => a - b);
}
export const formatDays = (days: number[]) => days.join(', ');

/** Reads "15 jan, apr 15" into `MM-DD`. In a leap year, so that 29 February is one of them. */
export function parseYearDays(text: string): string[] | null {
  const dates = parts(text).map((part) =>
    /\d/.test(part) && /[a-z]/i.test(part) ? parseDate(part, '2000-01-01') : null,
  );
  if (dates.some((date) => date === null)) return null;
  return [...new Set(dates.map((date) => date?.slice(5) ?? ''))].sort();
}
export const formatYearDays = (dates: string[]) =>
  dates
    .map(
      (date) => `${monthNames[Number(date.slice(0, 2)) - 1]?.slice(0, 3)} ${Number(date.slice(3))}`,
    )
    .join(', ');
