import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { accounts, recurringOccurrences, settings } from '../../../db/schema/index.ts';
import { type ExpectedEvent, type Projection, spans } from '../../../shared/calendar.ts';
import { addDays, addMonths, daysInRange, today } from '../../../shared/dates.ts';
import { newId } from '../../../shared/ids.ts';
import type { ProjectedEvent } from '../../../shared/projection.ts';
import type { SeriesCreate } from '../../../shared/recurring.ts';
import { saveAnchor, setOpeningBalance } from '../../lib/anchors.ts';
import { accountBalance } from '../../lib/ledger.ts';
import { addAccount, addTransaction, requester, testApp } from '../../lib/testing.ts';
import { setParts } from '../../lib/transactions.ts';

const on = today();
const inDays = (days: number) => addDays(on, days);

let db: Db;
let call: ReturnType<typeof requester>;
beforeEach(() => {
  const made = testApp();
  db = made.db;
  call = requester(made.app, '/api');
});

async function read(query: Record<string, string> = {}): Promise<Projection> {
  const { status, body } = await call('GET', `/calendar/projection?${new URLSearchParams(query)}`);
  expect(status).toBe(200);
  return body;
}
const only = ({ currencies }: Projection) => {
  const [first, ...rest] = currencies;
  if (!first || rest.length > 0) throw new Error('Expected one currency');
  return first;
};
/** Without what only the page needs. */
const brief = ({ day, amount, balance }: ProjectedEvent<ExpectedEvent>) => [day, amount, balance];

/** A bill that falls due once, unless told otherwise. */
async function addSeries(accountId: string, values: Partial<SeriesCreate> & { startDate: string }) {
  const { status, body } = await call('POST', '/recurring', {
    ...{ kind: 'bill', payeeName: 'Gentle Turnip Hydro', amount: -5000, accountId },
    ...{ schedule: { every: 'once' }, ...values },
  });
  expect(status).toBe(201);
  const [first] = db
    .select()
    .from(recurringOccurrences)
    .where(eq(recurringOccurrences.seriesId, body.id))
    .all();
  return { seriesId: body.id as string, occurrenceId: first?.id ?? '' };
}
const opened = (values: Parameters<typeof addAccount>[1], balance: number) => {
  const account = addAccount(db, values);
  setOpeningBalance(db, account.id, inDays(-30), balance);
  return account;
};

