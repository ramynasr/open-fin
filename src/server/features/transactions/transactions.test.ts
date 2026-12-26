import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import type { Db } from '../../../db/client.ts';
import {
  attachments,
  payees,
  transactions as table,
  transactionTags,
  transfers,
} from '../../../db/schema/index.ts';
import { today } from '../../../shared/dates.ts';
import { newId } from '../../../shared/ids.ts';
import type {
  RestoredTransaction,
  Transaction,
  TransactionPage,
  TransactionTotals,
} from '../../../shared/transactions.ts';
import { saveAnchor, setOpeningBalance } from '../../lib/anchors.ts';
import { registerListener } from '../../lib/hooks.ts';
import { accountBalance, ledgerLines, totalsOf } from '../../lib/ledger.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
  testApp,
} from '../../lib/testing.ts';

let db: Db;
let app: ReturnType<typeof testApp>['app'];
let everyday: string;
beforeEach(() => {
  ({ db, app } = testApp());
  everyday = addAccount(db, { name: 'Everyday' }).id;
});

const add = (values: Partial<Parameters<typeof addTransaction>[1]> = {}) =>
  addTransaction(db, { accountId: everyday, amount: -1000, ...values });

async function call<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
  status = 200,
): Promise<T> {
  const response = await app.request(`/api/transactions${path}`, {
    method,
    ...(body !== undefined && {
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }),
  });
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return JSON.parse(text || 'null');
}
const list = (query: Record<string, string> = {}) =>
  call<TransactionPage>('GET', `?${new URLSearchParams(query)}`);
const totals = (query: Record<string, string> = {}) =>
  call<TransactionTotals>('GET', `/totals?${new URLSearchParams(query)}`);
const read = (id: string) => call<Transaction>('GET', `/${id}`);

const linkUp = (outTransactionId: string, inTransactionId: string) =>
  db.insert(transfers).values({ outTransactionId, inTransactionId }).returning().get();

/** The notes of every row, a page at a time. `between` runs after each page. */
async function walk(query: Record<string, string>, limit: number, between = () => {}) {
  const notes: (string | null)[] = [];
  let cursor: string | null = null;
  do {
    const page: TransactionPage = await list({
      ...query,
      limit: String(limit),
      ...(cursor && { cursor }),
    });
    expect(page.items.length).toBeLessThanOrEqual(limit);
    notes.push(...page.items.map((row) => row.notes));
    cursor = page.nextCursor;
    between();
  } while (cursor);
  return notes;
}

/** Collects what `transactions.changed` tells later features during one test. */
function heard() {
  const events: { transactionIds: string[]; source: string }[] = [];
  const stop = registerListener(
    'transactions.changed',
    ({ transactionIds, source }) => void events.push({ transactionIds, source }),
    { name: 'test', phase: 'notify' },
  );
  onTestFinished(stop);
  return events;
}

const manualFieldsOf = (id: string) =>
  db.select().from(table).where(eq(table.id, id)).get()?.manualFields;

