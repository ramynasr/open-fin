import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { todayHeader } from '@/shared/dates';
import { fetchData } from './data-version';
import { learnToday, today, useToday } from './today';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 4, 1, 9) });
});
afterEach(() => {
  cleanup();
  learnToday(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Each request waits until it is answered with a day, or without one. */
function serve() {
  const waiting: ((response: Response) => void)[] = [];
  vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => waiting.push(resolve)));
  return (index: number, day?: string) =>
    waiting[index]?.(new Response('{}', { headers: day ? { [todayHeader]: day } : {} }));
}
const Day = () => <output>{useToday()}</output>;

it('is the day of the browser until the server has said what day it is', async () => {
  const answer = serve();
  const { container } = render(<Day />);
  expect(container.textContent).toBe('2026-05-01');
  const request = fetchData('/api/health');
  answer(0, '2026-04-30');
  await act(() => request);
  expect(container.textContent).toBe('2026-04-30');
  expect(today()).toBe('2026-04-30');
});

it('moves on when the server does, and stays when an answer does not say', async () => {
  const answer = serve();
  const { container } = render(<Day />);
  for (const [index, day, shown] of [
    [0, '2026-04-30', '2026-04-30'],
    [1, undefined, '2026-04-30'],
    [2, '2026-05-01', '2026-05-01'],
  ] as const) {
    const request = fetchData('/api/health');
    answer(index, day);
    await act(() => request);
    expect(container.textContent).toBe(shown);
  }
});

it('does not go back to the day before for an answer that took over midnight', async () => {
  const answer = serve();
  const requests = [0, 1, 2].map(() => fetchData('/api/health'));
  answer(0, '2026-04-30');
  await requests[0];
  const late = fetchData('/api/health');
  const next = fetchData('/api/health');
  answer(4, '2026-05-01');
  await next;
  answer(3, '2026-04-30');
  await late;
  expect(today()).toBe('2026-05-01');
});