describe('what counts', () => {
  it('starts from the balance of today and adds what is dated later, each once', async () => {
    const { id: accountId } = opened({}, 100_000);
    addTransaction(db, { accountId, amount: -1000, date: inDays(-1) });
    addTransaction(db, { accountId, amount: -200, date: on, status: 'pending' });
    addTransaction(db, { accountId, amount: -30, date: inDays(1), status: 'pending' });
    addTransaction(db, { accountId, amount: 4, date: inDays(13) });
    addTransaction(db, { accountId, amount: 7777, date: inDays(14) });
    const { opening, closing, days, events } = only(await read({ span: '2w' }));
    expect(opening).toBe(accountBalance(db, accountId, on));
    expect([opening, closing]).toEqual([98_800, 98_774]);
    expect(days).toHaveLength(14);
    expect(events.map(brief)).toEqual([
      [inDays(1), -30, 98_770],
      [inDays(13), 4, 98_774],
    ]);
    expect(events.map(({ source }) => source)).toEqual(['transaction', 'transaction']);
  });

  it('counts a bill until it is paid, and then the payment', async () => {
    const { id: accountId } = opened({}, 10_000);
    const { occurrenceId } = await addSeries(accountId, { startDate: inDays(5) });
    const before = only(await read());
    expect(before.events.map(brief)).toEqual([[inDays(5), -5000, 5000]]);
    expect(before.events[0]).toMatchObject({ source: 'occurrence', name: 'Gentle Turnip Hydro' });

    const pay = `/recurring/occurrences/${occurrenceId}/pay`;
    await call('POST', pay, { date: inDays(3), amount: -5100 });
    const ahead = only(await read());
    expect(ahead.events.map(brief)).toEqual([[inDays(3), -5100, 4900]]);
    expect(ahead.events[0]).toMatchObject({ source: 'transaction' });
  });

  it('has a bill paid today in the balance only', async () => {
    const { id: accountId } = opened({}, 10_000);
    const { occurrenceId } = await addSeries(accountId, { startDate: inDays(5) });
    const pay = `/recurring/occurrences/${occurrenceId}/pay`;
    await call('POST', pay, { date: on, amount: -5000 });
    expect(only(await read())).toMatchObject({ opening: 5000, closing: 5000, events: [] });
  });

  it('does not count what is dismissed', async () => {
    const { id: accountId } = opened({}, 10_000);
    const { occurrenceId } = await addSeries(accountId, { startDate: inDays(5) });
    await call('POST', `/recurring/occurrences/${occurrenceId}/dismiss`);
    expect(only(await read())).toMatchObject({ closing: 10_000, events: [] });
  });

  it('counts what is overdue as due today, or leaves it out', async () => {
    const { id: accountId } = opened({}, 10_000);
    await addSeries(accountId, { startDate: inDays(-40) });
    await addSeries(accountId, { startDate: on, amount: -10, payeeName: 'Tin Mitten' });
    const kept = await read();
    expect(kept.overdue).toBe(1);
    expect(only(kept).days[0]).toEqual({ date: on, balance: 4990 });
    expect(only(kept).events[0]).toMatchObject({ date: inDays(-40), day: on, isLate: true });

    const left = await read({ overdue: 'out' });
    expect(left.overdue).toBe(1);
    expect(only(left).events.map(brief)).toEqual([[on, -10, 9990]]);
  });

  it('takes the amount of the date before that of the series, which can be an estimate', async () => {
    const { id: accountId } = opened({}, 10_000);
    const names = { any: 'Any', range: 'Range', auto: 'Auto', exact: 'Exact' } as const;
    for (const [matchMode, payeeName] of Object.entries(names)) {
      await addSeries(accountId, {
        ...{ startDate: inDays(2), payeeName, matchMode: matchMode as keyof typeof names },
      });
    }
    const { occurrenceId } = await addSeries(accountId, {
      ...{ startDate: inDays(3), payeeName: 'Set', matchMode: 'any' },
    });
    await call('PATCH', `/recurring/occurrences/${occurrenceId}`, { amount: -1 });
    const { events } = only(await read());
    const shown = events.map((event) =>
      event.source === 'occurrence' ? [event.name, event.amount, event.isEstimate] : [],
    );
    expect(shown).toEqual([
      ['Any', -5000, true],
      ['Auto', -5000, false],
      ['Exact', -5000, false],
      ['Range', -5000, true],
      ['Set', -1, false],
    ]);
  });

  it('still calls it an estimate when a series with another amount left it as it was', async () => {
    const { id: accountId } = opened({}, 10_000);
    const { seriesId, occurrenceId } = await addSeries(accountId, {
      ...{ startDate: inDays(-5), schedule: { every: 'week', interval: 4 }, matchMode: 'any' },
    });
    const overdue = async () => only(await read()).events.filter(({ date }) => date < on);
    await call('PATCH', `/recurring/${seriesId}`, { amount: -6000 });
    expect(await overdue()).toMatchObject([{ amount: -5000, isEstimate: true }]);
    await call('PATCH', `/recurring/occurrences/${occurrenceId}`, { amount: -5500 });
    expect(await overdue()).toMatchObject([{ amount: -5500, isEstimate: false }]);
    await call('PATCH', `/recurring/${seriesId}`, { amount: -7000 });
    expect(await overdue()).toMatchObject([{ amount: -5500, isEstimate: false }]);
  });

  it('counts a split once, and nothing that is deleted', async () => {
    const { id: accountId } = opened({}, 0);
    const split = addTransaction(db, { accountId, amount: -300, date: inDays(2) });
    setParts(db, split.id, [{ amount: -100 }, { amount: -200 }], 'manual');
    const gone = addTransaction(db, { accountId, amount: -999, date: inDays(2) });
    await call('DELETE', `/transactions/${gone.id}`);
    expect(only(await read()).events.map(brief)).toEqual([[inDays(2), -300, -300]]);
  });
});

