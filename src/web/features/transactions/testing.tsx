import { vi } from 'vitest';
import type { SavedFilter } from '@/shared/saved-filters';
import type { TransactionPart, TransactionRow } from '@/shared/transactions';
import { testId, testReference } from '@/web/lib/testing';

/** A row of the register. Its number is its id, from 100 to stay clear of the reference data. */
export const testRow = (number: number, rest: Partial<TransactionRow> = {}): TransactionRow => {
  const amount = rest.amount ?? -1250;
  return {
    id: testId(number),
    accountId: testId(1),
    currency: 'CAD',
    date: '2026-03-09',
    amount,
    matchedAmount: amount,
    matchedPartIds: null,
    payeeId: testId(40),
    payeeName: 'Harbour Bakery',
    originalDescription: null,
    categoryId: testId(11),
    notes: null,
    tagIds: [],
    status: 'cleared',
    reviewed: true,
    flag: null,
    excludeFromPlan: false,
    excludeFromReports: false,
    derivedExclusions: [],
    recurringOccurrenceId: null,
    files: 0,
    transfer: null,
    parts: [],
    balance: null,
    ...rest,
  };
};

/** A part of a split. Its number is its id. */
export const testPart = (number: number, rest: Partial<TransactionPart> = {}): TransactionPart => ({
  id: testId(number),
  amount: -100,
  categoryId: null,
  notes: null,
  tagIds: [],
  excludeFromPlan: false,
  excludeFromReports: false,
  derivedExclusions: [],
  transfer: null,
  ...rest,
});

export interface SentRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  signal?: AbortSignal | null;
}

/** A split of 9.00 into groceries, 6.00, and fuel, 3.00, of which a filter found the first. */
export const partlyFound = (number: number): Partial<TransactionRow> => ({
  amount: -900,
  matchedAmount: -600,
  matchedPartIds: [testId(number + 1)],
  categoryId: null,
  parts: [
    testPart(number + 1, { amount: -600, categoryId: testId(11) }),
    testPart(number + 2, { amount: -300, categoryId: testId(14) }),
  ],
});

/**
 * Stands in for the server and keeps what it was sent, apart from requests for the reference data
 * and the rules, of which there are none. An answer of null is a 204, and a promise that never
 * settles is a slow network. The saved filters are those in `saved`, which a test can change.
 */
export function stubServer(
  answer: (request: SentRequest) => object | null,
  saved: SavedFilter[] = [],
) {
  const sent: SentRequest[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(input, 'http://localhost');
    if (pathname === '/api/reference') return Response.json(testReference);
    if (pathname === '/api/transactions/saved' && !init.body) return Response.json(saved);
    if (pathname === '/api/rules/offer') return Response.json(null);
    if (pathname === '/api/attachments' && !init.body) return Response.json([]);
    const request = {
      method: init.method ?? 'GET',
      path: pathname.replace('/api/', ''),
      query: Object.fromEntries(searchParams),
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      signal: init.signal,
    };
    sent.push(request);
    const result = await answer(request);
    if (result instanceof Response) return result;
    return result === null ? new Response(null, { status: 204 }) : Response.json(result);
  });
  return sent;
}

export const refusal = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status });
