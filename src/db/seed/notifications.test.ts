import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkNotices } from '../../server/lib/notices.ts';
import { addDays } from '../../shared/dates.ts';
import type { NoticeText } from '../../shared/notifications.ts';
import { openDatabase } from '../client.ts';
import { seedBase } from './base.ts';
import { seedGoals } from './goals.ts';
import { randomFor } from './index.ts';
import { seedNotifications } from './notifications.ts';
import { seedRecurring } from './recurring.ts';
import { seedTrackers } from './trackers.ts';

afterEach(() => {
  vi.useRealTimers();
});

// On 15 January the demo goal was reached 30 days before.
describe.each([
  ...['2026-12-24', '2026-12-31', '2027-01-01', '2027-01-15', '2027-03-31', '2027-08-14'],
  '2028-02-29',
])('on %s', (today) => {
  const setClock = () => vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${today}T15:00:00`) });
  setClock();
  const db = openDatabase(':memory:');
  seedBase({ db, today, random: randomFor('base') });
  seedRecurring({ db, today, random: randomFor('recurring') });
  seedTrackers({ db, today, random: randomFor('trackers') });
  seedGoals({ db, today, random: randomFor('goals') });
  seedNotifications({ db, today, random: randomFor('notifications') });
  vi.useRealTimers();
  const notices = db.all<{ kind: string; body: string; day: string; isRead: number }>(
    sql`select kind, body, date(created_at) as day, read_at is not null as isRead
      from notifications order by created_at desc, id desc`,
  );

  it('has a few notices of these kinds from the past month, the newest unread', () => {
    const shown = new Set(notices.map(({ kind }) => kind));
    expect([...shown]).toEqual(
      expect.arrayContaining([
        ...['bill_due', 'goal_reached', 'large_deposit', 'large_expense'],
        ...['low_balance', 'tracker_target', 'uncategorised'],
      ]),
    );
    expect(notices.length).toBeLessThan(30);
    for (const { day } of notices) {
      expect(day >= addDays(today, -30) && day < today, day).toBe(true);
    }
    expect(notices.findIndex(({ isRead }) => isRead)).toBe(3);
  });

  it('says what the balance was that day', () => {
    const { body } = notices.find(({ kind }) => kind === 'low_balance') ?? {};
    const [balance, , day] = JSON.parse(body ?? '[]') as NoticeText;
    const { date } = day as { date: string };
    const actual = db.get<{ balance: number }>(sql`
      select b.balance + coalesce((select sum(t.amount) from transactions t
        where t.account_id = b.account_id and t.parent_id is null
          and t.date > b.date and t.date <= ${date}), 0) as balance
      from account_balance_anchors b where b.account_id =
        (select substr(link, 11) from notifications where kind = 'low_balance' limit 1)`);
    expect(balance).toMatchObject({ amount: actual?.balance });
  });

  it('tells nothing more when the server starts', () => {
    setClock();
    expect(checkNotices(db, { isDaily: true })).toBe(0);
    expect(checkNotices(db, { isDaily: true })).toBe(0);
  });
});