describe('the list', () => {
  it('gives each transaction once, with its parts, tags and the other side of a transfer', async () => {
    const [food, home] = [addCategory(db, 'Food'), addCategory(db, 'Home')];
    const [trip, work] = [addTag(db, 'Trip'), addTag(db, 'Work')];
    const savings = addAccount(db, { name: 'Savings' });
    const shop = addPayee(db, 'Corner Shop');
    const split = add({
      date: '2026-03-03',
      amount: -900,
      payeeId: shop.id,
      originalDescription: 'CORNER SHOP 12',
      tagIds: [trip.id],
      parts: [
        { amount: -600, categoryId: food.id, notes: 'Bread', tagIds: [work.id] },
        { amount: -300, categoryId: home.id, excludeFromReports: true },
      ],
    });
    const out = add({ date: '2026-03-02', amount: -500 });
    const into = add({ date: '2026-03-01', amount: 500, accountId: savings.id });
    const link = linkUp(out.id, into.id);

    const { items, nextCursor } = await list();
    expect(nextCursor).toBeNull();
    expect(items.map((row) => row.id)).toEqual([split.id, out.id, into.id]);
    expect(items[0]).toMatchObject({
      accountId: everyday,
      amount: -900,
      matchedAmount: -900,
      payeeId: shop.id,
      payeeName: 'Corner Shop',
      originalDescription: 'CORNER SHOP 12',
      categoryId: null,
      tagIds: [trip.id],
      transfer: null,
      parts: [
        { amount: -600, categoryId: food.id, notes: 'Bread', tagIds: [work.id] },
        { amount: -300, categoryId: home.id, notes: null, tagIds: [], excludeFromReports: true },
      ],
    });
    expect(items[1]).toMatchObject({
      parts: [],
      transfer: { id: link.id, transactionId: into.id, accountId: savings.id },
    });
    expect(items[2]?.transfer).toEqual({
      id: link.id,
      transactionId: out.id,
      partId: null,
      accountId: everyday,
      mirrorsAmount: true,
    });
  });

  it('has the currency of its account on each transaction', async () => {
    const abroad = addAccount(db, { name: 'Abroad', currency: 'USD' }).id;
    const there = add({ accountId: abroad, date: '2026-03-02' });
    add({ date: '2026-03-01' });
    const { items } = await list();
    expect(items.map(({ currency }) => currency)).toEqual(['USD', 'CAD']);
    expect((await call<Transaction>('GET', `/${there.id}`)).currency).toBe('USD');
  });

  it('says how many files each has, and finds those with any', async () => {
    const [none, split] = [add(), add({ parts: [{ amount: -400 }, { amount: -600 }] })];
    for (const storageKey of ['a', 'b']) {
      const file = { transactionId: split.id, fileName: 'a.pdf', mimeType: 'application/pdf' };
      db.insert(attachments)
        .values({ ...file, size: 1, storageKey })
        .run();
    }
    const found = async (query: Record<string, string>) =>
      (await list(query)).items.map(({ id, files }) => [id, files]);
    expect(await found({ files: 'yes' })).toEqual([[split.id, 2]]);
    expect(await found({ files: 'no' })).toEqual([[none.id, 0]]);
    expect(await totals({ files: 'yes' })).toMatchObject({ count: 1, partly: 0 });
    expect((await read(split.id)).files).toBe(2);
  });

  it('names the split when the other side of a transfer is a part of one', async () => {
    const savings = addAccount(db, { name: 'Savings' }).id;
    const split = await read(add({ parts: [{ amount: -400 }, { amount: -600 }] }).id);
    const into = add({ amount: 400, accountId: savings });
    const partId = split.parts[0]?.id as string;
    linkUp(partId, into.id);
    expect((await read(into.id)).transfer).toMatchObject({
      transactionId: split.id,
      partId,
      accountId: everyday,
    });
  });

  it('leaves out what is deleted', async () => {
    add({ notes: 'kept' });
    add({ notes: 'gone', deletedAt: '2026-03-11T00:00:00Z' });
    expect(await walk({}, 10)).toEqual(['kept']);
    expect((await totals()).count).toBe(1);
  });

  it('counts only the parts of a split that match, in the row and in the totals', async () => {
    const [food, home] = [addCategory(db, 'Food'), addCategory(db, 'Home')];
    add({
      amount: -1000,
      parts: [
        { amount: -700, categoryId: food.id },
        { amount: -500, categoryId: home.id },
        { amount: 200, categoryId: food.id },
      ],
    });
    add({ amount: -50, categoryId: food.id });
    const all = { in: 200, out: -1250, net: -1050 };
    expect((await totals()).currencies, 'each part by its own sign').toMatchObject([all]);
    const { items } = await list({ category: food.id });
    expect(items.map((row) => [row.amount, row.matchedAmount])).toEqual(
      expect.arrayContaining([
        [-1000, -500],
        [-50, -50],
      ]),
    );
    const [whole] = (await list({ account: everyday, sort: 'amount', order: 'asc' })).items;
    const [groceries, , refund] = whole?.parts ?? [];
    expect(whole?.matchedPartIds, 'every part').toBeNull();
    expect(items.map((row) => row.matchedPartIds)).toEqual(
      expect.arrayContaining([[groceries?.id, refund?.id], null]),
    );
    expect(await totals({ category: food.id })).toEqual({
      count: 2,
      partly: 1,
      currencies: [{ currency: 'CAD', count: 2, in: 200, out: -750, net: -550 }],
    });
  });

  it('has the net of a report, as long as nothing that matches is excluded', async () => {
    const [food, pay] = [addCategory(db, 'Food').id, addCategory(db, 'Pay', { kind: 'income' }).id];
    const parts = [
      { amount: 9000, categoryId: pay },
      { amount: -2000, categoryId: food },
    ];
    add({ amount: 7000, parts });
    add({ amount: -500, categoryId: food });
    const report = () => totalsOf(ledgerLines(db, { scope: 'reports' }))[0]?.net;
    expect((await totals()).currencies).toMatchObject([{ in: 9000, out: -2500, net: 6500 }]);
    expect(report()).toBe(6500);
    add({ amount: -300, excludeFromReports: true });
    expect((await totals()).currencies).toMatchObject([{ net: 6200 }]);
    expect(report()).toBe(6500);
  });

  it('keeps the totals of each currency apart, the default one first', async () => {
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' });
    add({ accountId: dollars.id, amount: 700 });
    add({ amount: -300 });
    add({ amount: 1000, excludeFromReports: true });
    expect(await totals()).toEqual({
      count: 3,
      partly: 0,
      currencies: [
        { currency: 'CAD', count: 2, in: 1000, out: -300, net: 700 },
        { currency: 'USD', count: 1, in: 700, out: 0, net: 700 },
      ],
    });
    expect(await totals({ q: 'nothing like it' })).toEqual({ count: 0, partly: 0, currencies: [] });
  });
});

