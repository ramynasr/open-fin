import {
  type QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { changesHeader } from '@/shared/data';
import { todayHeader } from '@/shared/dates';
import { accessQuery } from '@/web/features/access/api';
import { replacedQuery } from '@/web/features/data/queries';
import { api, createQueryClient, send } from './api';
import { fetchData, useReplacements } from './data-version';
import { learnToday } from './today';

/** A server whose records are at `state`, and what it was asked for. */
const server = {
  state: '',
  day: '2026-04-30',
  asked: [] as string[],
  /** What the records in an answer wait for, once its headers are on their way. */
  body: Promise.resolve(),
};
let run = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  run += 1;
  Object.assign(server, {
    state: `${run}.1`,
    day: '2026-04-30',
    asked: [],
    body: Promise.resolve(),
  });
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const { pathname } = new URL(input, 'http://localhost');
    let said = server.state;
    if (init?.method === 'POST') {
      server.state += '+';
      said += ` ${server.state}`;
    }
    server.asked.push(pathname);
    const headers = {
      'content-type': 'application/json',
      [changesHeader]: said,
      [todayHeader]: server.day,
    };
    const { state, body } = server;
    // An answer is never there at once.
    await new Promise((resolve) => setTimeout(resolve));
    const later = new ReadableStream<Uint8Array>({
      async start(controller) {
        await body;
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ status: state })));
        controller.close();
      },
    });
    return new Response(later, { headers });
  });
});
afterEach(() => {
  cleanup();
  learnToday(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const shown = () => server.asked.filter((path) => path === '/api/health').length;

/** Holds back the records of every answer from now on, until it is called. */
function holdBodies(): () => void {
  const { promise, resolve } = Promise.withResolvers<void>();
  server.body = promise;
  return () => {
    server.body = Promise.resolve();
    resolve();
  };
}

const health = () => send(api.health.$get());

function Page({ name = 'health', isQuiet }: { name?: string; isQuiet?: boolean }) {
  const { data } = useQuery({
    queryKey: [name],
    queryFn: health,
    ...(isQuiet && { refetchOnWindowFocus: false }),
  });
  return <output aria-label={name}>{data?.status}</output>;
}
const textOf = (name = 'health') => screen.getByLabelText(name).textContent;

function List() {
  const { data, fetchNextPage } = useInfiniteQuery({
    queryKey: ['health'],
    queryFn: health,
    initialPageParam: 0,
    getNextPageParam: (_, pages) => pages.length,
  });
  return (
    <>
      <output aria-label="health">{data?.pages.map(({ status }) => status).join(' ')}</output>
      <button type="button" onClick={() => void fetchNextPage()}>
        More
      </button>
    </>
  );
}

/** A page that also shows what is in files beside the database. */
function Others() {
  useQuery(accessQuery);
  useQuery(replacedQuery);
  return <Page />;
}

function App({ client, children }: { client: QueryClient; children: ReactNode }) {
  useReplacements(client);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** A page that has loaded, and knows up to which change that is. */
async function open(page: ReactNode = <Page />) {
  const client = createQueryClient();
  const { container, rerender } = render(<App client={client}>{page}</App>);
  await waitFor(() => expect(container.textContent).toContain(server.state));
  await comeBack();
  await waitFor(() => expect(client.isFetching()).toBe(0));
  server.asked = [];
  const show = (next: ReactNode) => rerender(<App client={client}>{next}</App>);
  return { client, container, show };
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
    await new Promise((resolve) => setTimeout(resolve, 20));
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
  await open(<Page isQuiet />);
  server.state = `${run}.2`;
  await comeBack();
  expect(shown()).toBe(0);
});

it('does not keep the old pages of a list that was loading its next one', async () => {
  await open(<List />);
  const release = holdBodies();
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  await waitFor(() => expect(shown()).toBe(1));
  server.state = `${run}.2`;
  await wait();
  await act(async () => release());
  await waitFor(() => expect(textOf()).toBe(`${run}.2`));
});

it('looks again after a first answer that was on its way as something changed', async () => {
  const { show } = await open();
  const release = holdBodies();
  show(<Page name="second" />);
  await waitFor(() => expect(shown()).toBe(1));
  server.state = `${run}.2`;
  await wait();
  await act(async () => release());
  await waitFor(() => expect(textOf('second')).toBe(`${run}.1`));
  await wait();
  await waitFor(() => expect(textOf('second')).toBe(`${run}.2`));
  server.asked = [];
  await wait();
  expect(shown()).toBe(0);
});

it('looks again after an answer that was on its way as something was changed here', async () => {
  const { client } = await open();
  const release = holdBodies();
  void client.refetchQueries();
  await waitFor(() => expect(shown()).toBe(1));
  await act(() => fetchData('/api/tags', { method: 'POST' }));
  await act(async () => release());
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(textOf()).toBe(`${run}.1`);
  await wait();
  await waitFor(() => expect(textOf()).toBe(`${run}.1+`));
});

it('takes back nothing that is shown already and still being saved', async () => {
  const { client } = await open();
  const saved = Promise.withResolvers<void>();
  const change = client.getMutationCache().build(client, {
    mutationFn: () => saved.promise,
    onMutate: () => void client.setQueryData(['health'], { status: 'ticked' }),
  });
  void change.execute(undefined);
  await waitFor(() => expect(textOf()).toBe('ticked'));
  server.state = `${run}.2`;
  await wait();
  expect(textOf()).toBe('ticked');
  await act(async () => saved.resolve());
  await wait();
  await waitFor(() => expect(textOf()).toBe(`${run}.2`));
});

it('asks again for what is five minutes old', async () => {
  await open();
  vi.setSystemTime(Date.now() + 4.5 * 60_000);
  await comeBack();
  expect(shown()).toBe(0);
  vi.setSystemTime(Date.now() + 60_000);
  await comeBack();
  expect(shown()).toBe(1);
});

it('asks each time for what is not one of the records', async () => {
  await open(<Others />);
  await comeBack();
  expect(server.asked.toSorted()).toEqual([
    '/api/access',
    '/api/access/session',
    '/api/data/replaced',
  ]);
});
