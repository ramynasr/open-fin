import { beforeAll, describe, expect, it } from 'vitest';
import { seedBase } from '../../../db/seed/base.ts';
import { randomFor } from '../../../db/seed/index.ts';
import type { AccountDetail, AccountList } from '../../../shared/accounts.ts';
import { addPeriods, periodOf, periodRange, today } from '../../../shared/dates.ts';
import type { Currency } from '../../../shared/money.ts';
import type { Report } from '../../../shared/reports.ts';
import type { Spending } from '../../../shared/spending.ts';
import type { TransactionPage, TransactionTotals } from '../../../shared/transactions.ts';
import { createTestDb, queryCounted, testApp } from '../../lib/testing.ts';

/** What the cards of the overview ask for, against separate SQL and what their pages ask for. */
const db = createTestDb();
const { app } = testApp({ db });
async function get<T>(path: string): Promise<T> {
  const response = await app.request(`/api/${path}`);
  expect(response.status, path).toBe(200);
  return (await response.json()) as T;
}
beforeAll(() => seedBase({ db, today: today(), random: randomFor('base') }));

const month = periodOf(today(), 'month');
const { from } = periodRange(month);
const months = Array.from({ length: 12 }, (_, index) => addPeriods(month, index - 11));
const upToToday = `date between '${from}' and '${today()}'`;
const sectionOf = <Section extends { currency: Currency }>(
  sections: Section[],
  currency: unknown,
): Section => {
  const section = sections.find((other) => other.currency === currency);
  if (!section) throw new Error(`Nothing in ${currency}`);
  return section;
};

describe('spending this month and its top categories', () => {
  const card = () => get<Spending>(`spending?period=${month}&by=category&compare=prior`);

  it('has the total of each currency', async () => {
    const { current } = await card();
    const rows = queryCounted(
      db,
      `select currency, sum(size) as total from line where side = 'expense' and ${upToToday} group by 1`,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const { currency, total } of rows) {
      expect(sectionOf(current.currencies, currency).total.amount).toBe(total);
    }
  });

  it('has the largest categories, in order', async () => {
    const { current } = await card();
    const rows = queryCounted(
      db,
      `select coalesce(top, 'none') as key, sum(size) as total from line
        where side = 'expense' and currency = 'CAD' and ${upToToday}
        group by 1 having total > 0 order by 2 desc limit 5`,
    );
    // As the card does: without the groups that only the month before has.
    const { groups } = sectionOf(current.currencies, 'CAD');
    const top = groups.filter(({ count, amount }) => count > 0 && amount > 0).slice(0, 5);
    expect(top.map(({ key, amount }) => ({ key, total: amount }))).toEqual(rows);
  });
});

describe('the last twelve months', () => {
  const query = 'by=category&level=1&bucket=month&refunds=net&date=recent-12-month';

  it.each(['income', 'spending'] as const)('has the %s of each month', async (side) => {
    const [net, page] = await Promise.all([
      get<Report>(`reports?type=net&${query}`),
      get<Report>(`reports?type=${side}&${query}`),
    ]);
    expect(net.periods).toEqual(months);
    for (const currency of ['CAD', 'USD']) {
      const rows = queryCounted(
        db,
        `select substr(date, 1, 7) as month, sum(size) as total from line
          where side = '${side === 'income' ? 'income' : 'expense'}' and currency = '${currency}'
            and date >= '${months[0]}-01' and date <= '${today()}' group by 1`,
      );
      const totals = new Map(rows.map((row) => [row.month, row.total]));
      const expected = months.map((key) => totals.get(key) ?? 0);
      const own = sectionOf(net.currencies, currency);
      expect(own.periods.map((figure) => figure[side])).toEqual(expected);
      // The page its heading leads to.
      const shown = sectionOf(page.currencies, currency);
      expect(own.total[side]).toBe(shown.total.amount);
      expect(own.periods.map((figure) => figure[side])).toEqual(
        shown.periods.map(({ amount }) => amount),
      );
    }
  });

  it('has what was left of it', async () => {
    const { currencies } = await get<Report>(`reports?type=net&${query}`);
    for (const { total } of currencies) expect(total.amount).toBe(total.income - total.spending);
  });
});

it('has the first rows of the register as its recent transactions', async () => {
  const { items } = await get<TransactionPage>('transactions?sort=date&order=desc&limit=5');
  const rows = db.$client
    .prepare(
      `select id, amount from transactions where parent_id is null and deleted_at is null
        order by status = 'pending' desc, date desc, id desc limit 5`,
    )
    .all();
  expect(items.map(({ id, matchedAmount: amount }) => ({ id, amount }))).toEqual(rows);
});

it('counts what is to review like separate SQL', async () => {
  const { count } = await get<TransactionTotals>('transactions/totals?view=review');
  const row = db.$client
    .prepare(
      `select count(*) as count from transactions t
        where t.parent_id is null and t.deleted_at is null and (t.reviewed = 0 or case
          when exists (select 1 from transactions p where p.parent_id = t.id and p.deleted_at is null)
          then exists (select 1 from transactions p
            where p.parent_id = t.id and p.deleted_at is null and p.category_id is null)
          else t.category_id is null end)`,
    )
    .get();
  expect({ count }).toEqual(row);
  expect(count).toBeGreaterThan(0);
});

it('has the balance that each account has on its own page', async () => {
  const { groups } = await get<AccountList>('accounts');
  for (const { accounts, subtotals } of groups) {
    for (const { id, balance } of accounts) {
      const { account, series } = await get<AccountDetail>(`accounts/${id}`);
      expect([account.balance, series.at(-1)?.balance]).toEqual([balance, balance]);
    }
    for (const { currency, balance } of subtotals) {
      const own = accounts.filter((account) => account.currency === currency);
      expect(own.reduce((sum, account) => sum + account.balance, 0)).toBe(balance);
    }
  }
});