describe('accounts', () => {
  it('shows a transfer on both sides', async () => {
    const from = opened({}, 50_000);
    const card = opened({ name: 'Card', type: 'credit_card' }, -20_000);
    await addSeries(from.id, {
      ...{ kind: 'transfer', toAccountId: card.id, amount: -15_000, startDate: inDays(4) },
    });
    const sides = async (...ids: string[]) =>
      only(await read({ account: ids.join('.') })).events.map(brief);
    expect(await sides(from.id)).toEqual([[inDays(4), -15_000, 35_000]]);
    expect(await sides(card.id)).toEqual([[inDays(4), 15_000, -5000]]);
    expect(await sides(from.id, card.id)).toEqual([
      [inDays(4), -15_000, 15_000],
      [inDays(4), 15_000, 30_000],
    ]);
  });

  it('counts a transfer on the side of its amount only, once the currencies differ', async () => {
    const from = opened({}, 50_000);
    const savings = opened({ name: 'Savings', type: 'savings' }, 100_000);
    await addSeries(from.id, {
      ...{ kind: 'transfer', toAccountId: savings.id, amount: -15_000, startDate: inDays(4) },
    });
    const changed = await call('PATCH', `/accounts/${savings.id}`, { currency: 'USD' });
    expect(changed.status).toBe(200);
    const { currencies } = await read();
    expect(currencies.map(({ currency, closing }) => [currency, closing])).toEqual([
      ['CAD', 35_000],
      ['USD', 100_000],
    ]);
    expect(only(await read({ account: savings.id })).events).toEqual([]);
  });

  it('agrees with a plain count for transfers between any two accounts', async () => {
    const kinds = [
      { currency: 'CAD' },
      { currency: 'USD' },
      { currency: 'CAD' },
      { currency: 'USD' },
      { currency: 'CAD', closedAt: `${on}T12:00:00.000Z` },
    ] as const;
    // All alike at first, because a transfer cannot be made between two currencies.
    const made = kinds.map((kind, index) => ({
      ...{ id: opened({ name: `Account ${index}` }, 1000 * index).id, balance: 1000 * index },
      ...{ closedAt: null, ...kind },
    }));
    const transfers = made.flatMap((from, a) =>
      made.flatMap((to, b) =>
        from === to ? [] : [{ from, to, amount: 3 ** a * 7 ** b, day: inDays(1 + a * 5 + b) }],
      ),
    );
    for (const { from, to, amount, day } of transfers) {
      const values = { kind: 'transfer', toAccountId: to.id, amount: -amount } as const;
      await addSeries(from.id, { ...values, startDate: day });
    }
    for (const { id, currency, closedAt } of made) {
      db.update(accounts).set({ currency, closedAt }).where(eq(accounts.id, id)).run();
    }
    const groups = made.flatMap((one, index) => [[one], made.slice(index)]);
    for (const group of groups) {
      const { currencies } = await read({ account: group.map(({ id }) => id).join('.') });
      for (const { currency, days } of currencies) {
        const own = group.filter((account) => account.currency === currency);
        for (const { date, balance } of days) {
          let expected = own.reduce((sum, account) => sum + account.balance, 0);
          for (const { from, to, amount, day } of transfers) {
            if (day > date || from.closedAt || to.closedAt) continue;
            if (own.includes(from)) expected -= amount;
            if (own.includes(to) && from.currency === to.currency) expected += amount;
          }
          expect(balance, `${currency} on ${date}`).toBe(expected);
        }
      }
    }
  });

  it('has nothing recurring from a closed account, on either side of a transfer', async () => {
    const from = opened({}, 50_000);
    const card = opened({ name: 'Card', type: 'credit_card' }, 0);
    await addSeries(from.id, { startDate: inDays(1) });
    await addSeries(from.id, {
      ...{ kind: 'transfer', toAccountId: card.id, amount: -900, startDate: inDays(4) },
    });
    const close = (id: string) =>
      db
        .update(accounts)
        .set({ closedAt: `${on}T12:00:00.000Z` })
        .where(eq(accounts.id, id))
        .run();
    close(card.id);
    expect(only(await read()).events.map(brief)).toEqual([[inDays(1), -5000, 45_000]]);
    close(from.id);
    expect(only(await read({ account: from.id })).events).toEqual([]);
  });

  it('takes the open cash accounts, or all that are open when there is none', async () => {
    expect((await read()).currencies).toEqual([]);
    const card = opened({ name: 'Card', type: 'credit_card' }, -10);
    expect(only(await read()).accounts.map(({ id }) => id)).toEqual([card.id]);
    const cash = opened({}, 20);
    opened({ name: 'Hidden', hidden: true }, 5);
    opened({ name: 'Closed', closedAt: `${on}T12:00:00.000Z` }, 5);
    expect(only(await read()).accounts.map(({ id }) => id)).toEqual([cash.id]);
  });

  it('counts accounts that are left out of the plan and of reports', async () => {
    const values = { excludeFromPlan: true, excludeFromReports: true, excludeFromNetWorth: true };
    const { id } = opened(values, 500);
    await addSeries(id, { startDate: inDays(1), excludeFromPlan: true, excludeFromReports: true });
    expect(only(await read())).toMatchObject({ opening: 500, closing: -4500 });
  });

  it('keeps currencies apart', async () => {
    opened({ name: 'Dollars', currency: 'USD' }, 70);
    opened({}, 5);
    const { currencies } = await read();
    expect(currencies.map(({ currency, opening }) => [currency, opening])).toEqual([
      ['CAD', 5],
      ['USD', 70],
    ]);
    // The owner's own comes first.
    await call('PATCH', '/data/preferences', { currency: 'USD' });
    const after = (await read()).currencies;
    expect(after.map(({ currency }) => currency)).toEqual(['USD', 'CAD']);
  });

  it('says when cash goes below zero and a card past its limit', async () => {
    const cash = opened({}, 4999);
    const card = opened({ name: 'Card', type: 'credit_card', creditLimit: 6000 }, -1000);
    const free = opened({ name: 'Other', type: 'credit_card' }, -1000);
    for (const { id } of [cash, card, free]) await addSeries(id, { startDate: inDays(3) });
    const account = [cash.id, card.id, free.id].join('.');
    const shortfalls = async () =>
      only(await read({ account })).accounts.map(({ shortfall }) => shortfall);
    expect(await shortfalls()).toEqual([{ date: inDays(3), balance: -1 }, null, null]);
    await addSeries(card.id, { startDate: inDays(6), amount: -1, payeeName: 'Tin Mitten' });
    expect((await shortfalls())[1]).toEqual({ date: inDays(6), balance: -6001 });
  });

  it('has the balance of an account that opens later, as the accounts page will', async () => {
    const { id } = addAccount(db);
    setOpeningBalance(db, id, inDays(5), 1000);
    addTransaction(db, { accountId: id, amount: -50, date: inDays(6) });
    saveAnchor(db, { accountId: id, date: inDays(8), balance: 2000, source: 'manual' });
    const { opening, days, events } = only(await read({ span: '2w' }));
    expect(opening).toBe(0);
    expect(events.map(({ source, date, amount }) => [source, date, amount])).toEqual([
      ['balance', inDays(4), 1000],
      ['transaction', inDays(6), -50],
      ['balance', inDays(8), 1050],
    ]);
    for (const { date, balance } of days) expect(balance).toBe(accountBalance(db, id, date) ?? 0);
  });

  it('refuses an account that does not exist, also beside one that does', async () => {
    const { id } = addAccount(db);
    for (const account of [newId(), `${id}.${newId()}`]) {
      expect((await call('GET', `/calendar/projection?account=${account}`)).status).toBe(404);
    }
    expect((await call('GET', '/calendar/projection?account=nonsense')).status).toBe(400);
    expect((await call('GET', '/calendar/projection?span=9y')).status).toBe(400);
  });
});

