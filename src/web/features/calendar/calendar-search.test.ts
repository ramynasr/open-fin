import { expect, it } from 'vitest';
import { monthToShow } from './calendar-search';

it('turns to the month of a day only when the weeks on the page do not have it', () => {
  const search = { month: '2026-02', day: '2026-03-01' };
  expect(monthToShow(search, 'sunday')).toBe('2026-03');
  expect(monthToShow(search, 'monday')).toBe('2026-02');
  expect(monthToShow({ ...search, day: undefined }, 'monday')).toBe('2026-02');
});
