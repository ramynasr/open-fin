import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readPlan } from '../../server/features/plan/read.ts';
import { createTestDb } from '../../server/lib/testing.ts';
import { addPeriods, periodOf } from '../../shared/dates.ts';
import { seedBase } from './base.ts';
import { seedGoals } from './goals.ts';
import { randomFor } from './index.ts';
import { seedPlan } from './plan.ts';
import { seedRecurring } from './recurring.ts';

beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => void vi.useRealTimers());

function seedOn(day: string) {
  vi.setSystemTime(new Date(`${day}T12:00:00`));
  const db = createTestDb();
  const modules = { base: seedBase, recurring: seedRecurring, goals: seedGoals, plan: seedPlan };
  for (const [name, run] of Object.entries(modules))
    run({ db, today: day, random: randomFor(name) });
  return db;
}

const days = ['2026-12-25', '2027-01-01', '2027-01-31', '2027-02-28', '2028-02-29'];
it.each(days)('shows all five sections, on %s', (day) => {
  const db = seedOn(day);
  const month = periodOf(day, 'month');
  for (const shown of [-1, 0, 1].map((offset) => addPeriods(month, offset))) {
    const [plan] = readPlan(db, shown).currencies;
    if (!plan) throw new Error('There always is a plan');
    const { currency, income, bills, goals, planned, other, available } = plan;
    expect(currency).toBe('CAD');
    const totals = [income, bills, goals, planned].map(({ total }) => total);
    for (const total of totals) expect(total, shown).toBeGreaterThan(0);
    expect(available).toBe(income.total - bills.total - goals.total - planned.total - other.total);
    // On the first day of a month nothing else may have been bought yet.
    if (shown !== month) expect(other.total, shown).toBeGreaterThan(0);
    expect(planned.rows.some(({ rollover, rolloverIn }) => rollover && rolloverIn !== 0)).toBe(
      true,
    );
  }
  const [next] = readPlan(db, addPeriods(month, 1)).currencies;
  expect(next?.other.estimate?.average?.months).toHaveLength(6);
  expect(next?.planned.rows.map(({ name }) => name)).not.toContain('New boots');
});
