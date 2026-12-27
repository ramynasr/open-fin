import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  accounts,
  accountBalanceAnchors as anchors,
  goalEntries,
  goals,
  importTombstones,
  recurringOccurrences,
  recurringSeries,
  tags,
  transactionExternalIds,
  transactions,
  transactionTags,
  transfers,
} from '../../../db/schema/index.ts';
import type {
  AccountCreate,
  AccountDetail,
  AccountList,
  BalanceCorrection,
} from '../../../shared/accounts.ts';
import { kindOf } from '../../../shared/accounts.ts';
import { addDays, today } from '../../../shared/dates.ts';
import { newId } from '../../../shared/ids.ts';
import { accountTypes } from '../../../shared/lists.ts';
import type { Reference } from '../../../shared/reference.ts';
import { saveAnchor } from '../../lib/anchors.ts';
import { registerListener } from '../../lib/hooks.ts';
import { accountBalance } from '../../lib/ledger.ts';
import { addAccount, addCategory, addTag, addTransaction, testApp } from '../../lib/testing.ts';

let { app, db } = testApp();
beforeEach(() => {
  ({ app, db } = testApp());
});

async function call(method: string, path = '', body?: unknown) {
  const response = await app.request(`/api/accounts${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function create(values: Partial<AccountCreate> = {}): Promise<string> {
  const { status, body } = await call('POST', '', {
    name: 'Everyday',
    type: 'chequing',
    ...values,
  });
  expect(status).toBe(201);
  return body.id;
}
const list = async (query = '') => (await call('GET', query)).body as AccountList;
const detail = async (id: string, query = '') =>
  (await call('GET', `/${id}${query}`)).body as AccountDetail;
const names = ({ groups }: AccountList) =>
  groups.flatMap(({ accounts }) => accounts.map(({ name }) => name));
const yesterday = addDays(today(), -1);

describe('a name that another account has', () => {
  const taken = (id: string, message: string) => ({
    status: 409,
    body: { error: { code: 'name_taken', message, details: { id, name: 'QA Chequing' } } },
  });

  it('is refused for a new account, whatever its case and space', async () => {
    const id = await create({ name: 'QA  Chequing' });
    for (const name of ['QA Chequing', 'qa chequing', ' QA   Chequing ']) {
      expect(await call('POST', '', { name, type: 'savings' })).toMatchObject(
        taken(id, '“QA Chequing” is already the name of another account'),
      );
    }
    await create({ name: 'QA Chéquing' });
    expect(names(await list())).toEqual(['QA Chequing', 'QA Chéquing']);
  });

  it('is refused in a change, and says when the other one is out of sight', async () => {
    const [id, other] = [await create({ name: 'QA Chequing' }), await create({ name: 'Other' })];
    const rename = (name: string) => call('PATCH', `/${other}`, { name });
    await call('PATCH', `/${id}`, { closed: true });
    expect(await rename('qa chequing')).toMatchObject(
      taken(id, '“QA Chequing” is already the name of a closed account'),
    );
    await call('PATCH', `/${id}`, { closed: false, hidden: true });
    expect(await rename('qa chequing')).toMatchObject(
      taken(id, '“QA Chequing” is already the name of a hidden account'),
    );
    expect((await rename('OTHER  one')).body.name).toBe('OTHER one');
    expect((await rename('Other one')).status, 'its own name in another case').toBe(200);
  });

  it('stays with accounts that had it before, until it is changed', async () => {
    addAccount(db, { name: 'QA Chequing' });
    const { id } = addAccount(db, { name: 'QA Chequing' });
    const same = { name: 'QA Chequing', institution: 'Bank' };
    expect((await call('PATCH', `/${id}`, same)).status).toBe(200);
    expect((await call('PATCH', `/${id}`, { name: 'QA chequing' })).status).toBe(409);
  });
});

describe('creating', () => {
  it('keeps every detail and starts from the opening balance', async () => {
    const values = {
      name: 'Card',
      type: 'credit_card',
      institution: 'Copper Loon Bank',
      currency: 'USD',
      creditLimit: 500_000,
      interestRateBps: 1999,
      openingBalance: -12_345,
      openingDate: '2026-03-01',
    } as const;
    const id = await create(values);
    const { account } = await detail(id);
    expect(account).toMatchObject({
      ...values,
      id,
      kind: 'credit',
      balance: -12_345,
      closed: false,
      hidden: false,
      transactionCount: 0,
    });
  });

  it('needs only a name and a type, and then counts from zero in Canadian dollars', async () => {
    const id = await create({ name: '  Jar  ', type: 'cash', institution: ' ' });
    expect((await detail(id)).account).toMatchObject({
      name: 'Jar',
      institution: null,
      currency: 'CAD',
      balance: 0,
      openingBalance: null,
      openingDate: null,
    });
  });

  it('counts what was spent on the opening day itself', async () => {
    const accountId = await create({ openingBalance: 100_000, openingDate: today() });
    addTransaction(db, { accountId, amount: -2_500, date: today() }, 'manual');
    expect((await detail(accountId)).account).toMatchObject({
      balance: 97_500,
      openingBalance: 100_000,
      openingDate: today(),
    });
  });

  it('adds the account at the end of its group', async () => {
    addAccount(db, { name: 'First', sortOrder: 4 });
    addAccount(db, { name: 'Loan', type: 'loan', sortOrder: 9 });
    await create({ name: 'Another' });
    expect(names(await list())).toEqual(['First', 'Another', 'Loan']);
  });

  it.each([
    ['no name', { name: ' ' }],
    ['an unknown type', { type: 'brokerage' }],
    ['another currency', { currency: 'EUR' }],
    ['part of a cent', { openingBalance: 1.5, openingDate: '2026-03-01' }],
    ['an opening balance without its day', { openingBalance: 100 }],
    ['an opening day without its balance', { openingDate: '2026-03-01' }],
    ['a day that does not exist', { openingBalance: 100, openingDate: '2026-02-30' }],
    ['a day before 1900', { openingBalance: 100, openingDate: '1899-12-31' }],
    ['a negative limit', { type: 'credit_card', creditLimit: -1 }],
    ['a field it does not know', { balance: 5 }],
  ])('refuses %s', async (_, values) => {
    const { status, body } = await call('POST', '', { name: 'A', type: 'chequing', ...values });
    expect([status, body.error.code]).toEqual([400, 'validation']);
    expect(names(await list())).toEqual([]);
  });

  it('refuses a limit on an account that has none, and an opening day still to come', async () => {
    const limit = await call('POST', '', { name: 'A', type: 'savings', creditLimit: 100 });
    expect([limit.status, limit.body.error.code]).toEqual([422, 'no_credit_limit']);
    const openingDate = addDays(today(), 1);
    const late = await call('POST', '', {
      name: 'A',
      type: 'cash',
      openingBalance: 1,
      openingDate,
    });
    expect([late.status, late.body.error.code]).toEqual([422, 'future_date']);
    expect(names(await list()), 'nothing is left behind').toEqual([]);
  });
});

describe('the list', () => {
  it('groups by kind and never adds up different currencies', async () => {
    const opening = { openingDate: '2026-01-01' };
    await create({ name: 'Dollars', currency: 'USD', openingBalance: 7_000, ...opening });
    await create({ name: 'Bills', openingBalance: 10_000, ...opening });
    await create({ name: 'Savings', type: 'savings', openingBalance: 2_500, ...opening });
    await create({ name: 'Card', type: 'credit_card', openingBalance: -900, ...opening });
    const { groups } = await list();
    expect(groups.map(({ kind, subtotals }) => ({ kind, subtotals }))).toEqual([
      {
        kind: 'cash',
        subtotals: [
          { currency: 'CAD', balance: 12_500 },
          { currency: 'USD', balance: 7_000 },
        ],
      },
      { kind: 'credit', subtotals: [{ currency: 'CAD', balance: -900 }] },
    ]);
  });

  it('shows the last 90 days, ending with the balance today', async () => {
    const accountId = await create({ openingBalance: 500, openingDate: addDays(today(), -9) });
    addTransaction(db, { accountId, amount: 300, date: addDays(today(), -2) });
    addTransaction(db, { accountId, amount: 9_999, date: addDays(today(), 5) });
    const [group] = (await list()).groups;
    const { trend, balance } = group?.accounts[0] ?? { trend: [], balance: null };
    expect(balance).toBe(800);
    expect(trend).toHaveLength(90);
    expect(trend.slice(-4)).toEqual([500, 800, 800, 800]);
    expect(trend[0]).toBeNull();
  });

  it('shows zero for an account whose only record is still to come', async () => {
    const accountId = await create();
    addTransaction(db, { accountId, amount: 900, date: addDays(today(), 5) });
    expect((await list()).groups[0]?.accounts[0]).toMatchObject({ balance: 0 });
  });

  it('leaves closed and hidden accounts out, also of the subtotals, until asked', async () => {
    const opening = { openingBalance: 100, openingDate: '2026-01-01' };
    await create({ name: 'Open', ...opening });
    await call('PATCH', `/${await create({ name: 'Closed', ...opening })}`, { closed: true });
    await call('PATCH', `/${await create({ name: 'Hidden', ...opening })}`, { hidden: true });
    const short = await list();
    expect([names(short), short.hiddenCount]).toEqual([['Open'], 2]);
    expect(short.groups[0]?.subtotals).toEqual([{ currency: 'CAD', balance: 100 }]);
    const full = await list('?include=hidden');
    expect([names(full), full.hiddenCount]).toEqual([['Open', 'Closed', 'Hidden'], 2]);
    expect(full.groups[0]?.subtotals).toEqual([{ currency: 'CAD', balance: 300 }]);
    expect((await call('GET', '?include=all')).status).toBe(400);
  });

  it('counts a split once and leaves out what was deleted', async () => {
    const accountId = await create();
    addTransaction(db, { accountId, amount: -300, parts: [{ amount: -100 }, { amount: -200 }] });
    addTransaction(db, { accountId, amount: -50, deletedAt: '2026-03-11T00:00:00Z' });
    expect((await list()).groups[0]?.accounts[0]).toMatchObject({
      transactionCount: 1,
      balance: -300,
    });
  });

  it('groups every type the way the database does', () => {
    for (const type of accountTypes) expect(addAccount(db, { type }).kind).toBe(kindOf(type));
  });
});

describe('one account', () => {
  it('gives the balance on each day of a range', async () => {
    const accountId = await create({ openingBalance: 1_000, openingDate: '2026-03-02' });
    addTransaction(db, { accountId, amount: -400, date: '2026-03-03' });
    const { series, range } = await detail(accountId, '?from=2026-02-28&to=2026-03-04');
    expect(range).toEqual({ from: '2026-02-28', to: '2026-03-04' });
    expect(series).toEqual([
      { date: '2026-02-28', balance: null },
      { date: '2026-03-01', balance: 1_000 },
      { date: '2026-03-02', balance: 1_000 },
      { date: '2026-03-03', balance: 600 },
      { date: '2026-03-04', balance: 600 },
    ]);
  });

  it('spreads a long range over fewer days, and keeps the last one', async () => {
    const id = await create({ openingBalance: 1_000, openingDate: '2020-01-01' });
    const { series, range } = await detail(id);
    expect(range).toEqual({ from: '2019-12-31', to: today() });
    expect(series.length).toBeGreaterThan(90);
    expect(series.length).toBeLessThanOrEqual(180);
    expect(series.at(-1)).toEqual({ date: today(), balance: 1_000 });
    expect(series.every(({ balance }) => balance === 1_000)).toBe(true);
  });

  it('keeps every sampled day exact while the balance changes', async () => {
    const accountId = await create({ openingBalance: 0, openingDate: '2024-01-01' });
    for (let month = 1; month <= 12; month++) {
      const date = `2024-${String(month).padStart(2, '0')}-15`;
      addTransaction(db, { accountId, amount: month * 100, date });
    }
    const { series } = await detail(accountId, '?from=2024-01-01&to=2024-12-31');
    expect(series).toHaveLength(122);
    expect(series.map(({ date }) => date).slice(-2)).toEqual(['2024-12-28', '2024-12-31']);
    for (const { date, balance } of series) {
      const past = Number(date.slice(5, 7)) - Number(date.slice(8) < '15');
      expect(balance, date).toBe((past * (past + 1) * 100) / 2);
    }
  });

  it('starts with the first record that a balance is made of', async () => {
    const accountId = await create();
    const split = { accountId, amount: -500, date: '2026-01-10' };
    const deletedAt = '2026-02-01T12:00:00.000Z';
    const { id: parentId } = addTransaction(db, { ...split, deletedAt });
    // Left behind by its deleted split, so no balance has it.
    const part = addTransaction(db, split);
    db.update(transactions).set({ parentId }).where(eq(transactions.id, part.id)).run();
    addTransaction(db, { accountId, amount: -200, date: '2026-03-10' });
    const { range, series } = await detail(accountId, '?to=2026-03-11');
    expect(range).toEqual({ from: '2026-03-10', to: '2026-03-11' });
    expect(series.map(({ balance }) => balance)).toEqual([-200, -200]);
    // Asked for days before all of it, the last of them is the range.
    expect((await detail(accountId, '?to=2026-03-01')).range.from).toBe('2026-03-01');
  });

  it('starts today when the account has no records', async () => {
    const id = await create();
    expect((await detail(id)).series).toEqual([{ date: today(), balance: 0 }]);
  });

  it('refuses a range that ends before it starts, and an account it does not have', async () => {
    const id = await create();
    expect((await call('GET', `/${id}?from=2026-03-02&to=2026-03-01`)).status).toBe(400);
    expect((await call('GET', '/nonsense')).status).toBe(400);
    for (const [method, path, body] of [
      ['GET', '', undefined],
      ['PATCH', '', { hidden: true }],
      ['DELETE', '', { name: 'A' }],
      ['POST', '/corrections', { date: '2026-03-01', balance: 1 }],
    ] as const) {
      expect((await call(method, `/${newId()}${path}`, body)).status, method).toBe(404);
    }
  });
});

describe('changing', () => {
  it('changes what is sent and nothing else', async () => {
    const id = await create({ institution: 'Copper Loon Bank', interestRateBps: 100 });
    const { status } = await call('PATCH', `/${id}`, { name: 'Bills', excludeFromPlan: true });
    expect(status).toBe(200);
    expect((await detail(id)).account).toMatchObject({
      name: 'Bills',
      institution: 'Copper Loon Bank',
      interestRateBps: 100,
      excludeFromPlan: true,
      excludeFromReports: false,
      excludeFromNetWorth: false,
    });
    await call('PATCH', `/${id}`, { excludeFromReports: true, excludeFromNetWorth: true });
    expect((await detail(id)).account).toMatchObject({
      excludeFromPlan: true,
      excludeFromReports: true,
      excludeFromNetWorth: true,
    });
  });

  it('accepts a change of nothing', async () => {
    expect((await call('PATCH', `/${await create()}`, {})).status).toBe(200);
  });

  it('closes and reopens, which the pickers follow', async () => {
    const id = await create();
    const picked = async (query: string) => {
      const response = await app.request(`/api/reference${query}`);
      return ((await response.json()) as Reference).accounts.map(({ closed }) => closed);
    };
    await call('PATCH', `/${id}`, { closed: true });
    expect(await picked('')).toEqual([]);
    expect(await picked('?include=hidden')).toEqual([true]);
    expect((await detail(id)).account.closed).toBe(true);
    await call('PATCH', `/${id}`, { closed: false });
    expect(await picked('')).toEqual([false]);
  });

  it('drops the limit and moves to the end of the new group when the kind changes', async () => {
    await create({ name: 'Savings', type: 'savings' });
    const id = await create({ name: 'Card', type: 'credit_card', creditLimit: 5_000 });
    await call('PATCH', `/${id}`, { type: 'chequing' });
    expect((await detail(id)).account).toMatchObject({ kind: 'cash', creditLimit: null });
    expect(names(await list())).toEqual(['Savings', 'Card']);
    const { status } = await call('PATCH', `/${id}`, { creditLimit: 100 });
    expect(status).toBe(422);
  });

  it('moves, corrects and removes the opening balance', async () => {
    const accountId = await create({ openingBalance: 1_000, openingDate: '2026-03-05' });
    addTransaction(db, { accountId, amount: -100, date: '2026-03-05' });
    await call('PATCH', `/${accountId}`, { openingBalance: 5_000, openingDate: '2026-03-01' });
    expect((await detail(accountId)).account).toMatchObject({
      openingBalance: 5_000,
      openingDate: '2026-03-01',
      balance: 4_900,
    });
    expect(db.select().from(anchors).all()).toHaveLength(1);
    await call('PATCH', `/${accountId}`, { openingBalance: null, openingDate: null });
    expect((await detail(accountId)).account).toMatchObject({
      openingBalance: null,
      balance: -100,
    });
  });

  it('refuses an opening balance from after a balance that is already known', async () => {
    const id = await create();
    saveAnchor(db, { accountId: id, date: '2026-03-10', balance: 700, source: 'import' });
    for (const openingDate of ['2026-03-11', '2026-03-20']) {
      const change = { name: 'New name', openingBalance: 1, openingDate };
      const { status, body } = await call('PATCH', `/${id}`, change);
      expect([status, body.error.code]).toEqual([422, 'balance_known']);
      expect(body.error.message).toMatch(/^The balance on Mar 10, 2026 is already known/);
    }
    expect((await detail(id)).account).toMatchObject({ name: 'Everyday', balance: 700 });
  });

  it('can still be edited when a bank later reports an older balance', async () => {
    const opening = { openingBalance: 1_000, openingDate: '2026-03-05' };
    const id = await create(opening);
    saveAnchor(db, { accountId: id, date: '2026-02-01', balance: 700, source: 'import' });
    expect((await call('PATCH', `/${id}`, { name: 'Bills', ...opening })).status).toBe(200);
    // A new amount for the same day as well. Only another day would need permission.
    expect((await call('PATCH', `/${id}`, { ...opening, openingBalance: 900 })).status).toBe(200);
    expect((await detail(id)).account).toMatchObject({ openingBalance: 900, balance: 900 });
    const later = { openingBalance: 900, openingDate: '2026-03-06' };
    expect((await call('PATCH', `/${id}`, later)).status).toBe(422);
  });
});

describe('another currency', () => {
  const toDollars = (id: string, rest: object = {}) =>
    call('PATCH', `/${id}`, { currency: 'USD', ...rest });
  const currencyOf = async (id: string) => (await detail(id)).account.currency;
  /** Links two transactions, or parts, of 50.00. */
  function transfer(from: string, to: string) {
    const [out, into] = [
      addTransaction(db, { accountId: from, amount: -5_000 }),
      addTransaction(db, { accountId: to, amount: 5_000 }),
    ];
    db.insert(transfers).values({ outTransactionId: out.id, inTransactionId: into.id }).run();
    return { out, into };
  }

  it('is free for an account without transactions', async () => {
    const id = await create({ openingBalance: 1_000, openingDate: '2026-03-01' });
    expect((await toDollars(id)).status).toBe(200);
    expect(await currencyOf(id)).toBe('USD');
  });

  it('is asked about for transactions in the bin too, which can come back', async () => {
    const id = await create();
    const deletedAt = '2026-03-02T12:00:00.000Z';
    const binned = addTransaction(db, { accountId: id, amount: -5_000, deletedAt }).id;
    const asked = async () => {
      const { status, body } = await toDollars(id);
      expect([status, body.error.code]).toEqual([409, 'currency_in_use']);
      return body.error.details;
    };
    expect(await asked()).toEqual({ transactions: 1, inBin: 1, transfers: 0 });
    expect(await currencyOf(id)).toBe('CAD');
    addTransaction(db, { accountId: id, amount: -300 });
    expect(await asked()).toEqual({ transactions: 2, inBin: 1, transfers: 0 });

    expect((await toDollars(id, { currencyConfirmed: true })).status).toBe(200);
    const { ok } = await app.request(`/api/transactions/${binned}/restore`, { method: 'POST' });
    expect(ok).toBe(true);
    expect((await detail(id)).account).toMatchObject({ currency: 'USD', balance: -5_300 });
  });

  it('is refused for one with transactions, until the owner confirms it', async () => {
    const id = await create();
    const parts = [{ amount: -100 }, { amount: -200 }];
    addTransaction(db, { accountId: id, amount: -300, parts });
    for (const rest of [{}, { currencyConfirmed: false }]) {
      const { status, body } = await toDollars(id, { name: 'Dollars', ...rest });
      expect([status, body.error.code]).toEqual([409, 'currency_in_use']);
      expect(body.error.details).toEqual({ transactions: 1, transfers: 0 });
    }
    expect((await detail(id)).account).toMatchObject({ name: 'Everyday', currency: 'CAD' });

    const { status, body } = await toDollars(id, { currencyConfirmed: true });
    expect(status).toBe(200);
    expect(body).toMatchObject({ currency: 'USD', balance: -300 });
  });

  it('asks nothing when the currency stays', async () => {
    const id = await create();
    addTransaction(db, { accountId: id, amount: -300 });
    const same = await call('PATCH', `/${id}`, { currency: 'CAD', name: 'Bills' });
    expect(same.status).toBe(200);
  });

  it('counts the transfers that then are between two currencies', async () => {
    const [id, savings] = [await create(), await create({ name: 'Savings' })];
    const dollars = await create({ name: 'Dollars', currency: 'USD' });
    transfer(id, savings);
    transfer(savings, id);
    // One that is so already, and one whose other side is gone.
    transfer(id, dollars);
    const { into } = transfer(id, savings);
    const deletedAt = '2026-03-02T12:00:00.000Z';
    db.update(transactions).set({ deletedAt }).where(eq(transactions.id, into.id)).run();
    expect((await toDollars(id)).body.error.details).toEqual({ transactions: 4, transfers: 2 });
  });

  it('counts a transfer that is linked to a part of a split', async () => {
    const [id, savings] = [await create(), await create({ name: 'Savings' })];
    const parts = [{ amount: -5_000 }, { amount: -200 }];
    const split = addTransaction(db, { accountId: id, amount: -5_200, parts });
    const isPart = and(eq(transactions.parentId, split.id), eq(transactions.amount, -5_000));
    const part = db.select().from(transactions).where(isPart).get();
    const into = addTransaction(db, { accountId: savings, amount: 5_000 });
    db.insert(transfers)
      .values({ outTransactionId: part?.id ?? '', inTransactionId: into.id })
      .run();
    expect((await toDollars(id)).body.error.details).toEqual({ transactions: 1, transfers: 1 });
    expect((await toDollars(savings)).body.error.details).toEqual({
      transactions: 1,
      transfers: 1,
    });
  });

  it('counts the transfers that then have two amounts in one currency', async () => {
    const id = await create();
    const dollars = await create({ name: 'Dollars', currency: 'USD' });
    // Two that have the same figure by chance still match.
    transfer(id, dollars);
    const { into } = transfer(id, dollars);
    db.update(transactions).set({ amount: 3_600 }).where(eq(transactions.id, into.id)).run();
    const counted = { transactions: 2, transfers: 0, unequalTransfers: 1 };
    expect((await toDollars(id)).body.error.details).toEqual(counted);
  });

  /** Something due on one account that a transaction on another one paid, `days` one after the other. */
  function paid(
    dueOn: string,
    paidFrom: string,
    { endDate = null as string | null, days = ['2026-03-01'] } = {},
  ) {
    const seriesId = db
      .insert(recurringSeries)
      .values({
        ...{ name: 'Rent', kind: 'bill', amount: -5_000, accountId: dueOn, endDate },
        ...{ schedule: { every: 'month', interval: 1, days: [1] }, startDate: '2026-01-01' },
      } as typeof recurringSeries.$inferInsert)
      .returning()
      .get().id;
    return days.map((day) => {
      const occurrence = db
        .insert(recurringOccurrences)
        .values({ seriesId, scheduledDate: day, dueDate: day, status: 'paid' })
        .returning()
        .get();
      const { id: paymentId } = addTransaction(db, { accountId: paidFrom, amount: -5_000 });
      db.update(transactions)
        .set({ recurringOccurrenceId: occurrence.id })
        .where(eq(transactions.id, paymentId))
        .run();
      return occurrence.id;
    });
  }

  it('counts what repeats and is then paid in another currency', async () => {
    const [id, joint] = [await create(), await create({ name: 'Joint' })];
    const lost = [...paid(joint, id), ...paid(id, joint)];
    // One that stays in one account, and one that is over, which is not open again.
    const [kept, over] = [paid(id, id), paid(joint, id, { endDate: '2026-02-15' })].flat();
    const counted = { transactions: 3, transfers: 0, reopened: 2 };
    expect((await toDollars(id)).body.error.details).toEqual(counted);

    await toDollars(id, { currencyConfirmed: true });
    const statusOf = (one: string) =>
      db.select().from(recurringOccurrences).where(eq(recurringOccurrences.id, one)).get()?.status;
    expect(lost.map(statusOf)).toEqual(['open', 'open']);
    expect([kept, over].map((one) => statusOf(one as string))).toEqual(['paid', 'dismissed']);
  });

  it('counts each payment of one thing that repeats', async () => {
    const [id, joint] = [await create(), await create({ name: 'Joint' })];
    paid(joint, id, { days: ['2026-01-01', '2026-02-01', '2026-03-01'] });
    const counted = { transactions: 3, transfers: 0, reopened: 3 };
    expect((await toDollars(id)).body.error.details).toEqual(counted);
  });

  it('counts nothing of an account that changed before', async () => {
    const [id, joint] = [await create(), await create({ name: 'Joint' })];
    const other = await create({ name: 'Other' });
    paid(joint, id);
    addTransaction(db, { accountId: other, amount: -300 });
    // Without the settling that a change by the owner brings along.
    db.update(accounts).set({ currency: 'USD' }).where(eq(accounts.id, id)).run();
    expect((await toDollars(other)).body.error.details).toEqual({ transactions: 1, transfers: 0 });
  });

  it('asks nothing for an account whose bill another one paid, and opens that again', async () => {
    const [id, joint] = [await create(), await create({ name: 'Joint' })];
    const [bill] = paid(id, joint);
    expect((await toDollars(id)).status).toBe(200);
    const isIt = eq(recurringOccurrences.id, bill ?? '');
    expect(db.select().from(recurringOccurrences).where(isIt).get()?.status).toBe('open');
  });

  it('is refused for its goals before anything is asked about its transactions', async () => {
    const id = await create();
    addTransaction(db, { accountId: id, amount: 5_000 });
    const values = { name: 'Bike', targetAmount: 10_000, startDate: '2026-03-01' };
    const goalId = db.insert(goals).values(values).returning().get().id;
    db.insert(goalEntries)
      .values({ goalId, accountId: id, date: '2026-03-01', amount: 2_000, kind: 'contribute' })
      .run();
    for (const rest of [{}, { currencyConfirmed: true }]) {
      const { status, body } = await toDollars(id, rest);
      expect([status, body.error.code]).toEqual([422, 'used_by_goals']);
    }
    expect(await currencyOf(id)).toBe('CAD');
  });
});

describe('reordering', () => {
  it('keeps the new order, and the place of those it was not told about', async () => {
    const ids: Record<string, string> = {};
    for (const name of ['A', 'B', 'C', 'D']) ids[name] = await create({ name });
    await call('PATCH', `/${ids.B}`, { hidden: true });
    const { status } = await call('PUT', '/order', {
      kind: 'cash',
      accountIds: [ids.D, ids.A, ids.C],
    });
    expect(status).toBe(204);
    expect(names(await list())).toEqual(['D', 'A', 'C']);
    expect(names(await list('?include=hidden'))).toEqual(['D', 'B', 'A', 'C']);
  });

  it('refuses accounts of another group, unknown ones and repeats', async () => {
    const cash = await create();
    const card = await create({ name: 'Card', type: 'credit_card' });
    const order = (accountIds: string[]) => call('PUT', '/order', { kind: 'cash', accountIds });
    expect((await order([cash, card])).status).toBe(422);
    expect((await order([cash, newId()])).status).toBe(422);
    expect((await order([cash, cash])).status).toBe(400);
  });
});

describe('correcting the balance', () => {
  const correct = (id: string, date: string, balance: number) =>
    call('POST', `/${id}/corrections`, { date, balance });

  it('holds from the end of its day, until it is removed', async () => {
    const accountId = await create({ openingBalance: 1_000, openingDate: '2026-03-01' });
    addTransaction(db, { accountId, amount: -100, date: '2026-03-10' });
    addTransaction(db, { accountId, amount: -10, date: '2026-03-11' });
    const { status, body } = await correct(accountId, '2026-03-10', 850);
    expect(status).toBe(201);
    expect(accountBalance(db, accountId, '2026-03-09')).toBe(1_000);
    expect(accountBalance(db, accountId, '2026-03-10')).toBe(850);
    expect((await detail(accountId)).account.balance).toBe(840);

    const { id } = body as BalanceCorrection;
    expect((await detail(accountId)).corrections).toEqual([
      { id, date: '2026-03-10', balance: 850, source: 'manual' },
    ]);
    expect((await call('DELETE', `/${accountId}/corrections/${id}`)).status).toBe(204);
    expect((await detail(accountId)).account.balance).toBe(890);
  });

  it('replaces an earlier one for the day, and lists the latest first', async () => {
    const id = await create();
    await correct(id, '2026-03-10', 1);
    await correct(id, '2026-03-12', 2);
    await correct(id, '2026-03-10', 3);
    expect((await detail(id)).corrections).toMatchObject([
      { date: '2026-03-12', balance: 2 },
      { date: '2026-03-10', balance: 3 },
    ]);
  });

  it('never takes the place of the opening balance or of what a bank reported', async () => {
    const id = await create({ openingBalance: 1_000, openingDate: '2026-03-02' });
    saveAnchor(db, { accountId: id, date: '2026-03-10', balance: 700, source: 'sync' });
    const { message } = (await correct(id, '2026-02-20', 5)).body.error;
    expect(message).toMatch(/^This account opens on Mar 2, 2026\./);
    const codes = [];
    for (const date of ['2026-02-20', '2026-03-01', '2026-03-10', addDays(today(), 1)]) {
      const { status, body } = await correct(id, date, 5);
      codes.push([status, body.error.code]);
    }
    expect(codes).toEqual([
      [422, 'before_opening'],
      [422, 'before_opening'],
      [422, 'balance_known'],
      [422, 'future_date'],
    ]);
    expect((await correct(id, '2026-03-02', 5)).status, 'the opening day itself').toBe(201);
  });

  it('can fall between an older bank balance and the opening day', async () => {
    const id = await create({ openingBalance: 1_000, openingDate: '2026-03-02' });
    saveAnchor(db, { accountId: id, date: '2026-02-10', balance: 700, source: 'import' });
    expect((await correct(id, '2026-02-09', 5)).body.error.code).toBe('before_opening');
    expect((await correct(id, '2026-02-10', 5)).body.error.code).toBe('balance_known');
    expect((await correct(id, '2026-02-20', 650)).status).toBe(201);
    expect((await correct(id, '2026-03-01', 5)).body.error.code).toBe('before_opening');
    expect((await detail(id)).account).toMatchObject({ openingBalance: 1_000, balance: 1_000 });
  });

  it('is not from before 1900', async () => {
    expect((await correct(await create(), '1899-12-31', 5)).status).toBe(400);
  });

  it('is listed with the balances from imports, but not with the others', async () => {
    const id = await create({ openingBalance: 1_000, openingDate: '2026-03-02' });
    await correct(id, '2026-03-10', 1);
    saveAnchor(db, { accountId: id, date: '2026-03-11', balance: 2, source: 'import' });
    saveAnchor(db, { accountId: id, date: '2026-03-12', balance: 3, source: 'sync' });
    const other = await create({ name: 'Other' });
    saveAnchor(db, { accountId: other, date: '2026-03-13', balance: 4, source: 'import' });
    expect((await detail(id)).corrections).toMatchObject([
      { date: '2026-03-11', balance: 2, source: 'import' },
      { date: '2026-03-10', balance: 1, source: 'manual' },
    ]);
  });

  it('removes only the corrections of the owner on that account', async () => {
    const id = await create({ openingBalance: 1_000, openingDate: '2026-03-02' });
    saveAnchor(db, { accountId: id, date: '2026-03-10', balance: 700, source: 'import' });
    for (const known of db.select().from(anchors).all()) {
      expect((await call('DELETE', `/${id}/corrections/${known.id}`)).status).toBe(404);
    }
    const other = await create({ name: 'Other' });
    const { body } = await correct(other, yesterday, 5);
    expect((await call('DELETE', `/${id}/corrections/${body.id}`)).status).toBe(404);
    expect(db.select().from(anchors).all()).toHaveLength(3);
  });
});

/** The transactions other features hear of while something is done. */
async function changedBy(work: () => Promise<unknown>): Promise<string[]> {
  const changed: string[] = [];
  const stop = registerListener(
    'transactions.changed',
    ({ transactionIds }) => void changed.push(...transactionIds),
    { name: 'test.accounts', phase: 'notify' },
  );
  await work();
  stop();
  return changed;
}

describe('money set aside for goals', () => {
  function addGoal(accountId: string, amount: number) {
    const values = { name: 'Bike', targetAmount: 50_000, startDate: '2026-03-01', accountId };
    const goalId = db.insert(goals).values(values).returning().get().id;
    const row = { goalId, accountId, date: '2026-03-01' };
    db.insert(goalEntries)
      .values([
        { ...row, kind: 'opening', amount },
        { ...row, kind: 'withdraw_spent', amount: 1_000 },
      ])
      .run();
  }

  it('is taken off what is available, and not off the balance', async () => {
    const id = await create({ openingBalance: 20_000, openingDate: '2026-01-01' });
    await create({ name: 'Other', openingBalance: 500, openingDate: '2026-01-01' });
    addGoal(id, 6_000);
    addGoal(id, 3_000);
    const expected = { balance: 20_000, setAside: 7_000, available: 13_000 };
    expect((await detail(id)).account).toMatchObject({ ...expected, goals: ['Bike', 'Bike'] });
    const [group] = (await list()).groups;
    expect(group?.accounts).toMatchObject([expected, { setAside: 0, available: 500, goals: [] }]);
    expect(group?.subtotals).toEqual([{ currency: 'CAD', balance: 20_500 }]);
  });

  it('names no goal that only takes its contributions from it, as it would lose nothing', async () => {
    const [id, other] = [await create(), await create({ name: 'Other' })];
    addGoal(id, 6_000);
    db.update(goals).set({ accountId: other }).run();
    expect((await detail(other)).account.goals).toEqual([]);
    expect((await detail(id)).account.goals).toEqual(['Bike']);
    // Both keep their currency for it all the same.
    for (const account of [id, other]) {
      expect((await call('PATCH', `/${account}`, { currency: 'USD' })).status).toBe(422);
    }
  });

  it('keeps the currency and the kind of the account, until it is deleted', async () => {
    const id = await create();
    addGoal(id, 6_000);
    for (const change of [{ currency: 'USD' }, { type: 'credit_card' }]) {
      const { status, body } = await call('PATCH', `/${id}`, change);
      expect([status, body.error.code]).toEqual([422, 'used_by_goals']);
    }
    expect((await call('PATCH', `/${id}`, { type: 'savings', name: 'New' })).status).toBe(200);
    expect((await call('DELETE', `/${id}`, { name: 'New' })).status).toBe(204);
    expect(db.select().from(goalEntries).all()).toEqual([]);
    expect(db.select().from(goals).all()).toMatchObject([{ name: 'Bike', accountId: null }]);
  });
});

describe('deleting', () => {
  it('needs the exact name', async () => {
    const id = await create();
    for (const name of ['', 'everyday', 'Everyday 2']) {
      const { status, body } = await call('DELETE', `/${id}`, { name });
      expect([status, body.error.code]).toEqual([422, 'name_mismatch']);
    }
    expect((await call('DELETE', `/${id}`, {})).status).toBe(400);
    expect(names(await list())).toEqual(['Everyday']);
  });

  it('removes the transactions, split parts and balances of that account only', async () => {
    const accountId = await create({ openingBalance: 5, openingDate: '2026-03-01' });
    const other = await create({ name: 'Other', openingBalance: 7, openingDate: '2026-03-01' });
    const parts = [{ amount: -100 }, { amount: -200 }];
    addTransaction(db, { accountId, amount: -300, parts });
    addTransaction(db, { accountId, amount: -1, deletedAt: '2026-03-11T00:00:00Z' });
    const kept = addTransaction(db, { accountId: other, amount: -300, parts });
    expect((await call('DELETE', `/${accountId}`, { name: 'Everyday' })).status).toBe(204);
    expect((await call('GET', `/${accountId}`)).status).toBe(404);
    const rows = db.select().from(transactions).all();
    expect(rows.map((row) => row.parentId ?? row.id)).toEqual([kept.id, kept.id, kept.id]);
    expect(db.select().from(anchors).all()).toMatchObject([{ accountId: other }]);
  });

  it('keeps the other side of a transfer, still a transfer but no longer linked', async () => {
    const accountId = await create();
    const other = await create({ name: 'Other' });
    const category = addCategory(db, 'Transfer', { kind: 'transfer', systemKey: 'transfer' });
    const common = { categoryId: category.id };
    const out = addTransaction(db, { ...common, accountId: other, amount: -500 });
    const into = addTransaction(db, { ...common, accountId, amount: 500 });
    // One part of a split can be a side as well.
    const split = addTransaction(db, {
      accountId: other,
      amount: -90,
      parts: [{ ...common, amount: -50 }, { amount: -40 }],
    });
    const part = db.select().from(transactions).where(eq(transactions.amount, -50)).get();
    const intoToo = addTransaction(db, { ...common, accountId, amount: 50 });
    db.insert(transfers)
      .values([
        { outTransactionId: out.id, inTransactionId: into.id },
        { outTransactionId: part?.id ?? '', inTransactionId: intoToo.id },
      ])
      .run();

    const changed = await changedBy(() => call('DELETE', `/${accountId}`, { name: 'Everyday' }));

    expect(db.select().from(transfers).all()).toEqual([]);
    expect(accountBalance(db, other, today())).toBe(-590);
    const left = db.select().from(transactions).where(eq(transactions.id, out.id)).get();
    expect(left).toMatchObject({ categoryId: category.id, excludeFromReports: true });
    // Other features hear of both the removed transactions and the ones that lost their link.
    expect(changed.toSorted()).toEqual([out.id, into.id, split.id, intoToo.id].toSorted());
  });

  it('takes along what repeats from or into the account, and tells whose payments that frees', async () => {
    const accountId = await create();
    const other = await create({ name: 'Other' });
    const common = { amount: -5, schedule: { every: 'once' }, startDate: today() } as const;
    const addSeries = (values: Pick<typeof recurringSeries.$inferInsert, 'name' | 'accountId'>) =>
      db
        .insert(recurringSeries)
        .values({ kind: 'transfer', ...common, ...values, toAccountId: accountId })
        .returning()
        .get();
    addSeries({ name: 'Rent', accountId });
    const { id: seriesId } = addSeries({ name: 'Weekly saving', accountId: other });
    const occurrence = db
      .insert(recurringOccurrences)
      .values({ seriesId, scheduledDate: today(), dueDate: today() })
      .returning()
      .get();
    const paid = addTransaction(db, {
      accountId: other,
      amount: -5,
      recurringOccurrenceId: occurrence.id,
    });
    expect((await detail(accountId)).account.recurring).toEqual(['Rent', 'Weekly saving']);
    expect((await detail(other)).account.recurring).toEqual(['Weekly saving']);

    const changed = await changedBy(() => call('DELETE', `/${accountId}`, { name: 'Everyday' }));
    expect(db.select().from(recurringSeries).all()).toEqual([]);
    expect(changed).toEqual([paid.id]);
  });

  it('leaves nothing behind that points at the account', async () => {
    const accountId = await create();
    const tag = addTag(db, 'Trip');
    addTransaction(db, {
      accountId,
      amount: -300,
      tagIds: [tag.id],
      externalIds: [{ source: 'file', externalId: 'A1' }],
      parts: [{ amount: -100, tagIds: [tag.id] }, { amount: -200 }],
    });
    db.insert(importTombstones).values({ accountId, source: 'file', externalId: 'A2' }).run();
    await call('DELETE', `/${accountId}`, { name: 'Everyday' });
    for (const table of [
      transactions,
      transactionTags,
      transactionExternalIds,
      importTombstones,
      anchors,
    ]) {
      expect(db.select().from(table).all()).toEqual([]);
    }
    expect(db.select().from(tags).all()).toHaveLength(1);
    expect(db.all(sql`pragma foreign_key_check`)).toEqual([]);
  });
});
