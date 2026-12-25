import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '@/web/app';
import { testReference } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';
import { stubServer } from './testing';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(search: string) {
  const sent = stubServer(({ path }) => {
    if (path === 'reference') return testReference;
    if (path === 'transactions') return { items: [], nextCursor: null };
    return { count: 0, partly: 0, currencies: [] };
  });
  const history = createMemoryHistory({ initialEntries: [`/transactions${search}`] });
  const router = createAppRouter(history);
  render(<App router={router} />);
  return { sent, search: () => router.state.location.search as Record<string, unknown> };
}
const notice = () => screen.queryByText(/part that cannot be read/);

it('says which part of a link it could not read, until that is accepted', async () => {
  const { sent, search } = open('?q=tea&date=2026-03-31..2026-03-01&status=maybe');
  expect((await screen.findByText(/cannot be read/)).textContent).toContain('(date, status)');
  const list = sent.find(({ path }) => path === 'transactions');
  expect(list?.query).toMatchObject({ q: 'tea' });
  expect(list?.query).not.toHaveProperty('date');
  fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
  await waitFor(() => expect(notice()).toBeNull());
  expect(search()).toEqual({ q: 'tea' });
});

it('says no more that a part could not be read once that is put right by hand', async () => {
  const { sent, search } = open('?ignored=date.status&date=2026-03-01..2026-03-31');
  expect((await screen.findByText(/cannot be read/)).textContent).toContain('(status)');
  expect(search()).toEqual({ date: '2026-03-01..2026-03-31', ignored: 'status' });
  expect(sent.find(({ path }) => path === 'transactions')?.query).toMatchObject({
    date: '2026-03-01..2026-03-31',
  });
});

it('says nothing about a link it can read, or about a name that is not of a filter', async () => {
  open('?q=tea&ignored=nonsense');
  await screen.findByText('Nothing matches');
  expect(notice()).toBeNull();
});
