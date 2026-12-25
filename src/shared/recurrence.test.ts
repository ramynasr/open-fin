import { describe, expect, it } from 'vitest';
import { addDays, addMonths } from './dates.ts';
import {
  nextOccurrences,
  occurrencesBetween,
  type Recurrence,
  type Schedule,
  scheduleSchema,
  weekdayOf,
} from './recurrence.ts';

const next = (
  schedule: Schedule,
  startDate: string,
  count = 4,
  { from = startDate, endDate = null as string | null } = {},
) => nextOccurrences({ schedule, startDate, endDate }, from, count);

describe('single dates and plain intervals', () => {
  it('falls due once on its start date', () => {
    expect(next({ every: 'once' }, '2026-03-04')).toEqual(['2026-03-04']);
    expect(next({ every: 'once' }, '2026-03-04', 4, { from: '2026-03-05' })).toEqual([]);
  });

  it('counts days and weeks from the start, over clock changes and leap days', () => {
    expect(next({ every: 'day', interval: 10 }, '2028-02-20')).toEqual([
      '2028-02-20',
      '2028-03-01',
      '2028-03-11',
      '2028-03-21',
    ]);
    // Clocks change on 8 March and 1 November 2026 in Toronto.
    expect(next({ every: 'week', interval: 2 }, '2026-02-27')).toEqual([
      '2026-02-27',
      '2026-03-13',
      '2026-03-27',
      '2026-04-10',
    ]);
    expect(next({ every: 'day', interval: 1 }, '2026-10-31')).toEqual([
      '2026-10-31',
      '2026-11-01',
      '2026-11-02',
      '2026-11-03',
    ]);
  });

  it('counts weeks from Monday, so that a weekend stays together', () => {
    // Wednesday 7 January 2026.
    const weekend: Schedule = { every: 'week', interval: 2, weekdays: [0, 6] };
    expect(next(weekend, '2026-01-07')).toEqual([
      '2026-01-10',
      '2026-01-11',
      '2026-01-24',
      '2026-01-25',
    ]);
    // Monday of the first week is over, so it comes back two weeks later.
    expect(next({ every: 'week', interval: 2, weekdays: [1, 5] }, '2026-01-07')).toEqual([
      '2026-01-09',
      '2026-01-19',
      '2026-01-23',
      '2026-02-02',
    ]);
  });
});

describe('months', () => {
  it('uses the last day of a shorter month and goes back to its own day afterwards', () => {
    const on = (day: number, startDate: string) =>
      next({ every: 'month', interval: 1, days: [day] }, startDate);
    expect(on(31, '2026-01-31')).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
    expect(on(30, '2028-01-30')).toEqual(['2028-01-30', '2028-02-29', '2028-03-30', '2028-04-30']);
    expect(on(29, '2026-12-29')).toEqual(['2026-12-29', '2027-01-29', '2027-02-28', '2027-03-29']);
  });

  it('falls due twice a month, and once where both days become the last one', () => {
    const twice = (days: number[]) => next({ every: 'month', interval: 1, days }, '2026-02-01', 3);
    expect(twice([1, 15])).toEqual(['2026-02-01', '2026-02-15', '2026-03-01']);
    expect(twice([31, 30])).toEqual(['2026-02-28', '2026-03-30', '2026-03-31']);
  });

  it('counts quarters from the month of the start', () => {
    const quarterly: Schedule = { every: 'month', interval: 3, days: [31] };
    expect(next(quarterly, '2025-11-30')).toEqual([
      '2025-11-30',
      '2026-02-28',
      '2026-05-31',
      '2026-08-31',
    ]);
    expect(next({ every: 'month', interval: 3, days: [15] }, '2026-01-20', 2)).toEqual([
      '2026-04-15',
      '2026-07-15',
    ]);
  });

  it('finds the nth and the last weekday, and leaves out a fifth that is not there', () => {
    const fridays = (nths: (1 | 2 | 3 | 4 | 5 | -1)[]): Schedule => ({
      every: 'month',
      interval: 1,
      weekday: 5,
      nths,
    });
    expect(next(fridays([1]), '2026-01-01', 3)).toEqual(['2026-01-02', '2026-02-06', '2026-03-06']);
    expect(next(fridays([-1]), '2026-01-01', 3)).toEqual([
      '2026-01-30',
      '2026-02-27',
      '2026-03-27',
    ]);
    expect(next(fridays([5]), '2026-01-01', 3)).toEqual(['2026-01-30', '2026-05-29', '2026-07-31']);
    // In February the fourth Friday is also the last.
    expect(next(fridays([-1, 4]), '2026-01-01', 4)).toEqual([
      '2026-01-23',
      '2026-01-30',
      '2026-02-27',
      '2026-03-27',
    ]);
  });
});

