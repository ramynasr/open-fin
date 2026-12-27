import { createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { addPeriods } from '../../../shared/dates.ts';
import type { PlanLinesQuery } from '../../../shared/plan-api.ts';
import { goalsInPlan } from '../../lib/goals.ts';
import { createTestDb } from '../../lib/testing.ts';
import { fillLedger } from '../../lib/testing-ledger.ts';
import { fillPlans } from '../../lib/testing-plans.ts';
import { readPlan, readPlanLines } from './read.ts';

/**
 * What the plan answers on made-up records, against `plan-answers.txt`. That file was written while a plan
 * still read every paid occurrence there is and the purchases for goals twice (#248), so it has to come to
 * the very same now. `vitest -u` writes it again: do so only when the answers are meant to change.
 */
const db = createTestDb();
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  fillLedger(db, 4000);
  fillPlans(db, 12);
});
afterAll(() => void vi.useRealTimers());

/** What the records say, in this order. A field that is added later leaves the answers as they are. */
const fields = [
  ...'currencies currency isEmpty available days perDay earlier income bills goals planned other'.split(
    ' ',
  ),
  ...'total done expected overdue calculated custom rows leftOut count amount'.split(' '),
  ...'key kind name date state isEstimate seriesId occurrenceId transactionId fromGoals'.split(' '),
  ...'toGoals canCount id due contributed released counted categoryId startMonth endMonth'.split(
    ' ',
  ),
  ...'once target usualTarget rollover rolloverIn hasOwnRollover spent left over overlaps'.split(
    ' ',
  ),
  ...'register filter isExact targets overCounted givenBack skipped actual groups estimate'.split(
    ' ',
  ),
  ...'mode average asked months month buffer version settings records since covers'.split(' '),
  ...'missingAfter items nextCursor purchases canBeBill categoryIds accountIds except'.split(' '),
];
const tell = (answer: unknown) =>
  createHash('sha256').update(JSON.stringify(answer, fields)).digest('hex').slice(0, 16);

/** It asks for hundreds of answers, which takes a slow machine a while. */
const patience = 120_000;

it('comes to the same plans, lines and goals as before', { timeout: patience }, async () => {
  const answers: string[] = [];
  for (const on of ['2024-08-09', '2026-05-17']) {
    vi.setSystemTime(new Date(`${on}T12:00:00`));
    for (const ahead of [-12, -7, -3, -1, 0, 1, 2, 12]) {
      const month = addPeriods(on.slice(0, 7), ahead);
      const what = `${month} on ${on}`;
      const plan = readPlan(db, month, on);
      for (const { currency, available, income, bills, goals, planned, other } of plan.currencies) {
        const totals = [income, bills, goals, planned, other].map(({ total }) => total).join(' ');
        answers.push(`${what} | ${currency}: ${totals}, ${available} available`);
      }
      const bought = goalsInPlan(db, month, on);
      const count = bought.reduce((sum, { purchases }) => sum + purchases.length, 0);
      answers.push(
        `${what} | plan: ${tell(plan)}`,
        `${what} | ${count} purchases: ${tell(bought)}`,
      );
      for (const currency of ['CAD', 'USD'] as const) {
        for (const section of ['income', 'bills', 'planned', 'other', 'average'] as const) {
          const asked = { month, currency, section, limit: 40 } satisfies PlanLinesQuery;
          const key = section === 'average' ? { key: addPeriods(on.slice(0, 7), -2) } : {};
          const first = readPlanLines(db, { ...asked, ...key });
          const next = readPlanLines(db, {
            ...asked,
            ...key,
            cursor: first.nextCursor ?? undefined,
          });
          const { amount, count } = first.total;
          const lines = `${count} lines of ${amount}: ${tell([first, next])}`;
          answers.push(`${what} | ${section} in ${currency}, ${lines}`);
        }
      }
    }
  }
  await expect(`${answers.join('\n')}\n`).toMatchFileSnapshot('./plan-answers.txt');
});

it('reads the purchases for goals once, and of what was paid only what its lines name', () => {
  const prepare = vi.spyOn(db.$client, 'prepare');
  readPlan(db, '2026-05', '2026-05-17');
  const queries = prepare.mock.calls.map(([query]) => query);
  prepare.mockRestore();
  expect(queries.filter((query) => query.includes('from "goal_entries" inner join'))).toHaveLength(
    1,
  );
  const [open, paid, ...others] = queries.filter((query) =>
    query.includes('from "recurring_occurrences"'),
  );
  expect(open).toContain('"recurring_occurrences"."due_date" <= ?');
  expect(paid).toContain('"recurring_occurrences"."id" in (select value from json_each(?))');
  expect(others).toEqual([]);
});
