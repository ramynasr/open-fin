import { isoDate } from '@/shared/dates';
import { type Schedule, weekdayOf } from '@/shared/recurrence';
import type { Series } from '@/shared/recurring';
import { formatDate, monthNames } from '@/web/lib/date-text';

const listOf = new Intl.ListFormat('en-CA', { type: 'conjunction' });
const rules = new Intl.PluralRules('en-CA', { type: 'ordinal' });
const endings: Partial<Record<Intl.LDMLPluralRule, string>> = { one: 'st', two: 'nd', few: 'rd' };

/** "31st" */
const ordinal = (value: number) => `${value}${endings[rules.select(value)] ?? 'th'}`;

/** From Sunday, which is 0 in a schedule. */
export const weekdayNames = Array.from({ length: 7 }, (_, day) =>
  new Date(Date.UTC(2026, 1, 1 + day)).toLocaleString('en-CA', {
    weekday: 'long',
    timeZone: 'UTC',
  }),
);
/** The order of a week that begins on Monday. */
export const weekdayOrder = [1, 2, 3, 4, 5, 6, 0];

export const nthName = (nth: number) => (nth === -1 ? 'last' : ordinal(nth));

/** "March 9", for `03-09` */
const dayOfYear = (monthDay: string) =>
  `${monthNames[Number(monthDay.slice(0, 2)) - 1]} ${Number(monthDay.slice(3))}`;

const every = (interval: number, unit: string) =>
  interval === 1 ? `Every ${unit}` : `Every ${interval} ${unit}s`;

const leapDay = '02-29';
const orBefore = ', or February 28 when there is no 29th';

/** A date of a series, which can be damaged like its schedule. */
export const seriesDate = (date: string) =>
  isoDate.safeParse(date).success ? formatDate(date) : 'Cannot be read';

/** When a series falls due, also when what is stored about it cannot be read. */
export const describeSeries = ({ schedule, startDate, problem }: Series) =>
  schedule && problem !== 'schedule_unreadable'
    ? describeSchedule(schedule, startDate)
    : 'Its schedule cannot be read';

/** What a schedule means, in words that also say what happens in shorter months. */
export function describeSchedule(schedule: Schedule, startDate: string): string {
  switch (schedule.every) {
    case 'once':
      return `Once, on ${formatDate(startDate)}`;
    case 'day':
      return every(schedule.interval, 'day');
    case 'week': {
      const { interval, weekdays = [weekdayOf(startDate)] } = schedule;
      const names = weekdayOrder.filter((day) => weekdays.includes(day));
      return `${every(interval, 'week')} on ${listOf.format(names.map((day) => weekdayNames[day] ?? ''))}`;
    }
    case 'month': {
      const when = every(schedule.interval, 'month');
      if ('days' in schedule) {
        const days = `${when} on the ${listOf.format(schedule.days.map(ordinal))}`;
        return schedule.days.some((day) => day > 28)
          ? `${days}, or the last day of a shorter month`
          : days;
      }
      const nths = [...schedule.nths].sort((a, b) => (a < 0 ? 1 : b < 0 ? -1 : a - b));
      const weekday = weekdayNames[schedule.weekday];
      const days = `${when} on the ${listOf.format(nths.map(nthName))} ${weekday}`;
      return nths.includes(5) ? `${days}, skipping months without a 5th` : days;
    }
    case 'year': {
      const day = startDate.slice(5);
      const when = `${every(schedule.interval, 'year')} on ${dayOfYear(day)}`;
      return day === leapDay ? when + orBefore : when;
    }
    case 'dates': {
      const when = `Every year on ${listOf.format(schedule.dates.map(dayOfYear))}`;
      return schedule.dates.includes(leapDay) ? when + orBefore : when;
    }
  }
}

const dayMs = 86_400_000;

/** How far a due date is from today: "in 5 days", "3 days late". */
export function describeDistance(date: string, today: string): string {
  const days = Math.round((Date.parse(date) - Date.parse(today)) / dayMs);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days > 0) return `in ${days} days`;
  return days === -1 ? '1 day late' : `${-days} days late`;
}
