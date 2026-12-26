import { vi } from 'vitest';
import type { ListedAccount } from '@/shared/accounts';
import { testId } from '@/web/lib/testing';

export const testAccount = (
  number: number,
  name: string,
  rest: Partial<ListedAccount> = {},
): ListedAccount => ({
  id: testId(number),
  name,
  type: 'chequing',
  kind: 'cash',
  institution: null,
  currency: 'CAD',
  creditLimit: null,
  interestRateBps: null,
  openingBalance: null,
  openingDate: null,
  excludeFromPlan: false,
  excludeFromReports: false,
  excludeFromNetWorth: false,
  closed: false,
  hidden: false,
  transactionCount: 0,
  recurring: [],
  goals: [],
  refunds: { expected: 0, received: 0 },
  balance: 0,
  imported: null,
  setAside: 0,
  available: rest.balance ?? 0,
  trend: [null, 0, 0],
  ...rest,
});

export interface SentRequest {
  method: string;
  path: string;
  body: unknown;
}

type Answer = Response | object | null;

/** Stands in for the server. `answer` gives the body of a success, or a `Response` as it is. */
export function stubServer(answer: (request: SentRequest) => Answer | Promise<Answer>) {
  const sent: SentRequest[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const { pathname, search } = new URL(input, 'http://localhost');
    // The frame of the page asks on its own, for the bell and whether one can sign out.
    if (pathname === '/api/notifications/unread') return Response.json({ count: 0 });
    if (pathname === '/api/access') return Response.json({ hasPassword: false, signedIn: true });
    const request = {
      method: init.method ?? 'GET',
      path: pathname + search,
      body: init.body ? JSON.parse(String(init.body)) : null,
    };
    sent.push(request);
    const result = await answer(request);
    if (result instanceof Response) return result;
    return result === null ? new Response(null, { status: 204 }) : Response.json(result);
  });
  return sent;
}

export const refusal = (status: number, code: string, message: string, details?: object) =>
  Response.json({ error: { code, message, details } }, { status });
