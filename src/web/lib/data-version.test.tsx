import {
  type QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changesHeader, dataVersionHeader } from '@/shared/data';
import { todayHeader } from '@/shared/dates';
import { Toaster } from '@/web/components/ui/sonner';
import { accessQuery } from '@/web/features/access/api';
import { replacedQuery } from '@/web/features/data/queries';
import { api, createQueryClient, send } from './api';
import { fetchData, recordsNow, useReplacements } from './data-version';
import { letMessagesGo } from './testing';
import { learnToday } from './today';

/** A server whose records are at `state`, and what it was asked for. */
const server = {
  state: '',
  day: '2026-04-30',
  asked: [] as string[],
  /** What the records in an answer wait for, once its headers are on their way. */
  body: Promise.resolve(),
  /** Which set of records it has. A server that does not say so refuses nothing. */
  records: null as string | null,
  /** What an answer waits for that is about to be sent. */
  gate: Promise.resolve(),
  /** For which records each change was meant. */
  meant: [] as (string | null)[],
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
    records: null,
    gate: Promise.resolve(),
    meant: [],
  });
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const { pathname } = new URL(input, 'http://localhost');
    const { records, gate } = server;
    const ownRecords: Record<string, string> = records ? { [dataVersionHeader]: records } : {};
    if (init?.method === 'POST') {
      const meant = new Headers(init.headers).get(dataVersionHeader);
      server.meant.push(meant);
      if (records && meant && meant !== records) {
        const error = { code: 'data_replaced', message: 'Refused by the server' };
        return Response.json({ error }, { status: 409, headers: ownRecords });
      }
    }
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
      ...ownRecords,
    };
    const { state, body } = server;
    // An answer is never there at once.
    await new Promise((resolve) => setTimeout(resolve));
    await gate;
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

letMessagesGo();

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

describe('when other records take the place of those shown', () => {
  /** A page that shows the records `one`, beside the messages. */
  async function openOne() {
    server.records = `${run}.one`;
    // Those of the test before are still known.
    await fetchData('/api/health');
    const { client } = await open(
      <>
        <Page />
        <Toaster />
      </>,
    );
    server.meant = [];
    return client;
  }
  async function replace() {
    server.records = `${run}.two`;
    await comeBack();
    await screen.findByText(/were just restored/);
  }
  const post = (init?: RequestInit) => fetchData('/api/tags', { method: 'POST', ...init });

  it('sends the rest of an operation for the records it began with', async () => {
    await openOne();
    const records = recordsNow();
    expect((await post(records)).ok).toBe(true);
    await replace();
    expect((await post(records)).status).toBe(409);
    expect((await post()).ok, 'what begins now is meant for those that are there').toBe(true);
    expect(server.meant).toEqual([`${run}.one`, `${run}.one`, `${run}.two`]);
  });

  it('takes an answer from the records of before for a refusal', async () => {
    await openOne();
    const gate = Promise.withResolvers<void>();
    server.gate = gate.promise;
    const [change, look] = [post(), fetchData('/api/health')];
    server.gate = Promise.resolve();
    await replace();
    gate.resolve();
    for (const late of await Promise.all([change, look])) {
      expect(late.status).toBe(409);
      expect(await late.json()).toMatchObject({ error: { code: 'data_replaced' } });
    }
  });

  it('takes a change that got no answer for a refusal as well, as it must not be sent again', async () => {
    await openOne();
    const answer = fetch;
    const gate = Promise.withResolvers<Response>();
    vi.stubGlobal('fetch', () => gate.promise);
    const lost = [post(), post()];
    vi.stubGlobal('fetch', answer);
    await replace();
    gate.reject(new TypeError('Failed to fetch'));
    for (const one of lost) expect((await one).status).toBe(409);
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    await expect(post(), 'one of now can be tried again').rejects.toThrow('Failed to fetch');
  });

  it('leaves a request that was cancelled as cancelled', async () => {
    await openOne();
    const answer = fetch;
    const gate = Promise.withResolvers<Response>();
    vi.stubGlobal('fetch', () => gate.promise);
    const cancel = new AbortController();
    const cancelled = fetchData('/api/health', { signal: cancel.signal });
    vi.stubGlobal('fetch', answer);
    await replace();
    cancel.abort();
    gate.reject(cancel.signal.reason);
    await expect(cancelled).rejects.toBe(cancel.signal.reason);
  });

  it('does not let an operation go on that looks something up in the new ones', async () => {
    await openOne();
    const records = recordsNow();
    server.records = `${run}.two`;
    await act(async () => {
      expect((await fetchData('/api/health', records)).status).toBe(409);
    });
  });

  it('takes the answer that brings them', async () => {
    await openOne();
    const gate = Promise.withResolvers<void>();
    server.gate = gate.promise;
    // Nothing is refused that was asked before, and answered by the new ones.
    server.records = `${run}.two`;
    const first = fetchData('/api/health');
    await act(async () => {
      gate.resolve();
      expect((await first).ok).toBe(true);
    });
    expect(await screen.findByText(/were just restored/)).toBeTruthy();
  });

  it('sends no change that still waits for one before it', async () => {
    const client = await openOne();
    const change = () => {
      const scope = { id: 'edits' };
      const mutationFn = () => post().then(() => {});
      void client.getMutationCache().build(client, { scope, mutationFn }).execute(undefined);
    };
    await act(async () => {
      change();
      change();
      // The first is answered by the new ones.
      server.records = `${run}.two`;
    });
    await screen.findByText(/were just restored/);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(server.meant).toEqual([`${run}.one`]);
  });

  it('removes the messages with a button, and leaves the others', async () => {
    await openOne();
    const onClick = vi.fn();
    act(() => {
      // Neither goes by itself.
      const duration = Number.POSITIVE_INFINITY;
      toast('Rent is deleted', { duration, action: { label: 'Undo', onClick } });
      toast('Pay is not saved', { duration });
    });
    const undo = await screen.findByRole('button', { name: 'Undo' });
    await replace();
    // At once, although the message still fades out.
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(screen.getByText('Rent is deleted')).toBeTruthy();
    fireEvent.click(undo);
    expect(onClick).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('Rent is deleted')).toBeNull());
    expect(screen.getByText('Pay is not saved')).toBeTruthy();
  });
});
