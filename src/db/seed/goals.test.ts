import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { listGoals } from '../../server/features/goals/service.ts';
import { createTestDb } from '../../server/lib/testing.ts';
import { addDays } from '../../shared/dates.ts';
import { overdrawn, setAsideBy } from '../../shared/goals.ts';
import { goalEntries, transactions } from '../schema/index.ts';
import { seedBase } from './base.ts';
import { seedGoals } from './goals.ts';
import { randomFor } from './index.ts';

beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => void vi.useRealTimers());

function seedOn(day: string) {
  vi.setSystemTime(new Date(`${day}T12:00:00`));
  const db = createTestDb();
  seedBase({ db, today: day, random: randomFor('base') });
  seedGoals({ db, today: day, random: randomFor('goals') });
  return db;
}
const days: string[] = [];
for (let day = '2027-01-01'; day <= '2027-03-01'; day = addDays(day, 6)) days.push(day);
days.push('2027-01-31', '2027-02-28', '2027-03-31', '2028-02-29');

it.each(days)('shows each way a goal can stand once, on %s', (day) => {
  const { goals } = listGoals(seedOn(day));
  const standing = goals.map(({ name, status, pace }) => [
    ...[name, status, pace && `${pace.state} ${pace.months}`],
  ]);
  expect(standing).toEqual([
    ['Cottage roof', 'active', 'on-track 0'],
    ['Second-hand canoe', 'active', 'behind 3'],
    ['Kitchen table', 'active', 'ahead 2'],
    ['Tent for four', 'active', 'reached 0'],
    ['Piano, one day', 'active', null],
    ['Winter tires', 'completed', null],
    ['Festival weekend', 'archived', null],
  ]);
  for (const goal of goals) expect(goal.accounts[0]?.available).toBeGreaterThan(0);
  expect(goals.find(({ status }) => status === 'archived')?.setAside).toBe(0);
});

it('keeps the rules of entries, and gives every contribution a transfer of its own', () => {
  const db = seedOn('2027-01-10');
  const entries = db.select().from(goalEntries).all();
  for (const own of Map.groupBy(entries, ({ goalId }) => goalId).values()) {
    expect(overdrawn(own)).toBeNull();
  }
  const put = db
    .select()
    .from(goalEntries)
    .innerJoin(transactions, eq(transactions.id, goalEntries.transactionId))
    .all();
  const contributions = entries.filter(({ kind }) => kind === 'contribute');
  expect(put).toHaveLength(contributions.length);
  expect(new Set(put.map((row) => row.transactions.id)).size).toBe(put.length);
  for (const { goal_entries: entry, transactions: transfer } of put) {
    expect([transfer.amount, transfer.date]).toEqual([setAsideBy(entry), entry.date]);
  }
});
