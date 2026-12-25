import { QueryClient, QueryClientProvider, useSuspenseQuery } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useLoaderData,
} from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAppRouter } from '@/web/router';

beforeEach(() => {
  // React and the router report the error they caught.
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function failsOnce() {
  return vi.fn(async () => 'Loaded').mockRejectedValueOnce(new Error('server down'));
}

function open(options: { loader?: () => Promise<string>; component: () => ReactNode }) {
  const root = createRootRoute();
  const page = createRoute({ getParentRoute: () => root, path: '/', ...options });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory(),
    defaultErrorComponent: createAppRouter().options.defaultErrorComponent,
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

async function retry() {
  expect((await screen.findByRole('alert')).textContent).toContain('This page could not load');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Loaded')).toBeTruthy();
}

it('runs a failed loader again', async () => {
  const loader = failsOnce();
  open({ loader, component: () => <p>{useLoaderData({ strict: false })}</p> });
  await retry();
  expect(loader).toHaveBeenCalledTimes(2);
});

it('runs a failed query again', async () => {
  const queryFn = failsOnce();
  open({
    component: () => <p>{useSuspenseQuery({ queryKey: ['test'], queryFn, retry: false }).data}</p>,
  });
  await retry();
  expect(queryFn).toHaveBeenCalledTimes(2);
});
