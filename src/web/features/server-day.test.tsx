import { act, cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { openPage, refusal } from '@/web/features/records/testing';
import { browserAhead, testId } from '@/web/lib/testing';
import { learnToday } from '@/web/lib/today';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** What a page asks a server for that has no figures for it, which it asks for all the same. */
function askedBy(page: string) {
  const asked: string[] = [];
  openPage(page, ({ path, query }) => {
    asked.push(query.size > 0 ? `${path}?${query}` : path);
    return refusal(400, 'down', 'Down');
  });
  return (path: string) => asked.filter((each) => each.split('?')[0] === path);
}

const category = testId(11);
it.each([
  { page: '/', path: '/api/plan' },
  { page: '/', path: '/api/spending' },
  { page: '/', path: '/api/reports' },
  { page: '/', path: '/api/net-worth' },
  { page: '/', path: '/api/trackers' },
  { page: '/plan', path: '/api/plan' },
  { page: '/spending', path: '/api/spending' },
  { page: '/reports', path: '/api/reports' },
  { page: '/reports/print', path: '/api/reports' },
  { page: '/transactions/print', path: '/api/transactions' },
  { page: '/reports?currency=CAD', path: '/api/reports/lines' },
  { page: '/reports/summary', path: '/api/reports/summary' },
  { page: `/reports/category/${category}`, path: '/api/reports/detail' },
  { page: '/net-worth', path: '/api/net-worth' },
  { page: '/trackers', path: '/api/trackers' },
  { page: `/trackers/${testId(50)}`, path: `/api/trackers/${testId(50)}` },
])('asks for $path once a day on $page, by the day of the server', async ({ page, path }) => {
  browserAhead();
  const asked = askedBy(page);
  await waitFor(() => expect(asked(path)).toHaveLength(1));
  // It is long past midnight in the browser. Only now is it at the server.
  act(() => learnToday('2026-05-01'));
  await waitFor(() => expect(asked(path)).toHaveLength(2));
});

it('looks ahead from the day of the server before any answer says which day it is', async () => {
  browserAhead();
  const asked = askedBy('/recurring');
  const path = '/api/recurring/occurrences';
  await waitFor(() => expect(asked(path)).toHaveLength(1));
  expect(asked(path)).toEqual([`${path}?settledFrom=2026-03-31&to=2026-05-30`]);
});

it.each([
  { page: '/spending', month: 'April 2026', later: 'May 2026' },
  { page: '/reports/summary', month: 'March 2026', later: 'April 2026' },
])(
  'starts $page in the month that goes with the day of the server',
  async ({ page, month, later }) => {
    browserAhead();
    askedBy(page);
    await screen.findByRole('alert');
    expect(document.body.textContent).toContain(month);
    expect(document.body.textContent).not.toContain(later);
  },
);
