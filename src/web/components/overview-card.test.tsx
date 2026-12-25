import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError, createQueryClient } from '@/web/lib/api';
import { OtherCurrencies, OverviewCard } from './overview-card';

function Card({ queryFn }: { queryFn: () => Promise<string[]> }) {
  const query = useQuery({ queryKey: ['names'], queryFn });
  return (
    <OverviewCard
      title="Names"
      link={{ to: '/accounts' }}
      note={({ length }) => `${length} of them`}
      query={query}
      reserve="min-h-80"
      isEmpty={({ length }) => length === 0}
      empty="No names yet."
    >
      {(names) => names.join(', ')}
    </OverviewCard>
  );
}
function open(queryFn: () => Promise<string[]>) {
  const rootRoute = createRootRoute({ component: () => <Card queryFn={queryFn} /> });
  const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory() });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return screen.findByRole('region', { name: 'Names' });
}
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('shows what was loaded under a title that links to the page', async () => {
  const card = await open(async () => ['Ada', 'Bo']);
  expect(await within(card).findByText('Ada, Bo')).toBeTruthy();
  expect(within(card).getByText('2 of them')).toBeTruthy();
  const title = within(card).getByRole('heading', { level: 2, name: 'Names' });
  expect(within(title).getByRole('link').getAttribute('href')).toBe('/accounts');
});

it('says so while it loads, and keeps its title', async () => {
  const card = await open(() => new Promise(() => {}));
  expect(within(card).getByRole('status').textContent).toBe('Loading Names');
  expect(within(card).getByRole('link', { name: 'Names' })).toBeTruthy();
});

it('says what is missing when there is nothing', async () => {
  const card = await open(async () => []);
  expect(await within(card).findByText('No names yet.')).toBeTruthy();
  expect(within(card).queryByText('0 of them'), 'there is nothing to describe').toBeNull();
});

it('offers to try again after a failure', async () => {
  // The server refused it, so it is not asked again by itself.
  const refused = new ApiError(400, 'validation', 'No');
  const queryFn = vi.fn(async () => ['Ada']).mockRejectedValueOnce(refused);
  const card = await open(queryFn);
  expect((await within(card).findByRole('alert')).textContent).toContain('Names could not load');
  fireEvent.click(within(card).getByRole('button', { name: 'Try again' }));
  expect(await within(card).findByText('Ada')).toBeTruthy();
});

it('says that it failed at once, while it is asked again by itself', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  const queryFn = vi.fn(async () => ['Ada']).mockRejectedValueOnce(new Error('down'));
  const card = await open(queryFn);
  const alert = await within(card).findByRole('alert');
  expect(alert.textContent).toMatch(/Names could not load.*Trying again/);
  expect(within(alert).queryByRole('button'), 'it is at it already').toBeNull();
  expect(queryFn).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(1100));
  expect(within(card).getByText('Ada')).toBeTruthy();
  expect(within(card).queryByRole('alert')).toBeNull();
});

it('says when it takes long, to a screen reader as well', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  const card = await open(() => new Promise(() => {}));
  expect(card.textContent).not.toMatch(/longer than usual/);
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(within(card).getByRole('status').textContent).toMatch(/Names is taking longer than usual/);
  expect(within(card).getByText('This is taking longer than usual.')).toBeTruthy();
});

it('keeps the height it is given only while it loads', async () => {
  let answer: (names: string[]) => void = () => {};
  const card = await open(() => new Promise((resolve) => (answer = resolve)));
  expect(card.className).toContain('min-h-80');
  await act(async () => answer(['Ada']));
  await within(card).findByText('Ada');
  expect(card.className).not.toContain('min-h-80');
});

it('names the other currencies, and says nothing without any', () => {
  const { container, rerender } = render(<OtherCurrencies amounts={[]} />);
  expect(container.textContent).toBe('');
  rerender(<OtherCurrencies amounts={[{ currency: 'USD', amount: 1250 }]} />);
  expect(container.textContent).toMatch(/^Also US\$12\.50 in USD$/);
});
