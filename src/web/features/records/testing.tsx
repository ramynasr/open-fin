import { createMemoryHistory } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, vi } from 'vitest';
import type { Usage } from '@/shared/records';
import { App } from '@/web/app';
import { testReference } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';

interface SentRequest {
  method: string;
  path: string;
  body: unknown;
}

/**
 * Opens a page of the app on a stand-in for the server. `answer` gives a body, or a `Response`. Give
 * a `history` to go to other pages from there. The bell, which every page has, gets its own answer unless
 * the test `answersBell`.
 */
export function openPage(
  path: string,
  answer: (request: SentRequest & { query: URLSearchParams }) => unknown,
  history = createMemoryHistory({ initialEntries: [path] }),
  { answersBell = false } = {},
) {
  // happy-dom does no layout, and a table draws nothing in a box without height.
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(2000);
  vi.stubGlobal('scrollTo', () => {});
  const changes: SentRequest[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const { pathname, searchParams: query } = new URL(input, 'http://localhost');
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : (init.body ?? null);
    const request = { method: init.method ?? 'GET', path: pathname, body };
    if (request.method !== 'GET') changes.push(request);
    if (pathname === '/api/reference') return Response.json(testReference);
    if (pathname === '/api/notifications/unread' && !answersBell)
      return Response.json({ count: 0 });
    const result = (await answer({ ...request, query })) ?? null;
    if (result instanceof Response) return result;
    return result === null ? new Response(null, { status: 204 }) : Response.json(result);
  });
  render(<App router={createAppRouter(history)} />);
  /** What was sent to change something. */
  return changes;
}

export const refusal = (status: number, code: string, message: string, details?: object) =>
  Response.json({ error: { code, message, details } }, { status });

export const unused: Usage = {
  ...{ transactions: 0, inBin: 0, payees: 0, rules: 0, trackers: 0, planned: 0 },
  ...{ recurring: 0, refunds: 0, savedFilters: 0, savedReports: 0, notifications: 0 },
};

export async function act(name: string, action: string) {
  fireEvent.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
  const item = await screen.findByRole('menuitem', { name: action });
  await waitFor(() => expect(item.getAttribute('aria-disabled')).not.toBe('true'));
  fireEvent.click(item);
}
export async function choose(picker: RegExp, option: RegExp) {
  fireEvent.click(await screen.findByRole('combobox', { name: picker }));
  fireEvent.click(await screen.findByRole('option', { name: option }));
}
export const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
