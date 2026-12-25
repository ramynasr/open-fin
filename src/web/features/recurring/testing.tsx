import type { Occurrence, Series } from '@/shared/recurring';
import { testId } from '@/web/lib/testing';

/** A monthly rent of the account "Everyday". Its number is its id, from 200. */
export const testSeries = (number: number, rest: Partial<Series> = {}): Series => ({
  id: testId(number),
  name: 'Rent',
  kind: 'bill',
  payeeId: testId(40),
  payeeName: 'Harbour Bakery',
  amount: -120_000,
  currency: 'CAD',
  accountId: testId(1),
  toAccountId: null,
  categoryId: testId(10),
  schedule: { every: 'month', interval: 1, days: [1] },
  startDate: '2026-01-01',
  endDate: null,
  matchMode: 'auto',
  excludeFromPlan: false,
  excludeFromReports: false,
  notes: null,
  ended: false,
  problem: null,
  next: null,
  overdueCount: 0,
  yearly: -1_440_000,
  ...rest,
});

/** One date of `testSeries(200)`, open unless it is given a transaction. */
export const testOccurrence = (
  number: number,
  dueDate: string,
  rest: Partial<Occurrence> = {},
): Occurrence => ({
  id: testId(number),
  seriesId: testId(200),
  name: 'Rent',
  kind: 'bill',
  accountId: testId(1),
  toAccountId: null,
  categoryId: testId(10),
  currency: 'CAD',
  status: rest.transaction ? 'paid' : 'open',
  scheduledDate: dueDate,
  dueDate,
  expected: rest.amount ?? -120_000,
  amount: -120_000,
  overdue: false,
  edited: false,
  afterEnd: false,
  accountClosed: false,
  excludeFromPlan: false,
  excludeFromReports: false,
  notes: null,
  transaction: null,
  ...rest,
});
