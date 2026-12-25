import { expect, it } from 'vitest';
import type { Schedule } from '@/shared/recurrence';
import {
  formatDays,
  formatYearDays,
  moveStart,
  parseDays,
  parseYearDays,
  toDraft,
  toSchedule,
} from './schedule-draft';
import { describeDistance, describeSchedule } from './schedule-text';

const cases: [Schedule, string][] = [
  [{ every: 'once' }, 'Once, on Mar 9, 2026'],
  [{ every: 'day', interval: 1 }, 'Every day'],
  [{ every: 'day', interval: 10 }, 'Every 10 days'],
  [{ every: 'week', interval: 1 }, 'Every week on Monday'],
  [{ every: 'week', interval: 2, weekdays: [0, 5] }, 'Every 2 weeks on Friday and Sunday'],
  [{ every: 'month', interval: 1, days: [1] }, 'Every month on the 1st'],
  [{ every: 'month', interval: 3, days: [2, 23] }, 'Every 3 months on the 2nd and 23rd'],
  [
    { every: 'month', interval: 1, days: [31] },
    'Every month on the 31st, or the last day of a shorter month',
  ],
  [
    { every: 'month', interval: 1, weekday: 2, nths: [-1, 1, 3] },
    'Every month on the 1st, 3rd and last Tuesday',
  ],
  [
    { every: 'month', interval: 1, weekday: 5, nths: [5] },
    'Every month on the 5th Friday, skipping months without a 5th',
  ],
  [{ every: 'year', interval: 1 }, 'Every year on March 9'],
  [{ every: 'dates', dates: ['01-15', '07-15'] }, 'Every year on January 15 and July 15'],
];

it.each(cases)('says %j in words, and edits it without a loss', (schedule, words) => {
  expect(describeSchedule(schedule, '2026-03-09')).toBe(words);
  const expected =
    schedule.every === 'week' && !schedule.weekdays ? { ...schedule, weekdays: [1] } : schedule;
  expect(toSchedule(toDraft(schedule, '2026-03-09'))).toEqual(expected);
});

it('says what happens to 29 February', () => {
  const words = 'Every year on February 29, or February 28 when there is no 29th';
  expect(describeSchedule({ every: 'year', interval: 1 }, '2028-02-29')).toBe(words);
  expect(describeSchedule({ every: 'dates', dates: ['02-29'] }, '2026-01-01')).toBe(words);
});

it('has no schedule while something is missing', () => {
  const draft = toDraft({ every: 'month', interval: 1, days: [1] }, '2026-03-09');
  expect(toSchedule({ ...draft, days: null })).toBeNull();
  expect(toSchedule({ ...draft, interval: null })).toBeNull();
  expect(toSchedule({ ...draft, interval: 500 })).toBeNull();
  expect(toSchedule({ ...draft, monthBy: 'weekday', nths: [] })).toBeNull();
  expect(toSchedule({ ...draft, every: 'week', weekdays: [] })).toBeNull();
  // What the other kinds need does not matter.
  expect(toSchedule({ ...draft, every: 'once', days: null })).toEqual({ every: 'once' });
});

it('moves with the first date only what still follows from it', () => {
  const draft = toDraft({ every: 'month', interval: 1, days: [1, 15] }, '2026-03-09');
  expect(moveStart(draft, '2026-01-31')).toEqual({
    ...draft,
    start: '2026-01-31',
    weekdays: [6],
    weekday: 6,
    nths: [-1],
    dates: ['01-31'],
  });
  expect(moveStart({ ...draft, days: [9] }, '2026-01-31').days).toEqual([31]);
});

it('reads days of the month and of the year', () => {
  expect(parseDays('15, 1st and 15')).toEqual([1, 15]);
  expect(parseDays('Last')).toEqual([31]);
  for (const text of ['0', '32', '1,', 'x', '1.5']) expect(parseDays(text)).toBeNull();
  expect(formatDays([1, 15])).toBe('1, 15');
  expect(parseYearDays('15 jul, Jan 15 and feb 29')).toEqual(['01-15', '02-29', '07-15']);
  for (const text of ['15', 'today', 'feb 30', 'jan 1,']) expect(parseYearDays(text)).toBeNull();
  expect(parseYearDays(formatYearDays(['01-15', '02-29']))).toEqual(['01-15', '02-29']);
});

it('says how far away a day is', () => {
  const from = (date: string) => describeDistance(date, '2026-03-08');
  // The clocks change on 8 March.
  expect(['2026-03-08', '2026-03-09', '2026-03-13'].map(from)).toEqual([
    'today',
    'tomorrow',
    'in 5 days',
  ]);
  expect(['2026-03-07', '2026-02-28'].map(from)).toEqual(['1 day late', '8 days late']);
});