describe('every filter', () => {
  const ids: Record<string, string> = {};
  beforeEach(() => {
    const card = addAccount(db, { name: 'Card', type: 'credit_card' });
    const food = addCategory(db, 'Food');
    const snacks = addCategory(db, 'Snacks', { parentId: food.id });
    const pay = addCategory(db, 'Pay', { kind: 'income' });
    const moved = addCategory(db, 'Moved', { kind: 'transfer' });
    const trip = addTag(db, 'Trip');
    const cafe = addPayee(db, 'Café Étoile');
    Object.assign(ids, { everyday, card: card.id, food: food.id, snacks: snacks.id });
    Object.assign(ids, { pay: pay.id, trip: trip.id, cafe: cafe.id });
    add({ notes: 'a', date: '2026-01-05', categoryId: food.id, payeeId: cafe.id });
    add({ notes: 'b', date: '2026-01-04', categoryId: snacks.id, amount: -2000, flag: 'red' });
    add({ notes: 'c', date: '2026-01-03', categoryId: pay.id, amount: 5000, reviewed: true });
    add({ notes: 'd', date: '2026-01-02', accountId: card.id, tagIds: [trip.id] });
    add({ notes: 'e', date: '2026-01-01', categoryId: moved.id, status: 'pending' });
    // Without a category, the sign says which kind it is.
    add({ notes: 'f', date: '2025-12-31', amount: 0 });
  });

  it.each([
    ['q=etoile', 'a'],
    ['account={card}', 'd'],
    ['account=not.{card}', 'eabcf'],
    ['category={food}', 'ab'],
    ['category={snacks}.{pay}', 'bc'],
    ['category={snacks}.none', 'bdf'],
    ['category=not.{food}.none', 'ec'],
    ['tag={trip}', 'd'],
    ['tag=none', 'eabcf'],
    ['payee={cafe}', 'a'],
    ['payee=not.{cafe}', 'ebcdf'],
    ['date=2026-01-02..2026-01-04', 'bcd'],
    ['date=2026-01-03..', 'abc'],
    ['amount=1500..', 'bc'],
    ['amount=1000..2000', 'eabd'],
    ['status=pending', 'e'],
    ['reviewed=yes', 'c'],
    ['reviewed=no', 'eabdf'],
    ['flagged=yes', 'b'],
    ['kind=expense', 'abdf'],
    ['kind=income.transfer', 'ec'],
    // Between the parts, all have to be true.
    ['category={food}&amount=1500..&flagged=yes', 'b'],
    ['category={food}&account={card}', ''],
  ])('%s', async (query, expected) => {
    const params = query.replaceAll(/\{(\w+)\}/g, (_, name) => ids[name] ?? '');
    const search = Object.fromEntries(new URLSearchParams(params));
    expect((await walk(search, 2)).join('')).toBe(expected);
    expect((await totals(search)).count).toBe(expected.length);
  });

  it('refuses a filter, sort or cursor it cannot read, instead of finding too much', async () => {
    await call('GET', '?category=food', undefined, 400);
    await call('GET', '/totals?date=soon', undefined, 400);
    await call('GET', '?sort=notes', undefined, 400);
    await call('GET', '?limit=100000', undefined, 400);
    await call('GET', '?cursor=abc', undefined, 400);
    const { nextCursor } = await list({ limit: '1' });
    await call('GET', `?sort=amount&cursor=${nextCursor}`, undefined, 400);
    await call('GET', `?order=asc&cursor=${nextCursor}`, undefined, 400);
  });
});