describe('years', () => {
  it('keeps 29 February for the years that have it', () => {
    expect(next({ every: 'year', interval: 1 }, '2028-02-29', 5)).toEqual([
      '2028-02-29',
      '2029-02-28',
      '2030-02-28',
      '2031-02-28',
      '2032-02-29',
    ]);
    expect(next({ every: 'year', interval: 4 }, '2096-02-29', 3)).toEqual([
      '2096-02-29',
      '2100-02-28',
      '2104-02-29',
    ]);
  });

  it('repeats a list of dates every year from the start on', () => {
    const dates: Schedule = { every: 'dates', dates: ['12-24', '02-29', '06-30'] };
    expect(next(dates, '2027-06-30', 5)).toEqual([
      '2027-06-30',
      '2027-12-24',
      '2028-02-29',
      '2028-06-30',
      '2028-12-24',
    ]);
  });
});

describe('ranges', () => {
  const monthly: Schedule = { every: 'month', interval: 1, days: [15] };

  it('includes the start, the end and both ends of the range', () => {
    const recurrence = { schedule: monthly, startDate: '2026-01-15', endDate: '2026-04-15' };
    const between = (from: string, to: string) => occurrencesBetween(recurrence, { from, to });
    expect(between('2026-01-15', '2026-02-15')).toEqual(['2026-01-15', '2026-02-15']);
    expect(between('2026-04-15', '2027-01-01')).toEqual(['2026-04-15']);
    expect(between('2026-04-16', '2027-01-01')).toEqual([]);
    expect(between('2025-01-01', '2026-01-14')).toEqual([]);
    expect(between('2026-03-01', '2026-02-01')).toEqual([]);
    expect(next(monthly, '2026-01-15', 9, { endDate: '2026-02-14' })).toEqual(['2026-01-15']);
    expect(next(monthly, '2026-01-15', 9, { endDate: '2026-01-01' })).toEqual([]);
    expect(next(monthly, '2026-01-15', 0)).toEqual([]);
  });

  it('does not walk there from a start long ago', () => {
    const ancient = { schedule: { every: 'day', interval: 1 }, startDate: '0001-01-01' } as const;
    const range = { from: '2026-12-30', to: '2027-01-02' };
    const started = performance.now();
    for (let time = 0; time < 1000; time++) {
      occurrencesBetween({ ...ancient, endDate: null }, range);
    }
    // Walking 740,000 days a thousand times would take minutes.
    expect(performance.now() - started).toBeLessThan(1000);
    expect(occurrencesBetween({ ...ancient, endDate: null }, range)).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
  });

  it('stops at the end of the calendar', () => {
    expect(next({ every: 'year', interval: 1 }, '9998-05-01', 9)).toEqual([
      '9998-05-01',
      '9999-05-01',
    ]);
    // 5 Fridays in February come only in leap years that begin on a Saturday.
    const rare: Schedule = { every: 'month', interval: 12, weekday: 5, nths: [5] };
    expect(next(rare, '2026-02-01', 2)).toEqual(['2036-02-29', '2064-02-29']);
  });
});

it('accepts only schedules that mean something', () => {
  const accepts = (value: unknown) => scheduleSchema.safeParse(value).success;
  expect(accepts({ every: 'month', interval: 1, days: [1, 15] })).toBe(true);
  expect(accepts({ every: 'month', interval: 1, weekday: 5, nths: [-1] })).toBe(true);
  expect(accepts({ every: 'dates', dates: ['02-29'] })).toBe(true);
  for (const wrong of [
    { every: 'month', interval: 1, days: [] },
    { every: 'month', interval: 1, days: [32] },
    { every: 'month', interval: 1, days: [1], weekday: 5, nths: [1] },
    { every: 'month', interval: 1, weekday: 5, nths: [0] },
    { every: 'week', interval: 0 },
    { every: 'week', interval: 1.5 },
    { every: 'day' },
    { every: 'dates', dates: ['02-30'] },
    { every: 'dates', dates: ['2026-02-03'] },
  ]) {
    expect(accepts(wrong), JSON.stringify(wrong)).toBe(false);
  }
});

