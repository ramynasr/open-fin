import { type QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { changesHeader } from '@/shared/data';
import { todayHeader } from '@/shared/dates';
import { api, createQueryClient, send } from './api';
import { fetchData, useReplacements } from './data-version';
import { learnToday } from './today';

/** A server whose records are at `state`, and what it was asked for. */
const server = { state: '', day: '2026-04-30', asked: [] as string[] };
let run = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  run += 1;
  Object.assign(server, { state: `${run}.1`, day: '2026-04-30', asked: [] });
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const { pathname } = new URL(input, 'http://localhost');
    let said = server.state;
    if (init?.method === 'POST') {
      server.state += '+';
      said += ` ${server.state}`;
    }
    server.asked.push(pathname);
    const headers = { [changesHeader]: said, [todayHeader]: server.day };
    return Response.json({ status: server.state }, { headers });
  });
});
afterEach(() => {
  cleanup();
  learnToday(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const shown = () => server.asked.filter((path) => path === '/api/health').length;

function Page({ isQuiet }: { isQuiet: boolean }) {
  const { data } = useQuery({
    queryKey: ['health'],
    queryFn: () => send(api.health.$get()),
    ...(isQuiet && { refetchOnWindowFocus: false }),
  });
  return <output>{data?.status}</output>;
}

function App({ client, isQuiet }: { client: QueryClient; isQuiet: boolean }) {
  useReplacements(client);
  return (
    <QueryClientProvider client={client}>
      <Page isQuiet={isQuiet} />
    </QueryClientProvider>
  );
}

/** A page that has loaded, and knows up to which change that is. */
async function open({ isQuiet = false } = {}) {
  const client = createQueryClient();
  const { container } = render(<App client={client} isQuiet={isQuiet} />);
  await waitFor(() => expect(container.textContent).toBe(server.state));
  await comeBack();
  await waitFor(() => expect(client.isFetching()).toBe(0));
  server.asked = [];
  return { client, container };
}

/** What a return to the tab does, and with it a look at the server. */
const comeBack = () =>
  look(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
/** The look at the server that comes by itself. */
const wait = () => look(() => vi.advanceTimersByTime(15_000));

async function look(cause: () => void) {
  const looks = () => server.asked.filter((path) => path.endsWith('/session')).length;
  const before = looks();
  await act(async () => {
    cause();
    await vi.waitFor(() => expect(looks()).toBeGreaterThan(before));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

it('asks for nothing again on a return to the tab when nothing changed', async () => {
  await open();
  await comeBack();
  await comeBack();
  expect(shown()).toBe(0);
});

it('shows what changed elsewhere, once', async () => {
  const { container } = await open();
  server.state = `${run}.2`;
  await comeBack();
  await waitFor(() => expect(container.textContent).toBe(`${run}.2`));
  await comeBack();
  expect(shown()).toBe(1);
});

it('looks by itself while the page is open', async () => {
  const { container } = await open();
  await wait();
  expect(shown()).toBe(0);
  server.state = `${run}.2`;
  await wait();
  await waitFor(() => expect(container.textContent).toBe(`${run}.2`));
});

it('asks for everything again when another day begins', async () => {
  await open();
  server.day = '2026-05-01';
  await comeBack();
  expect(shown()).toBe(1);
  await comeBack();
  expect(shown()).toBe(1);
});

it('leaves it to a change made here what to ask for, until the page is opened again', async () => {
  const { client } = await open();
  await act(() => fetchData('/api/tags', { method: 'POST' }));
  expect(shown()).toBe(0);
  expect(client.getQueryState(['health'])?.isInvalidated).toBe(true);
  await comeBack();
  expect(shown(), 'a return shows what the change left out').toBe(1);
  await comeBack();
  expect(shown()).toBe(1);
});

it('does not take a change made elsewhere for part of its own', async () => {
  const { container } = await open();
  server.state = `${run}.2`;
  await act(() => fetchData('/api/tags', { method: 'POST' }));
  await comeBack();
  await waitFor(() => expect(container.textContent).toBe(`${run}.2+`));
});

it('looks again after an answer from before a change that is known by now', async () => {
  await open();
  const old = server.state;
  await act(() => fetchData('/api/tags', { method: 'POST' }));
  await comeBack();
  const now = server.state;
  server.state = old;
  server.asked = [];
  await act(() => fetchData('/api/tags'));
  server.state = now;
  await wait();
  expect(shown()).toBe(1);
});

it('leaves alone a query that is not to be asked again by itself', async () => {
  await open({ isQuiet: true });
  server.state = `${run}.2`;
  await comeBack();
  expect(shown()).toBe(0);
});
