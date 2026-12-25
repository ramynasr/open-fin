import { vi } from 'vitest';
import type { AccountDetail, AccountList, ListedAccount } from '@/shared/accounts';

export const testId = (number: number) =>
  `01890000-0000-7000-8000-${String(number).padStart(12, '0')}`;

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
  balance: 0,
  trend: [null, 0, 0],
  ...rest,
});

export interface SentRequest {
  method: string;
  path: string;
  body: unknown;
}

type Answer = AccountList | AccountDetail | object | null;

/** Stands in for the server. `answer` gives the body of a success, or a `Response` as it is. */
export function stubServer(answer: (request: SentRequest) => Answer | Response) {
  const sent: SentRequest[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const { pathname, search } = new URL(input, 'http://localhost');
    const request = {
      method: init.method ?? 'GET',
      path: pathname + search,
      body: init.body ? JSON.parse(String(init.body)) : null,
    };
    sent.push(request);
    const result = answer(request);
    if (result instanceof Response) return result;
    return result === null ? new Response(null, { status: 204 }) : Response.json(result);
  });
  return sent;
}

export const refusal = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status });
