import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { listSavedReports } from '../../server/features/reports/saved.ts';
import { readReport } from '../../server/features/reports/service.ts';
import { listSavedFilters } from '../../server/features/transactions/saved.ts';
import { testApp } from '../../server/lib/testing.ts';
import { filterToParams } from '../../shared/filters.ts';
import type { TransactionTotals } from '../../shared/transactions.ts';
import { categories } from '../schema/index.ts';
import { seedBase } from './base.ts';
import { randomFor } from './index.ts';
import { seedSaved } from './saved.ts';

beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => void vi.useRealTimers());

const days = ['2026-12-25', '2027-01-01', '2027-02-28', '2028-02-29'];
it.each(days)('has the same report and filter, with something in them, on %s', async (day) => {
  vi.setSystemTime(new Date(`${day}T12:00:00`));
  const { app, db } = testApp();
  for (const [name, run] of Object.entries({ base: seedBase, saved: seedSaved })) {
    run({ db, today: day, random: randomFor(name) });
  }
  const names = new Map(
    db
      .select()
      .from(categories)
      .all()
      .map(({ id, name }) => [id, name]),
  );

  const [report, ...otherReports] = listSavedReports(db);
  if (!report?.config) throw new Error('The report cannot be read');
  expect(otherReports).toEqual([]);
  const { filter, view, compare, ...config } = report.config;
  expect([report.name, report.pinned, view, compare]).toEqual([
    'Eating out, month by month',
    true,
    'matrix',
    undefined,
  ]);
  expect(config).toEqual({
    type: 'spending',
    by: 'payee',
    level: 1,
    bucket: 'month',
    refunds: 'net',
  });
  expect(filter.categoryIds?.map((id) => names.get(id))).toEqual(['Dining', 'Coffee and treats']);
  expect(filter.dates).toEqual({ kind: 'recent', count: 6, unit: 'month' });
  const { currencies, periods } = readReport(db, config, filter);
  expect(periods).toHaveLength(6);
  expect(currencies[0]?.groups.length).toBeGreaterThan(1);

  const [saved, ...otherFilters] = listSavedFilters(db);
  if (!saved?.filter) throw new Error('The filter cannot be read');
  expect(otherFilters).toEqual([]);
  expect(saved).toMatchObject({
    name: 'Larger purchases',
    pinned: false,
    filter: {
      kinds: ['expense'],
      direction: 'out',
      minAmount: 20_000,
      dates: { kind: 'recent', count: 3, unit: 'month' },
    },
  });
  const params = new URLSearchParams(filterToParams(saved.filter) as Record<string, string>);
  const response = await app.request(`/api/transactions/totals?${params}`);
  expect(((await response.json()) as TransactionTotals).count).toBeGreaterThan(0);
});
