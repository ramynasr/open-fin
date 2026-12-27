import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from '@tanstack/react-router';
import { fireEvent, render } from '@testing-library/react';
import { type ReactNode, useState } from 'react';
import { afterAll, onTestFinished, vi } from 'vitest';
import { dataVersionHeader } from '@/shared/data';
import type { LedgerLine } from '@/shared/ledger';
import type { AccountRef, CategoryRef, Reference } from '@/shared/reference';
import { fetchData, recordsNow } from './data-version';
import { referenceQueryOptions } from './reference';
import { searchParams } from './search-params';
import { learnToday } from './today';

interface HeldProps<T> {
  initial: T;
  /** Told about every change, before the field gets it back. */
  onChange: (value: T) => void;
  children: (value: T, onChange: (value: T) => void) => ReactNode;
}

/** For tests: keeps the value of the field inside it, like a form does. */
export function Held<T>({ initial, onChange, children }: HeldProps<T>) {
  const [value, setValue] = useState(initial);
  return children(value, (next) => {
    onChange(next);
    setValue(next);
  });
}

/**
 * Until the test is over, the browser is in 1 May 2026 already and the server, which decides, still in
 * 30 April. Everything that goes by the browser is then a day and a month off.
 */
export function browserAhead() {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 4, 1, 9) });
  learnToday('2026-04-30');
  onTestFinished(() => {
    vi.useRealTimers();
    learnToday(null);
  });
}

/**
 * For a test file that shows messages: call it once, at the top. A message that closes is removed 200 ms
 * later, which must not be after the page is gone. Nothing in the document tells, as `cleanup` takes the
 * message out and leaves the timer.
 */
export const letMessagesGo = () =>
  afterAll(() => new Promise((resolve) => setTimeout(resolve, 300)));

/**
 * Has the stubbed server refuse a change that is meant for other records than it has, as the real one
 * does. Call it once the page is there. `restore` puts others in place, and `changed` has what was
 * changed in those. With `restoreWhileReading` that happens once the next answer from this path has begun
 * and before it is read to its end, and the page learns of it by then.
 */
export async function withRestore() {
  const answer = fetch;
  // Those that the page knows from the test before, or it would take these for restored ones.
  let records = recordsNow().headers[dataVersionHeader] ?? 'records';
  let isRestored = false;
  const changed: string[] = [];
  let slowPath: string | null = null;
  const restore = () => {
    isRestored = true;
    records = `${records}, restored`;
  };
  /** The same answer, with the restore in the middle of it. */
  async function interrupt(response: Response): Promise<Response> {
    slowPath = null;
    const text = await response.text();
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          restore();
          await fetchData('/api/health');
          if (text) controller.enqueue(new TextEncoder().encode(text));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const type = response.headers.get('content-type');
    return new Response(body, { headers: type ? { 'content-type': type } : {} });
  }
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const { method = 'GET' } = init;
    const { pathname } = new URL(input, 'http://localhost');
    const meant = new Headers(init.headers).get(dataVersionHeader);
    const say = (response: Response) => {
      // One that a test gives another is of when it was asked.
      if (!response.headers.has(dataVersionHeader)) {
        response.headers.set(dataVersionHeader, records);
      }
      return response;
    };
    if (pathname === '/api/health') return say(Response.json({}));
    if (method !== 'GET') {
      if (meant && meant !== records) {
        const error = { code: 'data_replaced', message: 'Other records were restored' };
        return say(Response.json({ error }, { status: 409 }));
      }
      if (isRestored) changed.push(`${method} ${pathname}`);
    }
    const response = await answer(input, init);
    return say(pathname === slowPath ? await interrupt(response) : response);
  });
  // So that the page knows which it shows.
  await fetchData('/api/health');
  return {
    changed,
    restore,
    restoreWhileReading(path: string) {
      slowPath = path;
    },
  };
}

/** An id that is easy to recognise when a test fails. */
export const testId = (number: number) =>
  `01890000-0000-7000-8000-${String(number).padStart(12, '0')}`;

const account = (id: number, name: string, rest: Partial<AccountRef> = {}): AccountRef => ({
  id: testId(id),
  name,
  kind: 'cash',
  type: 'chequing',
  currency: 'CAD',
  closed: false,
  hidden: false,
  sortOrder: id,
  ...rest,
});
const category = (
  id: number,
  name: string,
  parent: number | null,
  rest: Partial<CategoryRef> = {},
): CategoryRef => ({
  id: testId(id),
  name,
  parentId: parent === null ? null : testId(parent),
  kind: 'expense',
  colour: 'green',
  icon: null,
  hidden: false,
  systemKey: null,
  ...rest,
});