describe('sorting and paging', () => {
  it('puts what is pending first when the newest is, and last when the oldest is', async () => {
    add({ notes: 'new', date: '2026-03-09' });
    add({ notes: 'old', date: '2026-03-01' });
    add({ notes: 'waiting', date: '2026-02-01', status: 'pending' });
    add({ notes: 'hold', date: '2026-03-05', status: 'pending' });
    expect(await walk({}, 1)).toEqual(['hold', 'waiting', 'new', 'old']);
    expect(await walk({ order: 'asc' }, 1)).toEqual(['old', 'new', 'waiting', 'hold']);
    expect(await walk({ sort: 'amount' }, 1)).toEqual(['new', 'hold', 'old', 'waiting']);
  });

  it('sorts by the amounts shown, money in first when descending', async () => {
    const food = addCategory(db, 'Food').id;
    add({ notes: 'small', amount: -100, categoryId: food });
    add({ notes: 'refund', amount: 300, categoryId: food });
    // Large, but only a little of it is food.
    const parts = [{ amount: -200, categoryId: food }, { amount: -8800 }];
    add({ notes: 'split', amount: -9000, parts });
    const query = { sort: 'amount', category: food };
    expect(await walk(query, 1)).toEqual(['refund', 'small', 'split']);
    expect(await walk({ ...query, order: 'asc' }, 1)).toEqual(['split', 'small', 'refund']);
  });

  it('sorts payees without regard to case and accents, and rows without one last', async () => {
    for (const name of ['zinc', 'Étoile', 'Fern', 'apple']) {
      add({ notes: name, payeeId: addPayee(db, name).id });
    }
    add({ notes: 'nobody' });
    const sort = 'payee';
    expect(await walk({ sort, order: 'asc' }, 2)).toEqual([
      'apple',
      'Étoile',
      'Fern',
      'zinc',
      'nobody',
    ]);
    expect(await walk({ sort }, 2)).toEqual(['zinc', 'Fern', 'Étoile', 'apple', 'nobody']);
  });

  it.each(['date', 'amount', 'payee'])(
    'gives every row once when many are equal by %s',
    async (sort) => {
      const shop = addPayee(db, 'Shop').id;
      const expected = Array.from({ length: 23 }, (_, index) => String(index));
      for (const notes of expected) add({ notes, payeeId: shop });
      for (const order of ['asc', 'desc']) {
        const seen = await walk({ sort, order }, 5);
        expect(seen).toEqual(await walk({ sort, order }, 100));
        expect(seen.toSorted((a, b) => Number(a) - Number(b))).toEqual(expected);
      }
    },
  );

  it('neither repeats nor skips rows when others are added meanwhile', async () => {
    for (let day = 1; day <= 9; day++) add({ notes: `old ${day}`, date: `2026-03-0${day}` });
    const seen = await walk({}, 2, () => {
      add({ notes: 'on top', date: '2026-04-01' });
      add({ notes: 'below', date: '2026-02-01' });
    });
    const old = seen.filter((note) => note?.startsWith('old'));
    expect(old).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1].map((day) => `old ${day}`));
    expect(seen).not.toContain('on top');
  });
});

describe('what is left to review', () => {
  it('is listed and counted beside any filter', async () => {
    const categoryId = addCategory(db, 'Food').id;
    add({ categoryId, reviewed: true, notes: 'done' });
    add({ categoryId, notes: 'not reviewed' });
    add({ reviewed: true, notes: 'no category' });
    const parts = [{ amount: -600, categoryId }, { amount: -400 }];
    add({ reviewed: true, notes: 'half a split', parts });
    const { items } = await list({ view: 'review' });
    expect(items.map((row) => [row.notes, row.matchedAmount]).toSorted()).toEqual([
      ['half a split', -400],
      ['no category', -1000],
      ['not reviewed', -1000],
    ]);
    expect((await totals({ view: 'review' })).count).toBe(3);
    expect((await totals({ view: 'review', category: 'none' })).count).toBe(2);
    await call('GET', '?view=all', undefined, 400);
    await call('GET', '/totals?view=all', undefined, 400);
  });
});

