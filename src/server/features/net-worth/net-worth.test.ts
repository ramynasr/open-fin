import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accounts, transactions } from '../../../db/schema/index.ts';
import { addDays, toIsoDate } from '../../../shared/dates.ts';
import {
  type NetWorth,
  type NetWorthRange,
  netOf,
  netWorthRanges,
} from '../../../shared/net-worth.ts';
import { saveAnchor, setOpeningBalance } from '../../lib/anchors.ts';
import { changePreferences } from '../../lib/preferences.ts';
import { addAccount, addTransaction, createTestDb, requester, testApp } from '../../lib/testing.ts';

let db: ReturnType<typeof createTestDb>;
let call: ReturnType<typeof requester>;
let chequing: string;
const on = '2026-05-17';

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 4, 17, 21), toFake: ['Date'] });
  db = createTestDb();
  call = requester(testApp({ db }).app, '/api');
  chequing = addAccount(db).id;
});
afterEach(() => {
  vi.useRealTimers();
});

const read = async (range: NetWorthRange = '1m'): Promise<NetWorth> => {
  const { status, body } = await call('GET', `/net-worth?range=${range}`);
  expect(status).toBe(200);
  return body;
};
const sectionOf = async (range?: NetWorthRange, currency = 'CAD') => {
  const section = (await read(range)).currencies.find((other) => other.currency === currency);
  if (!section) throw new Error(`Nothing in ${currency}`);
  return section;
};
/** The net on these days, of the last month. */
const netOn = async (...days: string[]) => {
  const { points } = await sectionOf();
  return days.map((day) => {
    const point = points.find(({ date }) => date === day);
    return point ? netOf(point) : null;
  });
};

/**
 * The balance of an account at the end of a day in plain SQL, put together without the ledger helper,
 * so that a mistake in either shows.
 */
const balanceSql = (id: string, day: string): number | null =>
  db.$client
    .prepare(
      `with own as (
         select * from transactions
         where account_id = :id and parent_id is null and deleted_at is null
       ),
       known as (select * from account_balance_anchors where account_id = :id),
       base as (
         select date, balance, includes_pending from known
         order by date <= :day desc, case when date <= :day then date end desc, date limit 1
       ),
       first as (
         select min(date) as day from (select date from own union all select date from known)
       )
       select case when :day < first.day then null
         when not exists (select 1 from base)
           then (select coalesce(sum(amount), 0) from own where date <= :day)
         else (select balance from base)
           + (select coalesce(sum(own.amount), 0) from own, base
              where own.date > base.date and own.date <= :day)
           - (select coalesce(sum(own.amount), 0) from own, base
              where own.date <= base.date and own.date > :day)
           + (select coalesce(sum(own.amount), 0) from own, base
              where base.includes_pending = 0 and own.date <= base.date
                and (own.status = 'pending' or own.cleared_at > base.date))
         end as balance
       from first where first.day is not null`,
    )
    .pluck()
    .get({ id, day }) as number | null;

/** The net of the accounts that count, from `balanceSql`. */
function netSql(day: string, currency = 'CAD'): number {
  const counted = db.$client
    .prepare('select id, closed_at from accounts where exclude_from_net_worth = 0 and currency = ?')
    .all(currency) as { id: string; closed_at: string | null }[];
  return counted
    .filter(({ closed_at }) => !closed_at || day < toIsoDate(new Date(closed_at)))
    .reduce((sum, { id }) => sum + (balanceSql(id, day) ?? 0), 0);
}
const expectNetSql = async (...days: string[]) => {
  const nets = await netOn(...days);
  expect(nets).toEqual(days.map((day) => netSql(day)));
  return nets;
};

