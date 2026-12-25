import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAppRouter } from '@/web/router';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('loads the page again when "Try again" is pressed', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {}); // React reports the caught error.
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const loader = vi.fn(async () => 'Loaded').mockRejectedValueOnce(new Error('server down'));
  const root = createRootRoute();
  const page = createRoute({
    getParentRoute: () => root,
    path: '/',
    loader,
    component: () => <p>{page.useLoaderData()}</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory(),
    defaultErrorComponent: createAppRouter().options.defaultErrorComponent,
  });
  render(<RouterProvider router={router as never} />);

  expect((await screen.findByRole('alert')).textContent).toContain('This page could not load');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Loaded')).toBeTruthy();
  expect(loader).toHaveBeenCalledTimes(2);
});