/** Whether a series falls due on a day, judged from that day alone: slow, and written differently. */
function isDue({ schedule, startDate, endDate }: Recurrence, date: string): boolean {
  if (date < startDate || (endDate !== null && date > endDate)) return false;
  const utc = (text: string) => new Date(`${text}T00:00:00Z`);
  const [day, start] = [utc(date), utc(startDate)];
  const daysSince = Math.round((day.getTime() - start.getTime()) / 86_400_000);
  const monthsSince =
    (day.getUTCFullYear() - start.getUTCFullYear()) * 12 + day.getUTCMonth() - start.getUTCMonth();
  const isMonthEnd = utc(addDays(date, 1)).getUTCDate() === 1;
  const isDay = (wanted: number) =>
    day.getUTCDate() === wanted || (isMonthEnd && wanted > day.getUTCDate());
  switch (schedule.every) {
    case 'once':
      return date === startDate;
    case 'day':
      return daysSince % schedule.interval === 0;
    case 'week': {
      const weekdays = schedule.weekdays ?? [start.getUTCDay()];
      let monday = startDate;
      while (utc(monday).getUTCDay() !== 1) monday = addDays(monday, -1);
      const weeks = Math.floor((day.getTime() - utc(monday).getTime()) / (7 * 86_400_000));
      return weekdays.includes(day.getUTCDay()) && weeks % schedule.interval === 0;
    }
    case 'month': {
      if (monthsSince % schedule.interval !== 0) return false;
      if ('days' in schedule) return schedule.days.some(isDay);
      if (day.getUTCDay() !== schedule.weekday) return false;
      const isLast = addDays(date, 7).slice(0, 7) !== date.slice(0, 7);
      return schedule.nths.some((nth) =>
        nth === -1 ? isLast : Math.ceil(day.getUTCDate() / 7) === nth,
      );
    }
    case 'year':
      return (
        monthsSince % 12 === 0 &&
        (monthsSince / 12) % schedule.interval === 0 &&
        isDay(start.getUTCDate())
      );
    case 'dates':
      return schedule.dates.some(
        (wanted) =>
          Number(wanted.slice(0, 2)) === day.getUTCMonth() + 1 && isDay(Number(wanted.slice(3))),
      );
  }
}

it('gives the same dates as a walk over every day, for 1,500 random series', () => {
  let state = 7;
  const random = () => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return state / 0x80000000;
  };
  const between = (low: number, high: number) => low + Math.floor(random() * (high - low + 1));
  const some = <T>(make: () => T) => Array.from({ length: between(1, 3) }, make);
  const oftenLast = () => (random() < 0.5 ? between(28, 31) : between(1, 31));
  const kinds: (() => Schedule)[] = [
    () => ({ every: 'once' }),
    () => ({ every: 'day', interval: between(1, 45) }),
    () => ({ every: 'week', interval: between(1, 6) }),
    () => ({ every: 'week', interval: between(1, 6), weekdays: some(() => between(0, 6)) }),
    () => ({ every: 'month', interval: between(1, 13), days: some(oftenLast) }),
    () => ({
      every: 'month',
      interval: between(1, 13),
      weekday: between(0, 6),
      nths: some(() => ([1, 2, 3, 4, 5, -1] as const)[between(0, 5)] ?? 1),
    }),
    () => ({ every: 'year', interval: between(1, 5) }),
    () => ({
      every: 'dates',
      dates: some(() => ['02-29', '02-28', '12-31', '01-01', '06-15'][between(0, 4)] ?? '01-01'),
    }),
  ];
  for (let time = 0; time < 1500; time++) {
    const schedule = (kinds[time % kinds.length] as () => Schedule)();
    const anchor = random() < 0.2 ? '2024-02-29' : addDays('2019-01-01', between(0, 3000));
    const recurrence: Recurrence = {
      schedule,
      startDate: anchor,
      endDate: random() < 0.3 ? addDays(anchor, between(0, 1500)) : null,
    };
    const from = addDays(anchor, between(-200, 1600));
    const to = addMonths(from, between(0, 26));
    const walked: string[] = [];
    for (let day = from; day <= to; day = addDays(day, 1)) {
      if (isDue(recurrence, day)) walked.push(day);
    }
    const label = JSON.stringify({ recurrence, from, to });
    expect(occurrencesBetween(recurrence, { from, to }), label).toEqual(walked);
    // Any two halves of a range give the same as the whole.
    const middle = addDays(from, between(0, 60));
    if (middle < to) {
      const halves = [
        ...occurrencesBetween(recurrence, { from, to: middle }),
        ...occurrencesBetween(recurrence, { from: addDays(middle, 1), to }),
      ];
      expect(halves, label).toEqual(walked);
    }
    expect(nextOccurrences(recurrence, from, walked.length), label).toEqual(walked);
  }
}, 60_000);

it('knows weekdays before and after 1970', () => {
  expect(['1969-12-28', '1970-01-01', '2026-12-25', '0001-01-01'].map(weekdayOf)).toEqual([
    0, 4, 5, 1,
  ]);
});
