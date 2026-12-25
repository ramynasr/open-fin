import type { DetectedSeries, Occurrence, Series } from '@/shared/recurring';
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

/** Music for 11.99 a month that no series is about. */
export const testDetected = (rest: Partial<DetectedSeries> = {}): DetectedSeries => ({
  key: `${testId(41)}:${testId(1)}:out:-1199`,
  payeeName: 'Humming Walnut',
  kind: 'subscription',
  amount: -1199,
  currency: 'CAD',
  accountId: testId(1),
  categoryId: testId(10),
  schedule: { every: 'month', interval: 1, days: [11] },
  startDate: '2025-07-11',
  matchMode: 'auto',
  excludeFromPlan: false,
  excludeFromReports: false,
  count: 8,
  lastDate: '2026-02-11',
  nextDate: '2026-03-11',
  ...rest,
});
