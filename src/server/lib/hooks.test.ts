import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Database } from '../../db/client.ts';
import { type DraftTransaction, emit, registerListener, startDailyTimer } from './hooks.ts';
import { createTestDb } from './testing.ts';

let db: Database;
const cleanups: (() => void)[] = [];
beforeEach(() => {
  db = createTestDb();
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const listen: typeof registerListener = (event, listener) => {
  const remove = registerListener(event, listener);
  cleanups.push(remove);
  return remove;
};

const draft: DraftTransaction = {
  accountId: 'a',
  date: '2026-03-10',
  amount: -450,
  originalDescription: 'CORNER GROCER 0042',
  payeeName: 'CORNER GROCER 0042',
  status: 'cleared',
  tagIds: [],
};

it('runs listeners one after another, in the order they registered', async () => {
  const seen: string[] = [];
  listen('import.normalise', async ({ drafts }) => {
    await Promise.resolve();
    for (const row of drafts) row.payeeName = 'Corner Grocer';
  });
  listen('import.normalise', ({ drafts }) => {
    seen.push(...drafts.map((row) => row.payeeName ?? ''));
  });
  await emit('import.normalise', { db, drafts: [{ ...draft }] });
  expect(seen).toEqual(['Corner Grocer']);
});

it('stops calling a listener once it is removed', async () => {
  const listener = vi.fn();
  listen('daily', listener)();
  await emit('daily', { db, date: '2026-03-10' });
  expect(listener).not.toHaveBeenCalled();
});

it('logs a listener that fails after a change was saved, and runs the rest', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const listener = vi.fn();
  listen('transactions.changed', () => {
    throw new Error('broken');
  });
  listen('transactions.changed', listener);
  await emit('transactions.changed', { db, transactionIds: ['t'], source: 'manual' });
  expect(listener).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledOnce();
});

it('lets a failure stop an import, because nothing has been saved yet', async () => {
  listen('import.normalise', () => {
    throw new Error('broken');
  });
  await expect(emit('import.normalise', { db, drafts: [] })).rejects.toThrow('broken');
});

it('runs the daily work once per day, across restarts', async () => {
  vi.useFakeTimers({ now: new Date(2026, 2, 10, 22, 30) });
  const dates: string[] = [];
  listen('daily', ({ date }) => {
    dates.push(date);
  });
  const stop = startDailyTimer(db);
  await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
  expect(dates).toEqual(['2026-03-10']);
  await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
  expect(dates).toEqual(['2026-03-10', '2026-03-11']);
  stop();

  cleanups.push(startDailyTimer(db));
  await vi.advanceTimersByTimeAsync(0);
  expect(dates).toHaveLength(2);
});