describe('net worth', () => {
  it('starts with the default currency of the owner', async () => {
    addAccount(db, { name: 'US', currency: 'USD' });
    const inOrder = async () => (await read()).currencies.map(({ currency }) => currency);
    expect(await inOrder()).toEqual(['CAD', 'USD']);
    changePreferences(db, { currency: 'USD' });
    expect(await inOrder()).toEqual(['USD', 'CAD']);
  });

  it('takes one of the ranges, a year without one', async () => {
    setOpeningBalance(db, chequing, '2020-01-01', 10_00);
    const year = await call('GET', '/net-worth');
    expect(year.body).toMatchObject({
      asked: '2025-05-17',
      currencies: [{ currency: 'CAD', range: { from: '2025-05-17', to: on } }],
    });
    expect((await call('GET', '/net-worth?range=2y')).status).toBe(400);
    expect((await call('GET', '/net-worth?from=2026-01-01')).status).toBe(400);
  });

  it('is what the accounts hold less what they owe, per currency', async () => {
    const card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
    const loan = addAccount(db, { name: 'Loan', type: 'loan' }).id;
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
    setOpeningBalance(db, chequing, '2026-01-01', 1000_00);
    setOpeningBalance(db, card, '2026-01-01', -200_00);
    setOpeningBalance(db, loan, '2026-01-01', -5000_00);
    setOpeningBalance(db, dollars, '2026-01-01', 70_00);
    addTransaction(db, { accountId: card, date: '2026-05-01', amount: -50_00 });

    const { points, accounts: rows } = await sectionOf();
    expect(points[0]).toEqual({ date: '2026-04-17', assets: 1000_00, debts: 5200_00 });
    expect(points.at(-1)).toEqual({ date: on, assets: 1000_00, debts: 5250_00 });
    expect(rows.map(({ name, side, start, end }) => [name, side, start, end])).toEqual([
      ['Chequing', 'asset', 1000_00, 1000_00],
      ['Card', 'debt', 200_00, 250_00],
      ['Loan', 'debt', 5000_00, 5000_00],
    ]);
    const { points: usd } = await sectionOf('1m', 'USD');
    expect(usd.at(-1)).toEqual({ date: on, assets: 70_00, debts: 0 });
    await expectNetSql('2026-04-17', '2026-05-01', on);
  });

  it('changes with an account that is taken out, and not with one out of reports or hidden', async () => {
    const savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
    setOpeningBalance(db, chequing, '2026-01-01', 1000_00);
    setOpeningBalance(db, savings, '2026-01-01', 300_00);
    const change = (json: object) => call('PATCH', `/accounts/${savings}`, json);

    await change({ excludeFromReports: true, excludeFromPlan: true, hidden: true });
    expect(await expectNetSql(on)).toEqual([1300_00]);
    await change({ excludeFromNetWorth: true });
    expect(await expectNetSql(on)).toEqual([1000_00]);
    const { accounts: rows } = await sectionOf();
    expect(rows.map(({ name, counted, end }) => [name, counted, end])).toEqual([
      ['Chequing', true, 1000_00],
      ['Savings', false, 300_00],
    ]);
    await change({ excludeFromNetWorth: false });
    expect(await expectNetSql(on)).toEqual([1300_00]);
  });

  it('counts pending transactions and splits once, and no deleted or later ones', async () => {
    setOpeningBalance(db, chequing, '2026-01-01', 1000_00);
    const add = (date: string, amount: number, rest = {}) =>
      addTransaction(db, { accountId: chequing, date, amount, ...rest });
    add('2026-05-02', -10_00, { status: 'pending' });
    add('2026-05-03', -20_00, { parts: [{ amount: -5_00 }, { amount: -15_00 }] });
    add('2026-05-04', -400_00, { deletedAt: '2026-05-05T00:00:00.000Z' });
    add('2026-05-18', -800_00);
    expect(await expectNetSql('2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', on)).toEqual([
      1000_00, 990_00, 970_00, 970_00, 970_00,
    ]);
  });

  it('does not move when a pending payment clears after the bank gave a balance', async () => {
    saveAnchor(db, { accountId: chequing, date: '2026-05-10', balance: 500_00, source: 'sync' });
    const { id } = addTransaction(db, {
      ...{ accountId: chequing, date: '2026-05-09', amount: -30_00, status: 'pending' },
    });
    expect(await expectNetSql('2026-05-09', '2026-05-10', on)).toEqual([470_00, 470_00, 470_00]);
    db.update(transactions)
      .set({ status: 'cleared', clearedAt: '2026-05-12' })
      .where(eq(transactions.id, id))
      .run();
    expect(await expectNetSql('2026-05-09', '2026-05-10', on)).toEqual([470_00, 470_00, 470_00]);
  });

  it('stays the same after a transfer between accounts that count, and not after one to another', async () => {
    const savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
    const card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
    const away = addAccount(db, { name: 'Away', excludeFromNetWorth: true }).id;
    for (const id of [chequing, savings, card, away]) {
      setOpeningBalance(db, id, '2026-01-01', id === card ? -100_00 : 1000_00);
    }
    const move = (to: string, date: string, amount: number) => {
      addTransaction(db, { accountId: chequing, date, amount: -amount });
      addTransaction(db, { accountId: to, date, amount });
    };
    move(savings, '2026-05-02', 60_00);
    move(card, '2026-05-03', 100_00);
    move(away, '2026-05-04', 45_00);
    expect(await expectNetSql('2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', on)).toEqual([
      1900_00, 1900_00, 1900_00, 1855_00, 1855_00,
    ]);
    const { points } = await sectionOf();
    expect(points.at(-1), 'the card is paid').toMatchObject({ debts: 0 });
  });

  it('has a closed account until the day before it was closed, as the owner dates it', async () => {
    const old = addAccount(db, { name: 'Old', type: 'savings' }).id;
    setOpeningBalance(db, chequing, '2026-01-01', 1000_00);
    setOpeningBalance(db, old, '2026-01-01', 25_00);
    // Still 9 May in Toronto.
    db.update(accounts)
      .set({ closedAt: '2026-05-10T02:00:00.000Z' })
      .where(eq(accounts.id, old))
      .run();
    expect(await expectNetSql('2026-05-08', '2026-05-09', on)).toEqual([1025_00, 1000_00, 1000_00]);
    const { accounts: rows } = await sectionOf();
    expect(rows[1]).toMatchObject({ closedOn: '2026-05-09', start: 25_00, end: null });

    await call('PATCH', `/accounts/${old}`, { closed: false });
    expect(await expectNetSql(on), 'open again').toEqual([1025_00]);
  });

  it('counts all that an account holds, also what goals have set aside in it', async () => {
    setOpeningBalance(db, chequing, '2026-01-01', 1000_00);
    const { status, body } = await call('POST', '/goals', {
      ...{ name: 'Canoe', targetAmount: 900_00, startDate: '2026-05-01', accountId: chequing },
      ...{ contributionMode: 'manual', monthlyAmount: 50_00, targetDate: null },
      ...{ includeInPlan: true, notes: null },
      opening: [{ accountId: chequing, amount: 400_00 }],
    });
    expect(status, JSON.stringify(body)).toBe(201);
    expect((await call('GET', `/accounts/${chequing}`)).body.account).toMatchObject({
      ...{ balance: 1000_00, available: 600_00 },
    });
    expect(await expectNetSql(on)).toEqual([1000_00]);
  });

  it('says that records are missing also when their account was closed since', async () => {
    const old = addAccount(db, { name: 'Old Savings', type: 'savings' }).id;
    setOpeningBalance(db, chequing, '2024-01-01', 1000_00);
    setOpeningBalance(db, old, '2025-09-01', 30_000_00);
    // The money is not new, but it was in no record when the range began.
    addTransaction(db, { accountId: old, date: '2026-02-02', amount: -30_000_00 });
    addTransaction(db, { accountId: chequing, date: '2026-02-02', amount: 30_000_00 });
    const read = async () => {
      const { partlySince, points } = await sectionOf('1y');
      return [partlySince, ...[points[0], points.at(-1)].map((point) => point && netOf(point))];
    };
    const expected = ['2025-09-01', 1000_00, 31_000_00];
    expect(await read()).toEqual(expected);
    expect((await call('PATCH', `/accounts/${old}`, { closed: true })).status).toBe(200);
    expect(await read(), 'closed').toEqual(expected);
  });

  it('begins with the first record, whether that is a balance or a transaction', async () => {
    addAccount(db, { name: 'Empty' });
    expect(await sectionOf('all')).toMatchObject({ points: [] });
    addTransaction(db, { accountId: chequing, date: '2026-05-03', amount: 40_00 });
    expect((await sectionOf('all')).points[0]).toEqual({
      ...{ date: '2026-05-03', assets: 40_00, debts: 0 },
    });

    // An opening balance is that of the day before.
    const loan = addAccount(db, { name: 'Loan', type: 'loan' }).id;
    setOpeningBalance(db, loan, '2026-04-30', -500_00);
    const { range, partlySince, points, accounts: rows } = await sectionOf('5y');
    expect(range).toEqual({ from: '2026-04-29', to: on });
    expect(partlySince).toBe('2026-05-03');
    expect(points[0]).toEqual({ date: '2026-04-29', assets: 0, debts: 500_00 });
    expect(rows.map(({ name, since, start, end }) => [name, since, start, end])).toEqual([
      ['Chequing', '2026-05-03', null, 40_00],
      ['Empty', null, null, null],
      // As the owner entered it.
      ['Loan', '2026-04-30', 500_00, 500_00],
    ]);
  });

  it('agrees with plain SQL on every day drawn, whatever the records', async () => {
    // A fixed sequence, so that a failure can be repeated.
    let state = 20260517;
    const random = (below: number) => {
      state = (state * 48271) % 2147483647;
      return state % below;
    };
    const types = ['chequing', 'savings', 'credit_card', 'mortgage', 'line_of_credit'] as const;
    const day = (back: number) => addDays(on, 5 - random(back));
    Array.from({ length: 14 }).forEach((_, index) => {
      const spread = [30, 200, 900][random(3)] as number;
      const { id } = addAccount(db, {
        name: `Account ${index}`,
        type: types[random(types.length)],
        currency: random(4) === 0 ? 'USD' : 'CAD',
        excludeFromNetWorth: random(5) === 0,
        excludeFromReports: random(3) === 0,
        closedAt: random(4) === 0 ? `${day(200)}T0${random(9)}:30:00.000Z` : null,
      });
      for (let count = random(4); count > 0; count -= 1) {
        const source = (['manual', 'sync', 'import'] as const)[random(3)] as 'manual';
        saveAnchor(db, { accountId: id, date: day(spread), balance: random(900_00), source });
      }
      for (let count = random(60); count > 0; count -= 1) {
        const date = day(spread);
        const amount = random(200_00) - 100_00;
        const isPending = random(6) === 0;
        addTransaction(db, {
          ...{ accountId: id, date, amount, status: isPending ? 'pending' : 'cleared' },
          clearedAt: !isPending && random(3) === 0 ? addDays(date, random(12)) : null,
          deletedAt: random(9) === 0 ? '2026-05-17T00:00:00.000Z' : null,
          parts: random(8) === 0 ? [{ amount: amount - 7 }, { amount: 7 }] : undefined,
        });
      }
    });

    let compared = 0;
    const kinds = new Set<string>();
    for (const range of netWorthRanges) {
      for (const { currency, points, accounts: rows, range: covered } of (await read(range))
        .currencies) {
        for (const point of points) {
          expect(netOf(point), `${currency} ${range} ${point.date}`).toBe(
            netSql(point.date, currency),
          );
          compared += 1;
        }
        for (const { id, side, closedOn, counted, start, end } of rows) {
          kinds.add(`${currency} ${side}${closedOn ? ' closed' : ''}${counted ? '' : ' left out'}`);
          for (const [date, size] of [
            [covered.from, start],
            [covered.to, end],
          ] as const) {
            const balance = closedOn && date >= closedOn ? null : balanceSql(id, date);
            const expected = balance === undefined ? null : balance;
            expect(size, `${id} ${range} ${date}`).toBe(
              expected !== null && side === 'debt' ? 0 - expected : expected,
            );
          }
        }
      }
    }
    expect(compared).toBeGreaterThan(300);
    // The sequence made accounts of every sort that could go wrong.
    for (const kind of ['CAD asset', 'CAD debt', 'USD asset', 'closed', 'left out']) {
      expect(
        [...kinds].some((made) => made.includes(kind)),
        kind,
      ).toBe(true);
    }
  });
});
