import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { listGoals } from '../../server/features/goals/service.ts';
import { createTestDb } from '../../server/lib/testing.ts';
import { addDays, today } from '../../shared/dates.ts';
import { overdrawn } from '../../shared/goals.ts';
import { goalEntries } from '../schema/index.ts';
import { seedBase } from './base.ts';
import { seedGoals } from './goals.ts';
import { randomFor } from './index.ts';

it('has goals that keep the rules: no more set aside than there is, and nothing before its day', () => {
  const db = createTestDb();
  seedBase({ db, today: today(), random: randomFor('base') });
  seedGoals({ db, today: today(), random: randomFor('goals') });
  const { goals } = listGoals(db);
  expect(goals.map(({ name, status, setAside }) => [name, status, setAside])).toEqual([
    ['Cottage roof', 'active', 480_000],
    ['Second-hand canoe', 'active', 60_000],
    ['Winter tires', 'completed', 0],
  ]);
  for (const goal of goals) {
    expect(goal.accounts[0]?.available).toBeGreaterThan(0);
  }
  const entries = db.select().from(goalEntries).all();
  for (const own of Map.groupBy(entries, ({ goalId }) => goalId).values()) {
    expect(overdrawn(own)).toBeNull();
  }
});

it('has a transfer to go with every contribution, on whichever day of the month it is made', () => {
  for (let day = '2027-01-01'; day <= '2027-02-01'; day = addDays(day, 5)) {
    const db = createTestDb();
    seedBase({ db, today: day, random: randomFor('base') });
    seedGoals({ db, today: day, random: randomFor('goals') });
    const put = db.select().from(goalEntries).where(eq(goalEntries.kind, 'contribute')).all();
    expect(
      put.filter(({ transactionId }) => !transactionId),
      day,
    ).toEqual([]);
  }
});
