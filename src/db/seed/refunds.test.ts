import { afterEach, describe, expect, it, vi } from 'vitest';
import { requester, testApp } from '../../server/lib/testing.ts';
import { addDays } from '../../shared/dates.ts';
import type { Refund, RefundCredit, RefundList } from '../../shared/refunds.ts';
import { openDatabase } from '../client.ts';
import { transactions } from '../schema/index.ts';
import { seedBase } from './base.ts';
import { randomFor } from './index.ts';
import { seedRecurring } from './recurring.ts';
import { seedRefunds } from './refunds.ts';

afterEach(() => {
  vi.useRealTimers();
});

const dates = ['2026-12-24', '2026-12-31', '2027-01-01', '2027-03-31', '2027-08-15', '2028-02-29'];

describe.each(dates)('on %s', (today) => {
  const db = openDatabase(':memory:');
  const travelTo = () => vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${today}T12:00:00`) });
  travelTo();
  seedBase({ db, today, random: randomFor('base') });
  seedRecurring({ db, today, random: randomFor('recurring') });
  const before = db.select().from(transactions).all();
  seedRefunds({ db, today, random: randomFor('refunds') });
  vi.useRealTimers();
  const call = requester(testApp({ db }).app, '/api/refunds');

  it('has one to come, some overdue, one of them with a credit that fits, and one received', async () => {
    travelTo();
    const { refunds } = (await call('GET', '')).body as RefundList;
    expect(refunds).toHaveLength(4);
    const named = (name: string) => refunds.find(({ payeeName }) => payeeName === name);
    expect(named('Sensible Walrus Insurance')).toMatchObject({
      ...{ status: 'expected', overdue: false, expectedDate: addDays(today, 9) },
    });
    expect(named('Copper Parsnip Electronics')).toMatchObject({
      status: 'expected',
      overdue: true,
    });
    const last = refunds.at(-1);
    expect(last).toMatchObject({ status: 'received', credit: { amount: last?.amount } });

    const best = async ({ id }: Refund) =>
      ((await call('GET', `/${id}/suggestions`)).body as RefundCredit[])[0];
    const fitting = refunds.filter(({ notes, status }) => !notes && status === 'expected');
    expect(fitting).toHaveLength(1);
    for (const refund of fitting) {
      const { payeeName, amount } = refund;
      expect(await best(refund)).toMatchObject({ payeeName, amount });
    }
  });

  it('changes nothing about the transactions', () => {
    expect(db.select().from(transactions).all()).toEqual(before);
  });
});
