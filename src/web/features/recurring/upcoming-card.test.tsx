import { cleanup, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Upcoming, UpcomingOccurrence } from '@/shared/recurring';
import { anyAmount, loadCard } from '@/web/features/overview/testing';
import { testId } from '@/web/lib/testing';
import { stubServer } from '../accounts/testing';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const due = (number: number, dueDate: string, rest: Partial<UpcomingOccurrence> = {}) => ({
  ...{ id: testId(number), seriesId: testId(200), name: 'Rent', dueDate, currency: 'CAD' as const },
  ...{ amount: -120_000, overdue: false, isEstimate: false, ...rest },
});
// Not the day of this machine: the server says which day it is.
const serve = (first: UpcomingOccurrence[], count = first.length) =>
  stubServer((): Upcoming => ({ today: '2028-02-29', count, first }));
const some = [
  due(210, '2028-02-27', { overdue: true }),
  due(211, '2028-02-29', { name: 'Heating', amount: -9800, isEstimate: true }),
  due(212, '2028-03-01', { name: 'Side work', amount: 50_000, currency: 'USD' }),
];

it('shows what is overdue and what comes next, each in its own currency', async () => {
  const sent = serve(some, 5);
  const card = await loadCard('upcoming');
  expect(
    within(card)
      .getAllByRole('listitem')
      .map(({ textContent }) => textContent),
  ).toEqual([
    'RentFeb 27, 2028, 2 days late-$1,200.00',
    'HeatingFeb 29, 2028, today-$98.00Estimate',
    'Side workMar 1, 2028, tomorrowUS$500.00',
  ]);
  const more = within(card).getByRole('link', { name: 'and 2 more' });
  expect(more.getAttribute('href')).toBe('/recurring');
  expect(sent.map(({ path }) => path)).toEqual(['/api/recurring/upcoming']);
});

it('says when nothing is due', async () => {
  serve([]);
  expect((await loadCard('upcoming')).textContent).toContain(
    'Nothing is overdue or due in the next 14 days.',
  );
});

it('keeps hidden amounts hidden', async () => {
  serve(some);
  const card = await loadCard('upcoming', { isHidden: true });
  expect(card.textContent).toContain('Heating');
  expect(card.textContent).not.toMatch(anyAmount);
});
