import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Occurrence } from '@/shared/recurring';
import { createQueryClient } from '@/web/lib/api';
import { renderWithReference } from '@/web/lib/testing';
import { stubServer } from '../accounts/testing';
import { testOccurrence } from './testing';
import { UpcomingCard } from './upcoming-card';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2028-02-29T12:00:00') });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function show(occurrences: Occurrence[]) {
  const sent = stubServer(() => ({ horizon: '2029-03-29', occurrences }));
  const router = createRouter({
    routeTree: createRootRoute({ component: UpcomingCard }),
    history: createMemoryHistory(),
  });
  renderWithReference(<RouterProvider router={router as never} />, createQueryClient());
  return sent;
}

it('shows what is overdue and due in two weeks, and how much more there is', async () => {
  const sent = show([
    testOccurrence(210, '2028-02-27', { overdue: true }),
    ...Array.from({ length: 7 }, (_, day) => testOccurrence(211 + day, `2028-03-0${day + 1}`)),
  ]);
  const items = await screen.findAllByRole('listitem');
  expect(items).toHaveLength(6);
  expect(items[0]?.textContent).toBe('RentFeb 27, 2028, 2 days late-$1,200.00');
  expect(items[1]?.textContent).toBe('RentMar 1, 2028, tomorrow-$1,200.00');
  expect(screen.getByText('And 2 more')).toBeTruthy();
  expect(sent.map(({ path }) => path)).toEqual([
    '/api/recurring/occurrences?status=open&to=2028-03-14',
  ]);
});

it('says when nothing is due', async () => {
  show([]);
  await screen.findByText('Nothing is due in the next 14 days.');
});