describe('the balance after each row', () => {
  const balances = async (query: Record<string, string> = {}) =>
    (await list({ account: everyday, ...query })).items.map((row) => [row.notes, row.balance]);

  it('counts up from the opening balance, whichever way the list goes', async () => {
    setOpeningBalance(db, everyday, '2026-03-01', 10_000);
    add({ date: '2026-03-01', amount: -1000, notes: 'a' });
    add({ date: '2026-03-02', amount: -200, notes: 'b' });
    add({ date: '2026-03-02', amount: 500, notes: 'c' });
    const parts = [{ amount: -100 }, { amount: -200 }];
    add({ date: '2026-03-04', amount: -300, notes: 'd', parts });
    const oldestFirst = [
      ['a', 9000],
      ['b', 8800],
      ['c', 9300],
      ['d', 9000],
    ];
    expect(await balances({ order: 'asc' })).toEqual(oldestFirst);
    expect(await balances()).toEqual(oldestFirst.toReversed());
    // It is that of the account, whatever else is filtered by and wherever a page begins.
    expect(await balances({ q: 'b' })).toEqual([['b', 8800]]);
    const first = await list({ account: everyday, limit: '2' });
    const second = await list({ account: everyday, cursor: first.nextCursor as string });
    expect(second.items.map((row) => row.balance)).toEqual([8800, 9000]);
  });

  it('puts what is pending on top of what has cleared, and ends at that of the account', async () => {
    setOpeningBalance(db, everyday, '2026-03-01', 10_000);
    add({ date: '2026-03-02', amount: -1000, status: 'pending', notes: 'pending, older' });
    add({ date: '2026-03-03', amount: -200, notes: 'cleared' });
    add({ date: '2026-03-04', amount: -30, status: 'pending', notes: 'pending, newer' });
    expect(await balances()).toEqual([
      ['pending, newer', 8770],
      ['pending, older', 8800],
      ['cleared', 9800],
    ]);
    expect(await balances({ order: 'asc' })).toEqual([
      ['cleared', 9800],
      ['pending, older', 8800],
      ['pending, newer', 8770],
    ]);
    expect(accountBalance(db, everyday, '2026-03-04')).toBe(8770);
  });

  it('agrees with a balance from the bank, which leaves out what was pending', async () => {
    add({ date: '2026-03-01', amount: -500, notes: 'before' });
    add({ date: '2026-03-05', amount: -40, status: 'pending', notes: 'pending' });
    saveAnchor(db, { accountId: everyday, date: '2026-03-06', balance: 2000, source: 'sync' });
    add({ date: '2026-03-07', amount: -100, notes: 'after' });
    expect(await balances()).toEqual([
      ['pending', 1860],
      ['after', 1900],
      ['before', 2000],
    ]);
  });

  it('is only given for one account in order of date', async () => {
    const other = addAccount(db, { name: 'Savings' }).id;
    add({ notes: 'x' });
    expect(await balances()).toEqual([['x', -1000]]);
    const without: Record<string, string>[] = [
      { sort: 'amount' },
      { account: `${everyday}.${other}` },
      { account: `not.${other}` },
    ];
    for (const query of without) expect(await balances(query)).toEqual([['x', null]]);
    expect((await list()).items[0]?.balance).toBeNull();
  });
});

describe('adding', () => {
  it('stores a purchase, changes the balance and tells other features', async () => {
    setOpeningBalance(db, everyday, '2026-03-01', 10_000);
    const [food, trip] = [addCategory(db, 'Food'), addTag(db, 'Trip')];
    const events = heard();
    const made = await call<Transaction>(
      'POST',
      '',
      {
        date: '2026-03-04',
        accountId: everyday,
        amount: -1250,
        payeeName: '  New Bakery ',
        categoryId: food.id,
        tagIds: [trip.id],
        notes: ' Cake ',
      },
      201,
    );
    expect(made).toMatchObject({
      date: '2026-03-04',
      amount: -1250,
      payeeName: 'New Bakery',
      categoryId: food.id,
      tagIds: [trip.id],
      notes: 'Cake',
      status: 'cleared',
      reviewed: true,
      excludeFromPlan: false,
    });
    expect(await read(made.id)).toEqual(made);
    expect(accountBalance(db, everyday, '2026-03-04')).toBe(8750);
    expect(events).toEqual([{ transactionIds: [made.id], source: 'manual' }]);
    expect(manualFieldsOf(made.id)).toEqual(['payee', 'category', 'tags', 'notes', 'reviewed']);
  });

  it('uses a payee that is already there, whatever the case', async () => {
    const bakery = addPayee(db, 'Bakery');
    const body = { date: '2026-03-04', accountId: everyday, amount: -5, payeeName: 'BAKERY' };
    expect(await call('POST', '', body, 201)).toMatchObject({
      payeeId: bakery.id,
      payeeName: 'Bakery',
    });
    expect(await call('POST', '', { ...body, payeeName: ' ' }, 201)).toMatchObject({
      payeeId: null,
    });
    expect(db.select().from(payees).all()).toHaveLength(1);
  });

  it('leaves a transfer out of the plan and reports, unless it is told otherwise', async () => {
    const categoryId = addCategory(db, 'Moved', { kind: 'transfer' }).id;
    const body = { date: '2026-03-04', accountId: everyday, amount: -5, categoryId };
    expect(await call('POST', '', body, 201)).toMatchObject({
      excludeFromPlan: true,
      excludeFromReports: true,
      derivedExclusions: ['excludeFromPlan', 'excludeFromReports'],
    });
    const counted = { ...body, excludeFromPlan: true, excludeFromReports: false };
    expect(await call('POST', '', counted, 201)).toMatchObject({
      excludeFromPlan: true,
      excludeFromReports: false,
      derivedExclusions: ['excludeFromPlan'],
    });
  });

  it('refuses records that do not exist, and adds nothing', async () => {
    const body = { date: '2026-03-04', accountId: everyday, amount: -5, payeeName: 'Ghost' };
    await call('POST', '', { ...body, accountId: newId() }, 422);
    await call('POST', '', { ...body, categoryId: newId() }, 422);
    await call('POST', '', { ...body, tagIds: [newId()] }, 422);
    await call('POST', '', { ...body, date: '2026-02-30' }, 400);
    await call('POST', '', { ...body, amount: 1.5 }, 400);
    await call('POST', '', { ...body, balance: 5 }, 400);
    expect((await totals()).count).toBe(0);
    expect(db.select().from(payees).all()).toEqual([]);
  });
});

