import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, type Database } from '../../db/client.ts';
import {
  type DraftTransaction,
  dailyNames,
  emit,
  registerListener,
  startDailyTimer,
} from './hooks.ts';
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

/** Registers a listener for this test only. */
const listen: typeof registerListener = (event, listener, options) => {
  const remove = registerListener(event, listener, options);
  cleanups.push(remove);
  return remove;
};
const silenceErrors = () => vi.spyOn(console, 'error').mockImplementation(() => {});
const minutes = (count: number) => vi.advanceTimersByTimeAsync(count * 60_000);

const draft: DraftTransaction = {
  accountId: 'a',
  date: '2026-03-10',
  amount: -450,
  originalDescription: 'CORNER GROCER 0042',
  payeeName: 'CORNER GROCER 0042',
  status: 'cleared',
  tagIds: [],
};

it('runs listeners one after another by phase, whatever order they registered in', async () => {
  const seen: string[] = [];
  listen('import.normalise', () => void seen.push('rules'), { name: 'rules', phase: 'rules' });
  listen(
    'import.normalise',
    async ({ drafts }) => {
      await Promise.resolve();
      for (const row of drafts) row.payeeName = 'Corner Grocer';
      seen.push('clean up');
    },
    { name: 'clean-up', phase: 'normalise' },
  );
  const drafts = [{ ...draft }];
  await emit('import.normalise', { db, drafts });
  expect(seen).toEqual(['clean up', 'rules']);
  expect(drafts[0]?.payeeName).toBe('Corner Grocer');
});

it('stops calling a listener once it is removed', async () => {
  const listener = vi.fn();
  listen('transactions.changed', listener, { name: 'a', phase: 'match' })();
  await emit('transactions.changed', { db, transactionIds: [], source: 'manual' });
  expect(listener).not.toHaveBeenCalled();
});

it('removes only its own listener, however often it is told to stop', async () => {
  const listener = vi.fn();
  const stop = listen('transactions.changed', () => {}, { name: 'a', phase: 'match' });
  listen('transactions.changed', listener, { name: 'b', phase: 'match' });
  stop();
  stop();
  await emit('transactions.changed', { db, transactionIds: [], source: 'manual' });
  expect(listener).toHaveBeenCalledOnce();
});

it('refuses two listeners with one name, because daily work is tracked by name', () => {
  listen('daily', () => {}, { name: 'a', phase: 'notify' });
  expect(() => listen('daily', () => {}, { name: 'a', phase: 'fetch' })).toThrow(/"a"/);
});

it('logs a listener that fails after a change was saved, and runs the rest', async () => {
  const log = silenceErrors();
  const listener = vi.fn();
  const fail = () => {
    throw new Error('broken');
  };
  listen('transactions.changed', fail, { name: 'a', phase: 'match' });
  listen('transactions.changed', listener, { name: 'b', phase: 'notify' });
  await emit('transactions.changed', { db, transactionIds: ['t'], source: 'manual' });
  expect(listener).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledOnce();
});

it('lets a failure stop an import, because nothing has been saved yet', async () => {
  const fail = () => {
    throw new Error('broken');
  };
  listen('import.normalise', fail, { name: 'a', phase: 'rules' });
  await expect(emit('import.normalise', { db, drafts: [] })).rejects.toThrow('broken');
});

it('has a type that refuses a field the event does not have, also from a spread', async () => {
  const listener = vi.fn();
  listen('transactions.changed', listener, { name: 'a', phase: 'notify' });
  const known = { db, transactionIds: ['t'], source: 'manual' } as const;
  await emit('transactions.changed', { ...known, transactionIds: ['t'], newIds: ['t'] });
  // @ts-expect-error: such a field would do nothing, and nobody would notice.
  await emit('transactions.changed', { ...known, transactionIds: ['t'], isNew: true });
  const more = { ...known, transactionIds: ['t'], isNew: true };
  // @ts-expect-error: the same.
  await emit('transactions.changed', { ...more, newIds: ['t'] });
  expect(listener).toHaveBeenCalledTimes(3);
});

describe('the daily timer', () => {
  it('says what work there is, for the end-to-end tests that wait for it', () => {
    const before = dailyNames();
    const remove = listen('daily', () => {}, { name: 'a', phase: 'fetch' });
    expect(dailyNames().toSorted()).toEqual([...before, 'a'].toSorted());
    remove();
    expect(dailyNames()).toEqual(before);
  });

  const start = () => {
    const stop = startDailyTimer((work) => work(db));
    cleanups.push(stop);
    return stop;
  };
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(2026, 2, 10, 22, 30) });
  });

  it('runs each listener once per day, across restarts', async () => {
    const dates: string[] = [];
    listen('daily', ({ date }) => void dates.push(date), { name: 'a', phase: 'notify' });
    const stop = start();
    await minutes(60);
    expect(dates).toEqual(['2026-03-10']);
    await minutes(60);
    expect(dates).toEqual(['2026-03-10', '2026-03-11']);
    stop();
    start();
    await minutes(1);
    expect(dates).toHaveLength(2);
  });

  it('tries a failed listener again an hour later, and only that one', async () => {
    silenceErrors();
    const flaky = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    const steady = vi.fn();
    listen('daily', flaky, { name: 'flaky', phase: 'fetch' });
    listen('daily', steady, { name: 'steady', phase: 'notify' });
    start();
    await minutes(1);
    expect([flaky.mock.calls.length, steady.mock.calls.length]).toEqual([1, 1]);
    await minutes(60);
    expect([flaky.mock.calls.length, steady.mock.calls.length]).toEqual([2, 1]);
  });

  it('runs a listener again when the server stopped before it finished', async () => {
    const listener = vi.fn().mockReturnValueOnce(new Promise(() => {}));
    listen('daily', listener, { name: 'slow', phase: 'fetch' });
    const stop = start();
    await minutes(5);
    expect(listener).toHaveBeenCalledOnce();
    stop();
    start();
    await minutes(1);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('gives up on a listener that never finishes, and tries it again later', async () => {
    const log = silenceErrors();
    const stuck = vi.fn().mockReturnValueOnce(new Promise(() => {}));
    const next = vi.fn();
    listen('daily', stuck, { name: 'stuck', phase: 'fetch' });
    listen('daily', next, { name: 'next', phase: 'notify' });
    start();
    await minutes(30);
    expect(next).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledOnce();
    await minutes(30);
    expect([stuck.mock.calls.length, next.mock.calls.length]).toEqual([2, 1]);
  });

  it('survives a database that cannot be read', async () => {
    const log = silenceErrors();
    listen('daily', () => {}, { name: 'a', phase: 'fetch' });
    closeDatabase(db);
    start();
    await minutes(60);
    expect(log).toHaveBeenCalledTimes(2);
  });
});
