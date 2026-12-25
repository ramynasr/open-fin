import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Goal } from '@/shared/goals';
import { renderWithReference, testId } from '@/web/lib/testing';
import { refusal, stubServer } from '../accounts/testing';
import { GoalsCard } from './goals-card';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const goal = (number: number, changes: Partial<Goal> = {}) => ({
  ...{ id: testId(number), name: `Goal ${number}`, currency: 'CAD', status: 'active' },
  ...{ saved: 20_000, targetAmount: 60_000, pace: { state: 'behind', months: 2 } },
  ...changes,
});

function open(answer: () => object) {
  stubServer(answer);
  const router = createRouter({
    routeTree: createRootRoute({ component: GoalsCard }),
    history: createMemoryHistory(),
  });
  // The app's own router is the registered type.
  renderWithReference(<RouterProvider router={router as never} />);
}

it('shows the first active goals, and says how many more there are', async () => {
  const goals = [1, 2, 3, 4, 5, 6].map((number) => goal(number));
  open(() => ({ goals: [goal(9, { status: 'completed' }), ...goals] }));
  const first = await screen.findByRole('progressbar', { name: 'Goal 1' });
  expect(first.getAttribute('aria-valuetext')).toBe('$200.00 of $600.00');
  expect(screen.getAllByRole('progressbar')).toHaveLength(4);
  expect(screen.queryByText('Goal 9')).toBeNull();
  expect(screen.getAllByText('2 months behind')).toHaveLength(4);
  expect(screen.getByRole('link', { name: 'See 2 more' }).getAttribute('href')).toBe('/goals');
});

it('says so when there is no active goal, or when it cannot load', async () => {
  let fails = true;
  open(() => (fails ? refusal(422, 'broken', 'No luck') : { goals: [] }));
  expect((await screen.findByRole('alert')).textContent).toContain('Your goals could not load.');
  fails = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('You are not saving for anything right now.')).toBeTruthy();
});
