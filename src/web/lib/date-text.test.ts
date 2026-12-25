import { expect, it } from 'vitest';
import type { DateRangeSpec } from '@/shared/dates';
import { describeRange, parseDate, rangePresets } from './date-text';

it.each([
  ['2026-03-09', '2026-03-09'],
  [' 2026/3/9 ', '2026-03-09'],
  ['20260309', '2026-03-09'],
  ['Mar 9', '2026-03-09'],
  ['9 march 2025', '2025-03-09'],
  ['Sept. 9, 2025', '2025-09-09'],
  ['today', '2026-05-17'],
  ['Yesterday', '2026-05-16'],
])('reads the date %s', (text, date) => {
  expect(parseDate(text, '2026-05-17')).toBe(date);
});

it.each(['', '2026-02-30', '03/04/2026', '9', 'ma 9', 'Mar 2026', 'Marble 9', 'soon'])(
  'does not guess at %s',
  (text) => {
    expect(parseDate(text, '2026-05-17')).toBeNull();
  },
);

it('names every preset the reports need', () => {
  expect(rangePresets.map(({ label }) => label)).toEqual([
    'Month to date',
    'Quarter to date',
    'Year to date',
    'Last month',
    'Last quarter',
    'Last year',
    'Recent 2 months',
    'Recent 3 months',
    'Recent 6 months',
    'Recent 12 months',
    'All time',
  ]);
});

it.each<[string, DateRangeSpec]>([
  ['Last quarter', { kind: 'last-full', count: 1, unit: 'quarter' }],
  ['Last 4 full quarters', { kind: 'last-full', count: 4, unit: 'quarter' }],
  ['Recent 3 years', { kind: 'recent', count: 3, unit: 'year' }],
  ['Since Mar 9, 2026', { kind: 'since', from: '2026-03-09' }],
  ['Dec 30, 2025 to Jan 2, 2026', { kind: 'fixed', from: '2025-12-30', to: '2026-01-02' }],
  ['Mar 9, 2026', { kind: 'fixed', from: '2026-03-09', to: '2026-03-09' }],
])('describes %s', (text, spec) => {
  expect(describeRange(spec)).toBe(text);
});
