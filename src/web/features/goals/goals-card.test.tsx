import { cleanup, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Goal } from '@/shared/goals';
import { testId } from '@/web/lib/testing';
import { stubServer } from '../accounts/testing';
import { anyAmount, loadCard } from '../overview/testing';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const goal = (number: number, changes: Partial<Goal> = {}) => ({
  ...{ id: testId(number), name: `Goal ${number}`, currency: 'CAD', status: 'active' },
  ...{ saved: 20_000, targetAmount: 60_000, pace: { state: 'behind', months: 2 } },
  ...changes,
});
const barsIn = (card: HTMLElement) =>
  within(card)
    .queryAllByRole('progressbar')
    .map((bar) => [bar.getAttribute('aria-label'), bar.getAttribute('aria-valuetext')]);

it('shows the first active goals, each in its own currency, and leads to every one', async () => {
  stubServer(() => ({
    goals: [
      goal(9, { status: 'completed' }),
      ...[goal(1), goal(2, { currency: 'USD', pace: null }), goal(8, { status: 'archived' })],
      ...[goal(3), goal(4), goal(5), goal(6)],
    ],
  }));
  const card = await loadCard('goals');
  const [first, second, ...rest] = barsIn(card);
  expect(first).toEqual(['Goal 1', '$200.00 of $600.00']);
  expect(second).toEqual(['Goal 2', 'US$200.00 of US$600.00']);
  expect(rest.map(([name]) => name)).toEqual(['Goal 3', 'Goal 4']);
  expect(within(card).getAllByText('2 months behind')).toHaveLength(3);
  const links = within(card).getAllByRole('link');
  expect(links.slice(1).map((link) => link.getAttribute('href'))).toEqual([
    ...[1, 2, 3, 4].map((number) => `/goals/${testId(number)}`),
    '/goals',
  ]);
  expect(links.at(-1)?.textContent).toBe('All 6 active goals');
});

it('says so when there is no active goal', async () => {
  stubServer(() => ({ goals: [goal(1, { status: 'completed' })] }));
  const card = await loadCard('goals');
  expect(card.textContent).toContain('You are not saving for anything right now.');
  expect(within(card).getByRole('link', { name: 'Add a goal' }).getAttribute('href')).toBe(
    '/goals',
  );
  expect(barsIn(card)).toEqual([]);
});

it('hides every amount when amounts are hidden', async () => {
  stubServer(() => ({ goals: [goal(1)] }));
  const card = await loadCard('goals', { isHidden: true });
  expect(barsIn(card)).toHaveLength(1);
  const [, text] = barsIn(card)[0] ?? [];
  expect(`${card.textContent} ${text}`).not.toMatch(anyAmount);
});
