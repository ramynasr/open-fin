import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requester, testApp } from '../../server/lib/testing.ts';
import { addDays, addMonths } from '../../shared/dates.ts';
import type { Occurrence, OccurrenceList, RecurringList } from '../../shared/recurring.ts';
import { type Db, openDatabase } from '../client.ts';
import { transactions } from '../schema/index.ts';
import { seedBase } from './base.ts';
import { randomFor } from './index.ts';
import { seedRecurring } from './recurring.ts';

afterEach(() => {
  vi.useRealTimers();
});

/** Everything about the transactions apart from what they pay. */
const amounts = (db: Db) =>
  db
    .select()
    .from(transactions)
    .orderBy(transactions.id)
    .all()
    .map(({ recurringOccurrenceId: _, updatedAt: __, ...row }) => row);

describe.each(['2026-12-24', '2027-03-01', '2026-12-31', '2028-02-29'])('on %s', (today) => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${today}T12:00:00`) });
  const db = openDatabase(':memory:');
  seedBase({ db, today, random: randomFor('base') });
  const before = amounts(db);
  seedRecurring({ db, today, random: randomFor('recurring') });
  vi.useRealTimers();
  const { app } = testApp({ db });
  const call = requester(app, '/api/recurring');
  const read = async (path: string) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${today}T12:00:00`) });
    return (await call('GET', path)).body;
  };

  it('has rent that was paid until now and is due again', async () => {
    const { series } = (await read('')) as RecurringList;
    const rent = series.find(({ name }) => name === 'Rent');
    expect(rent).toMatchObject({ kind: 'bill', ended: false, overdueCount: 0, problem: null });
    const path = `/occurrences?seriesId=${rent?.id}`;
    const { occurrences: all } = (await read(path)) as OccurrenceList;
    const isPaid = ({ dueDate }: Occurrence) => dueDate <= today;
    expect(all.filter(isPaid).length).toBeGreaterThanOrEqual(12);
    for (const each of all) {
      expect(each.dueDate).toMatch(/-01$/);
      expect(each.status, each.dueDate).toBe(isPaid(each) ? 'paid' : 'open');
      if (each.transaction) expect(each.transaction.date).toBe(each.dueDate);
    }
  });

  it('has one bill that is overdue, and nothing else', async () => {
    const path = `/occurrences?status=open&to=${addDays(today, -1)}`;
    const { occurrences } = (await read(path)) as OccurrenceList;
    expect(occurrences).toMatchObject([
      { name: 'Careful Loon Window Cleaning', dueDate: addDays(today, -6), overdue: true },
    ]);
  });

  it('changes nothing about the transactions but what they pay', () => {
    expect(amounts(db)).toEqual(before);
  });

  it('links every payment of the year to its own occurrence, as SQL finds them', () => {
    const from = addDays(addMonths(today, -12), 11);
    const unlinked = db.all(sql`
      select t.date, t.amount, s.name from recurring_series s
      join transactions t on t.payee_id = s.payee_id and t.account_id = s.account_id
      where t.parent_id is null and t.recurring_occurrence_id is null and t.date >= ${from}
        and (s.match_mode = 'any' or abs(t.amount - s.amount) * 4 <= abs(s.amount))`);
    expect(unlinked).toEqual([]);
    const wrong = db.all(sql`
      select t.id from transactions t join recurring_occurrences o on o.id = t.recurring_occurrence_id
      join recurring_series s on s.id = o.series_id
      where o.status <> 'paid' or t.payee_id <> s.payee_id or t.account_id <> s.account_id
        or abs(julianday(t.date) - julianday(o.due_date)) > 10
      union all
      select recurring_occurrence_id from transactions where recurring_occurrence_id is not null
      group by recurring_occurrence_id having count(*) > 1`);
    expect(wrong).toEqual([]);
  });

  it('has totals that SQL agrees with', async () => {
    const { totals } = (await read('')) as RecurringList;
    const sumOf = (from: string, months: number) =>
      db.all<{ currency: string; kind: string; total: number }>(sql`
        select a.currency, s.kind, sum(coalesce(t.amount, o.amount, s.amount)) as total
        from recurring_occurrences o join recurring_series s on s.id = o.series_id
        join accounts a on a.id = s.account_id
        left join transactions t on t.recurring_occurrence_id = o.id and t.deleted_at is null
        where o.status <> 'dismissed' and o.due_date >= date(${today}, 'start of month', ${from})
          and o.due_date < date(${today}, 'start of month', ${from}, ${`+${months} months`})
        group by a.currency, s.kind order by a.currency, s.kind`);
    const flat = (period: 'month' | 'year') =>
      totals.flatMap((each) =>
        Object.entries(each[period])
          .filter(([, total]) => total !== 0)
          .map(([kind, total]) => ({ currency: each.currency, kind, total }))
          .toSorted((a, b) => (a.kind < b.kind ? -1 : 1)),
      );
    expect(flat('month')).toEqual(sumOf('+0 months', 1));
    expect(flat('year')).toEqual(sumOf('+1 months', 12));
    expect(totals.map(({ currency }) => currency)).toEqual(['CAD', 'USD']);
  });
});