describe('changing', () => {
  it('changes what is sent, and marks only that as set by hand', async () => {
    const [food, home] = [addCategory(db, 'Food'), addCategory(db, 'Home')];
    const row = add({ categoryId: food.id, notes: 'old', payeeId: addPayee(db, 'Shop').id });
    const events = heard();
    // The whole form is sent back, with one new value.
    const body = { payeeName: 'Shop', notes: 'old', amount: -1000, categoryId: home.id };
    expect(await call('PATCH', `/${row.id}`, body)).toMatchObject({
      categoryId: home.id,
      payeeName: 'Shop',
    });
    expect(manualFieldsOf(row.id)).toEqual(['category']);
    expect(events).toEqual([{ transactionIds: [row.id], source: 'manual' }]);
  });

  it('is silent when nothing changed', async () => {
    const row = add({ notes: 'same' });
    const events = heard();
    await call('PATCH', `/${row.id}`, { notes: ' same ', tagIds: [] });
    await call('PATCH', `/${row.id}`, {});
    expect(events).toEqual([]);
    expect(manualFieldsOf(row.id)).toEqual([]);
  });

  it('adds and removes single tags, whatever else was tagged meanwhile', async () => {
    const [trip, work, gift] = ['Trip', 'Work', 'Gift'].map((name) => addTag(db, name).id);
    const row = add({ tagIds: [trip as string, work as string] });
    const path = `/${row.id}`;
    const changes = { addTagIds: [gift], removeTagIds: [trip] };
    const { tagIds } = await call<Transaction>('PATCH', path, changes);
    expect(tagIds.toSorted()).toEqual([work, gift].toSorted());
    await call('PATCH', path, { addTagIds: [newId()] }, 422);
    // Taking away what is gone is no mistake.
    await call('PATCH', path, { removeTagIds: [newId()] });
    expect((await call<Transaction>('GET', path)).tagIds).toHaveLength(2);
  });

  it('takes back what a transfer category brought, but not what the owner chose', async () => {
    const moved = addCategory(db, 'Moved', { kind: 'transfer' }).id;
    const card = addCategory(db, 'Card payment', { parentId: moved }).id;
    const food = addCategory(db, 'Food').id;
    const own = add({ categoryId: moved });
    // The owner counts it in the reports after all, and leaves it out of the plan by choice.
    await call('PATCH', `/${own.id}`, { excludeFromReports: false });
    await call('PATCH', `/${own.id}`, { excludeFromPlan: false });
    await call('PATCH', `/${own.id}`, { excludeFromPlan: true });
    const derived = add({ categoryId: moved });

    const recategorise = (categoryId: string) =>
      Promise.all(
        [derived, own].map(async ({ id }) => {
          const row = await call<Transaction>('PATCH', `/${id}`, { categoryId });
          return [row.excludeFromPlan, row.excludeFromReports, row.derivedExclusions];
        }),
      );
    const both = ['excludeFromPlan', 'excludeFromReports'];
    expect(await recategorise(card)).toEqual([
      [true, true, both],
      [true, false, []],
    ]);
    expect(await recategorise(food)).toEqual([
      [false, false, []],
      [true, false, []],
    ]);
  });

  it('moves the money along with the account, date and amount', async () => {
    const savings = addAccount(db, { name: 'Savings' }).id;
    const row = add({ amount: -400, date: '2026-03-10' });
    const changes = { accountId: savings, amount: -600, date: '2026-03-12' };
    await call('PATCH', `/${row.id}`, changes);
    expect(accountBalance(db, everyday, '2026-03-31')).toBe(0);
    expect(accountBalance(db, savings, '2026-03-11')).toBe(null);
    expect(accountBalance(db, savings, '2026-03-12')).toBe(-600);
  });

  it('takes the exclusions as they should end up, also along with a transfer category', async () => {
    const moved = addCategory(db, 'Moved', { kind: 'transfer' }).id;
    const send = async (changes: object) => {
      const row = add();
      return call<Transaction>('PATCH', `/${row.id}`, { categoryId: moved, ...changes });
    };
    const both = { excludeFromPlan: true, excludeFromReports: true };
    const derived = ['excludeFromPlan', 'excludeFromReports'];
    expect(await send({})).toMatchObject({ ...both, derivedExclusions: derived });
    expect(await send(both)).toMatchObject({ ...both, derivedExclusions: derived });
    expect(await send({ ...both, excludeFromReports: false })).toMatchObject({
      excludeFromPlan: true,
      excludeFromReports: false,
      derivedExclusions: ['excludeFromPlan'],
    });
  });

  it('records the day a pending transaction cleared', async () => {
    const row = add({ status: 'pending' });
    expect(await call('PATCH', `/${row.id}`, { status: 'cleared' })).toMatchObject({
      status: 'cleared',
    });
    expect(db.select().from(table).where(eq(table.id, row.id)).get()?.clearedAt).toBe(today());
  });

  it('keeps the category and amount of a split with its parts', async () => {
    const food = addCategory(db, 'Food').id;
    const parts = [{ amount: -400, categoryId: food }, { amount: -600 }];
    const row = add({ parts });
    const answer = await call('PATCH', `/${row.id}`, { categoryId: food }, 422);
    expect(answer).toMatchObject({ error: { code: 'split_category' } });
    await call('PATCH', `/${row.id}`, { amount: -5 }, 422);
    const changed = await call<Transaction>('PATCH', `/${row.id}`, {
      date: '2026-03-20',
      notes: 'Big shop',
    });
    expect(changed).toMatchObject({ date: '2026-03-20', notes: 'Big shop', amount: -1000 });
    expect(changed.parts.map(({ amount }) => amount)).toEqual([-400, -600]);
    // A part is changed through its split, and is no transaction of its own.
    await call('PATCH', `/${changed.parts[0]?.id}`, { notes: 'x' }, 404);
  });

  it('does all of a change or none of it', async () => {
    const row = add();
    await call('PATCH', `/${row.id}`, { payeeName: 'Ghost', tagIds: [newId()] }, 422);
    expect(db.select().from(payees).all()).toEqual([]);
    await call('PATCH', `/${newId()}`, { notes: 'x' }, 404);
    await call('PATCH', '/first', { notes: 'x' }, 400);
  });
});