/** Accounts 1 to 9, categories 10 to 29, tags 30 to 39, payees from 40. */
export const testReference: Reference = {
  defaultCurrency: 'CAD',
  accounts: [
    account(1, 'Everyday'),
    account(2, 'Old savings', { type: 'savings', closed: true }),
    account(3, 'Travel card', { kind: 'credit', type: 'credit_card', currency: 'USD' }),
  ],
  categories: [
    category(10, 'Food', null),
    category(11, 'Groceries', 10),
    category(18, 'Bakeries', 11),
    category(12, 'Crêperies', 10),
    category(13, 'Car', null),
    category(14, 'Fuel', 13),
    category(15, 'Winter', 13, { hidden: true }),
    category(16, 'Pay', null, { kind: 'income' }),
    category(17, 'Transfers', null, { kind: 'transfer', systemKey: 'transfer' }),
  ],
  tags: [
    { id: testId(30), name: 'Cottage', colour: 'teal' },
    { id: testId(31), name: 'Work', colour: null },
  ],
  payees: [
    { id: testId(40), name: 'Harbour Bakery', usageCount: 12, defaultCategoryId: testId(11) },
    { id: testId(41), name: 'Northside Fuel', usageCount: 1, defaultCategoryId: null },
  ],
};

let lines = 0;
/** A line of the ledger from account 1 in the category that `path` ends in. Positive is money in. */
export function testLine(
  date: string,
  amount: number,
  path: string[],
  rest: Partial<LedgerLine> = {},
): LedgerLine {
  lines += 1;
  const id = testId(1000 + lines);
  const side = amount < 0 ? 'expense' : 'income';
  return {
    ...{
      id,
      transactionId: id,
      parentId: null,
      accountId: testId(1),
      currency: 'CAD',
      date,
      amount,
    },
    ...{ payeeId: testId(40), payeeName: 'Harbour Bakery', originalDescription: null, notes: null },
    ...{ categoryId: path.at(-1) ?? null, rootCategoryId: path[0] ?? null, categoryPath: path },
    ...{ kind: side, countsAs: side, tagIds: [], status: 'cleared', reviewed: true, flag: null },
    ...{ recurringOccurrenceId: null, planSection: null, inPlan: true, inReports: true },
    ...rest,
  };
}

/** Renders with an address for each link, which leads nowhere: open the app itself to follow one. */
export function renderWithLinks(children: ReactNode, client: QueryClient) {
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory(),
    ...searchParams,
  });
  return render(children, {
    wrapper: ({ children }) => (
      <RouterContextProvider router={router as never}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </RouterContextProvider>
    ),
  });
}

/** The same with the reference data already there, so that nothing is requested. */
export function renderWithReference(children: ReactNode, client = new QueryClient()) {
  client.setQueryData(referenceQueryOptions.queryKey, testReference);
  return renderWithLinks(children, client);
}

/** Types into a field whose list opens on typing. `fireEvent.change` looks like browser autofill. */
export function typeInto(field: HTMLElement, text: string) {
  const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value') ?? {};
  set?.call(field, text);
  fireEvent(field, new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
}

/**
 * How many items of long arrays `work` goes through, to show that it takes as long for a long list as
 * for a short one. Arrays of up to 1,000 items do not count.
 */
export function itemsWalked(work: () => void): number {
  type Method = (this: unknown[], ...given: unknown[]) => unknown;
  const all = Array.prototype as unknown as Record<string, Method>;
  const withVisits = [
    'every',
    'filter',
    'find',
    'findIndex',
    'flatMap',
    'forEach',
    'map',
    'reduce',
    'some',
  ];
  const inOneGo = ['includes', 'indexOf', 'slice'];
  const before = [...withVisits, ...inOneGo].map((name) => [name, all[name] as Method] as const);
  let count = 0;
  for (const [name, method] of before) {
    all[name] = function (...given) {
      if (this.length <= 1000) return method.apply(this, given);
      const [visit, ...rest] = given;
      if (typeof visit !== 'function') {
        count += this.length;
        return method.apply(this, given);
      }
      const counted = (...item: unknown[]) => {
        count += 1;
        return visit(...item);
      };
      return method.apply(this, [counted, ...rest]);
    };
  }
  try {
    work();
  } finally {
    for (const [name, method] of before) all[name] = method;
  }
  return count;
}
