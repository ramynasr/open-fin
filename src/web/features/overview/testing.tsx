import { QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import { expect, vi } from 'vitest';
import { PrivacyProvider } from '@/web/components/money';
import { createQueryClient } from '@/web/lib/api';
import { searchParams } from '@/web/lib/search-params';
import { CardBoundary } from './card-boundary';
import { overviewCards } from './registry';

/** An amount of money as it is shown, on an axis too. No card has one while amounts are hidden. */
export const anyAmount = /\d[\d,]*\.\d{2}|\$\s?\d/;

/**
 * For the test of a card: draws the one with this id as the overview does, and gives it back. Answer
 * its request with `stubServer`. `isHidden` draws it with amounts hidden.
 */
export async function openCard(id: string, { isHidden = false } = {}): Promise<HTMLElement> {
  const entry = overviewCards.find((card) => card.id === id);
  if (!entry) throw new Error(`No card ${id}`);
  // Nothing has a size in the test DOM, and a chart without one draws no axis.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
  const rootRoute = createRootRoute({ component: () => <CardBoundary {...entry} /> });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory(),
    ...searchParams,
  });
  render(
    <PrivacyProvider hidden={isHidden}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>
    </PrivacyProvider>,
  );
  return screen.findByRole('region', { name: entry.title });
}

/** The same, once it has loaded. */
export async function loadCard(id: string, options?: { isHidden?: boolean }): Promise<HTMLElement> {
  const card = await openCard(id, options);
  await waitFor(() => expect(within(card).queryByRole('status')).toBeNull());
  return card;
}