describe('deleting', () => {
  it('takes a transaction out of the list and the balance, and brings it back as it was', async () => {
    const trip = addTag(db, 'Trip').id;
    const food = addCategory(db, 'Food').id;
    const row = add({
      amount: -900,
      tagIds: [trip],
      parts: [{ amount: -500, categoryId: food }, { amount: -400 }],
    });
    const before = await read(row.id);
    const events = heard();

    await call('DELETE', `/${row.id}`, undefined, 204);
    expect((await list()).items).toEqual([]);
    expect(accountBalance(db, everyday, '2026-03-31')).toBe(0);
    await call('GET', `/${row.id}`, undefined, 404);
    await call('PATCH', `/${row.id}`, { notes: 'x' }, 404);
    await call('DELETE', `/${row.id}`, undefined, 404);

    const restored = { ...before, unlinked: false };
    expect(await call('POST', `/${row.id}/restore`)).toEqual(restored);
    expect(accountBalance(db, everyday, '2026-03-31')).toBe(-900);
    expect(db.select().from(transactionTags).all()).toHaveLength(1);
    // Pressing Undo twice does no harm.
    expect(await call('POST', `/${row.id}/restore`)).toEqual(restored);
    expect(events).toEqual([
      { transactionIds: [row.id], source: 'manual' },
      { transactionIds: [row.id], source: 'manual' },
    ]);
    await call('POST', `/${newId()}/restore`, undefined, 404);
  });
});

const drop = (id: string) => call('DELETE', `/${id}`, undefined, 204);
const restore = (id: string) => call<RestoredTransaction>('POST', `/${id}/restore`);
const linkOf = async (id: string) => (await read(id)).transfer?.transactionId;
const links = () => db.select().from(transfers).all().length;

