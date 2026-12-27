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
 * the test `answersBell`. `reference` can hold back the accounts, categories and tags, or refuse them.
 */
export function openPage(
  path: string,
  answer: (request: SentRequest & { query: URLSearchParams }) => unknown,
  history = createMemoryHistory({ initialEntries: [path] }),
  { answersBell = false, reference = (): unknown => testReference } = {},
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
    if (pathname === '/api/notifications/unread' && !answersBell)
      return Response.json({ count: 0 });
    const isReference = pathname === '/api/reference';
    const result = (await (isReference ? reference() : answer({ ...request, query }))) ?? null;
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

/** A server with a long list: 200 rows and one more page after them, whose refresh can be held up. */
export function serveLongList(itemOf: (number: number) => unknown, rest: object = {}) {
  /** The cursor of each request, null for the first page. */
  const asked: (string | null)[] = [];
  let isHeld = Promise.resolve();
  let release = () => {};
  return {
    asked,
    async answer(query: URLSearchParams) {
      const cursor = query.get('cursor');
      asked.push(cursor);
      await isHeld;
      const items = Array.from({ length: 200 }, (_, index) => itemOf(1000 + index));
      return cursor
        ? { ...rest, items: [itemOf(2000)], nextCursor: null }
        : { ...rest, items, nextCursor: 'next' };
    },
    /** Comes back to the page, which asks for its first rows again. They wait for `finish`. */
    async startRefresh() {
      isHeld = new Promise((resolve) => {
        release = resolve;
      });
      fireEvent(window, new Event('visibilitychange'));
      await waitFor(() => expect(asked).toEqual([null, null]));
    },
    finish: () => release(),
  };
}

/** Scrolls a `DataTable` to its last row. */
export function scrollToEnd(grid: HTMLElement) {
  const frame = grid.parentElement as HTMLElement;
  frame.scrollTop = 200 * 100;
  fireEvent.scroll(frame);
}