describe('the range', () => {
  it('has every monthly bill as often as it has months', async () => {
    const { id } = opened({}, 0);
    const days = [Number(on.slice(8))];
    const schedule = { every: 'month', interval: 1, days } as const;
    await addSeries(id, { schedule, startDate: on });
    const counts = { '1m': 1, '2m': 2, '3m': 3, '6m': 6, '12m': 12 };
    for (const [span, count] of Object.entries(counts)) {
      expect(only(await read({ span })).events, span).toHaveLength(count);
    }
  });

  it.each(spans)('of %s is in the answer, one point a day', async (span) => {
    addAccount(db);
    const { range, today: from, currencies, horizon } = await read({ span });
    expect([from, range.from]).toEqual([on, on]);
    expect(currencies[0]?.days).toHaveLength(daysInRange(range));
    expect(daysInRange(range)).toBeLessThanOrEqual(366);
    expect(horizon >= range.to).toBe(true);
  });

  it('says up to when recurring items are known', async () => {
    const { id } = opened({}, 0);
    await addSeries(id, { startDate: on, schedule: { every: 'week', interval: 1 } });
    const horizon = addMonths(on, 2);
    db.update(settings).set({ value: horizon }).where(eq(settings.key, 'recurring.horizon')).run();
    const { range, horizon: told } = await read({ span: '6m' });
    expect(told).toBe(horizon);
    expect(told < range.to).toBe(true);
  });
});