describe.each(['CAD', 'USD'] as const)(
  'a transfer into %s of which a side is deleted',
  (currency) => {
    const received = currency === 'CAD' ? 500 : 365;
    let savings: string;
    let out: string;
    let into: string;
    beforeEach(() => {
      savings = addAccount(db, { name: 'Savings', currency }).id;
      out = add({ amount: -500 }).id;
      into = add({ amount: received, accountId: savings }).id;
      linkUp(out, into);
    });

    it('lets the other side go, until Undo links them again', async () => {
      await drop(out);
      expect(await linkOf(into)).toBeUndefined();
      expect(await restore(out)).toMatchObject({
        unlinked: false,
        transfer: { transactionId: into, accountId: savings },
      });
      expect(await linkOf(into)).toBe(out);
    });

    it.each([
      ['out, into', 'out, into'],
      ['out, into', 'into, out'],
      ['into, out', 'out, into'],
      ['into, out', 'into, out'],
    ])('is whole again when %s are deleted and %s restored', async (deleted, restored) => {
      const idsOf = (order: string) =>
        order.split(', ').map((side) => (side === 'out' ? out : into));
      for (const id of idsOf(deleted)) await drop(id);
      for (const id of idsOf(restored))
        expect(await restore(id)).toMatchObject({ unlinked: false });
      expect([await linkOf(out), await linkOf(into)]).toEqual([into, out]);
    });

    it.each([
      ['notes', () => ({ notes: 'Kept' })],
      ['tags', () => ({ tagIds: [addTag(db, newId()).id] })],
      ['category', () => ({ categoryId: addCategory(db, newId()).id })],
      ['review', () => ({ reviewed: false })],
      ['flag', () => ({ flag: 'red' })],
      ['exclusions', () => ({ excludeFromPlan: true, excludeFromReports: true })],
      ['date', () => ({ date: '2026-05-05' })],
      [
        'account, for a third one in its currency',
        (side: string) => {
          const values = { name: 'Third', currency: side === into ? currency : 'CAD' } as const;
          return { accountId: addAccount(db, values).id };
        },
      ],
    ])('is linked again after a change to the %s of the other side', async (_, changes) => {
      for (const [deleted, other] of [
        [out, into],
        [into, out],
      ] as const) {
        await drop(deleted);
        await call('PATCH', `/${other}`, changes(other));
        expect(await restore(deleted)).toMatchObject({ unlinked: false });
        expect(await linkOf(deleted)).toBe(other);
      }
    });

    it('is not linked again after a change to the amount of the other side, and says so once', async () => {
      await drop(out);
      await call('PATCH', `/${into}`, { amount: 700 });
      expect(await restore(out)).toMatchObject({ unlinked: true, transfer: null, amount: -500 });
      expect(await linkOf(into)).toBeUndefined();
      expect(links()).toBe(0);
      await call('PATCH', `/${out}`, { amount: -600 });
      expect(await restore(out)).toMatchObject({ unlinked: false });
    });

    it('is not linked again when the other side is in another currency by now', async () => {
      await drop(out);
      const other = currency === 'CAD' ? 'USD' : 'CAD';
      const third = addAccount(db, { name: 'Third', currency: other }).id;
      await call('PATCH', `/${into}`, { accountId: third });
      expect(await restore(out)).toMatchObject({ unlinked: true });
      expect(links()).toBe(0);
    });

    it('is not linked again when both sides would be in one account', async () => {
      await drop(out);
      await call('PATCH', `/${into}`, { accountId: everyday });
      expect(await restore(out)).toMatchObject({ unlinked: true });
      expect(links()).toBe(0);
    });

    it('is not linked again to a side that was split meanwhile, which can change freely', async () => {
      await drop(into);
      const halves = [{ amount: -100 }, { amount: -400 }];
      await call('PATCH', `/${out}`, { parts: halves, amountBefore: -500, partsBefore: [] });
      expect(await restore(into)).toMatchObject({ unlinked: true, transfer: null });
      expect(links()).toBe(0);
      const { parts } = await read(out);
      const partsBefore = parts.map(({ id, amount }) => ({ id, amount }));
      const changes = { parts: halves.toReversed(), amountBefore: -500, partsBefore };
      await call('PATCH', `/${out}`, changes);
    });

    it('is judged when both sides are back, by what changed since the first was deleted', async () => {
      await drop(out);
      await call('PATCH', `/${into}`, { amount: 700 });
      await drop(into);
      expect(await restore(out)).toMatchObject({ unlinked: false, transfer: null });
      expect(links()).toBe(1);
      expect(await restore(into)).toMatchObject({ unlinked: true });
    });

    it('is judged anew each time a side is deleted', async () => {
      await drop(out);
      await restore(out);
      // As when both sides are changed together, which leaves them linked.
      db.update(table).set({ amount: -900 }).where(eq(table.id, out)).run();
      db.update(table).set({ amount: 640 }).where(eq(table.id, into)).run();
      await drop(into);
      expect(await restore(into)).toMatchObject({ unlinked: false });
      expect(await linkOf(out)).toBe(into);
    });

    it('counts a part of a deleted split as deleted', async () => {
      const split = await read(add({ parts: [{ amount: -400 }, { amount: -600 }] }).id);
      const partId = split.parts[0]?.id as string;
      const other = add({ amount: 400, accountId: savings }).id;
      linkUp(partId, other);
      await drop(split.id);
      await drop(other);
      await restore(split.id);
      expect(await restore(other)).toMatchObject({ transfer: { transactionId: split.id, partId } });

      await drop(split.id);
      expect(await linkOf(other)).toBeUndefined();
      await call('PATCH', `/${other}`, { amount: 450 });
      expect(await restore(split.id)).toMatchObject({ unlinked: true });
      expect((await read(split.id)).parts.map((part) => part.transfer)).toEqual([null, null]);
    });
  },
);
