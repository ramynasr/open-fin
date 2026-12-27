import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { accounts, expectedRefunds, transactions } from '../../../db/schema/index.ts';
import type { CalendarMonth, Projection } from '../../../shared/calendar.ts';
import { addDays, periodOf, today } from '../../../shared/dates.ts';
import { newId } from '../../../shared/ids.ts';
import type { Currency } from '../../../shared/money.ts';
import type { Refund, RefundCredit, RefundList } from '../../../shared/refunds.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTransaction,
  heardDuring,
  requester,
  testApp,
} from '../../lib/testing.ts';
import { setParts } from '../../lib/transactions.ts';
import { linkLines } from '../transfers/link.ts';

const on = today();
const inDays = (days: number) => addDays(on, days);
// It stays that day, also when the tests run past midnight.
beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${on}T12:00:00`) }));
afterAll(() => void vi.useRealTimers());

let db: Db;
let call: ReturnType<typeof requester>;
let card: string;
let clothing: string;
let transfers: string;
beforeEach(() => {
  const made = testApp();
  db = made.db;
  call = requester(made.app, '/api');
  card = addAccount(db, { name: 'Card' }).id;
  clothing = addCategory(db, 'Clothing').id;
  transfers = addCategory(db, 'Transfers', { kind: 'transfer', systemKey: 'transfer' }).id;
});

const shop = 'Left Radish Shoes';
async function add(values: object = {}): Promise<Refund> {
  const { status, body } = await call('POST', '/refunds', {
    ...{ payeeName: shop, amount: 8000, accountId: card, expectedDate: inDays(5), ...values },
  });
  expect(status, JSON.stringify(body)).toBe(201);
  return body;
}
const read = async (id: string): Promise<Refund> => (await call('GET', `/refunds/${id}`)).body;
const list = async () => ((await call('GET', '/refunds')).body as RefundList).refunds;
const credit = (values: Partial<Parameters<typeof addTransaction>[1]> = {}) =>
  addTransaction(db, { accountId: card, amount: 8000, date: inDays(-1), ...values });
/** With the version there is now, unless told otherwise. */
const link = async (id: string, transactionId: string, more: object = {}) =>
  call('POST', `/refunds/${id}/link`, {
    ...{ transactionId, version: (await read(id)).version, ...more },
  });
const suggestions = async (id: string) =>
  ((await call('GET', `/refunds/${id}/suggestions`)).body as RefundCredit[]).map((each) => each.id);
const rowOf = (id: string) => db.select().from(transactions).where(eq(transactions.id, id)).get();
const project = async (query = '') =>
  (await call('GET', `/calendar/projection?account=${card}${query}`)).body as Projection;
/** What is expected of refunds, and the balance it all ends in. */
const outlook = async (query?: string) => {
  const { currencies, overdue } = await project(query);
  const events = currencies[0]?.events ?? [];
  return {
    refunds: events.filter(({ source }) => source === 'refund').length,
    closing: currencies[0]?.closing,
    overdue,
  };
};

describe('entering one', () => {
  it('keeps what was entered, finds the payee and gives the currency of the account', async () => {
    const { id: payeeId } = addPayee(db, shop);
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
    const refund = await add({ accountId: dollars, categoryId: clothing, notes: ' Too small ' });
    expect(refund).toMatchObject({
      ...{ payeeName: shop, accountId: dollars, currency: 'USD', categoryId: clothing },
      ...{ amount: 8000, expectedDate: inDays(5), notes: 'Too small' },
      ...{ status: 'expected', overdue: false, credit: null },
    });
    expect(db.select().from(expectedRefunds).get()?.payeeId).toBe(payeeId);
  });

  it('refuses one that cannot be', async () => {
    for (const [values, message] of [
      [{ amount: 0 }, /above zero/],
      [{ amount: -100 }, /above zero/],
      [{ payeeName: '  ' }, /who it comes from/],
      [{ expectedDate: '2026-02-30' }, /./],
      [{ accountId: transfers }, /account no longer exists/],
      [{ categoryId: card }, /category no longer exists/],
      [{ categoryId: transfers }, /category for transfers/],
      [{ status: 'received' }, /./],
    ] as const) {
      const body = { payeeName: shop, amount: 1, accountId: card, expectedDate: on, ...values };
      const answer = await call('POST', '/refunds', body);
      expect([400, 422], JSON.stringify(values)).toContain(answer.status);
      expect(JSON.stringify(answer.body)).toMatch(message);
    }
    expect(await list()).toEqual([]);
  });

  it('is overdue from the day after', async () => {
    const days = [-1, 0, 1];
    for (const day of days) await add({ expectedDate: inDays(day) });
    expect((await list()).map(({ overdue }) => overdue)).toEqual([true, false, false]);
  });

  it('lists the earliest expected first, then the latest received', async () => {
    const [late, soon, old, recent] = [
      await add({ expectedDate: inDays(9) }),
      await add({ expectedDate: inDays(-3) }),
      await add({ expectedDate: inDays(-50) }),
      await add({ expectedDate: inDays(-60) }),
    ];
    await link(old.id, credit({ date: inDays(-20) }).id);
    await link(recent.id, credit({ date: inDays(-10) }).id);
    expect((await list()).map(({ id }) => id)).toEqual([soon.id, late.id, recent.id, old.id]);
  });
});

describe('changing one', () => {
  const change = async (id: string, values: object) =>
    call('PATCH', `/refunds/${id}`, { version: (await read(id)).version, ...values });

  it('changes what is given, and only that', async () => {
    const { id, version, ...before } = await add({ categoryId: clothing, notes: 'Too small' });
    const { status, body } = await change(id, { amount: 7500, notes: '', payeeName: 'Tin Mitten' });
    expect(status).toBe(200);
    expect(body).toMatchObject({ ...before, amount: 7500, notes: null, payeeName: 'Tin Mitten' });
    expect(body.version).not.toBe(version);
  });

  it('refuses to change, link or delete what was changed in the meantime', async () => {
    const { id, version } = await add();
    await change(id, { amount: 1 });
    const { id: transactionId } = credit();
    for (const [method, path, values] of [
      ['PATCH', '', { amount: 2 }],
      ['POST', '/link', { transactionId }],
      ['POST', '/unlink', {}],
      ['DELETE', '', {}],
    ] as const) {
      const { status, body } = await call(method, `/refunds/${id}${path}`, { version, ...values });
      expect([status, body.error.code]).toEqual([409, 'refund_changed']);
    }
    expect(await read(id)).toMatchObject({ amount: 1, credit: null });
  });

  it('needs the amount again for an account in another currency', async () => {
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
    const { id } = await add();
    expect((await change(id, { accountId: dollars })).status).toBe(422);
    expect(await read(id)).toMatchObject({ accountId: card, currency: 'CAD' });
    const { status, body } = await change(id, { accountId: dollars, amount: 5900 });
    expect(status).toBe(200);
    expect(body).toMatchObject({ accountId: dollars, currency: 'USD', amount: 5900 });
  });

  it.each([{}, { amount: 5900 }])('refuses an account that is gone, with %o', async (more) => {
    const { id } = await add();
    const { status, body } = await change(id, { accountId: newId(), ...more });
    expect([status, body.error.message]).toEqual([422, 'That account no longer exists']);
    expect(await read(id)).toMatchObject({ accountId: card, amount: 8000 });
  });

  it('leaves one that was received as it is, until it is unlinked', async () => {
    const { id } = await add();
    await link(id, credit().id);
    expect((await change(id, { amount: 1 })).status).toBe(409);
    expect(await read(id)).toMatchObject({ amount: 8000, status: 'received' });
  });

  it('answers 404 for one that does not exist', async () => {
    for (const [method, path] of [
      ['GET', ''],
      ['DELETE', ''],
      ['GET', '/suggestions'],
    ] as const) {
      const values = method === 'DELETE' ? { version: 'any' } : undefined;
      expect((await call(method, `/refunds/${clothing}${path}`, values)).status).toBe(404);
    }
  });
});

describe('linking its credit', () => {
  it('is received with that credit, whose own details stay as they are', async () => {
    const { id } = await add({ categoryId: clothing });
    const groceries = addCategory(db, 'Groceries').id;
    const { id: payeeId } = addPayee(db, 'Someone Else');
    const { id: creditId } = credit({ amount: 7100, payeeId, categoryId: groceries });
    const before = rowOf(creditId);
    const heard = await heardDuring(async () => {
      const { status, body } = await link(id, creditId, { fileCredit: true });
      expect(status).toBe(200);
      expect(body).toMatchObject({
        ...{ status: 'received', amount: 8000, payeeName: shop, overdue: false },
        credit: { id: creditId, amount: 7100, payeeName: 'Someone Else', categoryId: groceries },
      });
    });
    expect(rowOf(creditId)).toEqual(before);
    expect(heard).toEqual([]);
  });

  it('files a credit without a category when that was asked for, and leaves it so', async () => {
    const { id } = await add({ categoryId: clothing });
    const { id: creditId } = credit();
    await link(id, creditId);
    expect(rowOf(creditId)?.categoryId).toBeNull();
    await call('POST', `/refunds/${id}/unlink`, { version: (await read(id)).version });

    const heard = await heardDuring(() => link(id, creditId, { fileCredit: true }));
    expect(heard).toEqual([[creditId]]);
    expect(rowOf(creditId)).toMatchObject({ categoryId: clothing, categorySource: 'manual' });
    await call('POST', `/refunds/${id}/unlink`, { version: (await read(id)).version });
    expect(rowOf(creditId)?.categoryId).toBe(clothing);
    expect(await read(id)).toMatchObject({ status: 'expected', credit: null });
  });

  it('does not file a split, whose parts have their own categories', async () => {
    const { id } = await add({ categoryId: clothing });
    const { id: creditId } = credit();
    setParts(db, creditId, [{ amount: 5000 }, { amount: 3000 }], 'manual');
    const { status, body } = await link(id, creditId, { fileCredit: true });
    expect(status).toBe(200);
    expect(body.credit).toMatchObject({ isSplit: true, categoryId: null, amount: 8000 });
  });

  it('refuses what is no refund', async () => {
    const { id } = await add();
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
    const savings = addAccount(db, { name: 'Savings' }).id;
    const split = credit();
    setParts(db, split.id, [{ amount: 5000 }, { amount: 3000 }], 'manual');
    const part = db.select().from(transactions).where(eq(transactions.parentId, split.id)).get();
    const gone = credit();
    await call('DELETE', `/transactions/${gone.id}`);
    const [moved, out] = [credit(), credit({ accountId: savings, amount: -8000 })];
    linkLines(db, [out.id, moved.id], 'manual');
    const taken = credit();
    expect((await link((await add()).id, taken.id)).status).toBe(200);

    for (const [transactionId, status, message] of [
      [clothing, 422, /no longer exists/],
      [gone.id, 422, /no longer exists/],
      [part?.id ?? '', 422, /whole transaction/],
      [credit({ amount: -8000 }).id, 422, /money in/],
      [credit({ accountId: dollars }).id, 422, /another currency/],
      [moved.id, 422, /transfer/],
      [taken.id, 409, /another refund/],
    ] as const) {
      const answer = await link(id, transactionId);
      expect([answer.status, JSON.stringify(answer.body)]).toEqual([
        status,
        expect.stringMatching(message),
      ]);
    }
    expect((await read(id)).status).toBe('expected');
  });

  it('takes one credit at a time', async () => {
    const { id } = await add();
    const kept = credit();
    await link(id, kept.id);
    expect((await link(id, credit().id)).status).toBe(409);
    expect((await read(id)).credit?.id).toBe(kept.id);
    const { version } = await read(id);
    expect((await call('POST', `/refunds/${id}/unlink`, { version })).status).toBe(200);
    const again = { version: (await read(id)).version };
    expect((await call('POST', `/refunds/${id}/unlink`, again)).status).toBe(409);
  });

  it('refuses to unlink another credit than the one that was shown', async () => {
    const { id } = await add();
    const { version } = (await link(id, credit().id)).body as Refund;
    await call('POST', `/refunds/${id}/unlink`, { version });
    const { id: later } = credit();
    await link(id, later);
    expect((await call('POST', `/refunds/${id}/unlink`, { version })).status).toBe(409);
    expect((await read(id)).credit?.id).toBe(later);
  });

  it('is expected again while its credit is deleted, and received once that is back', async () => {
    const { id } = await add();
    const { id: creditId } = credit();
    await link(id, creditId);
    await call('DELETE', `/transactions/${creditId}`);
    expect(await read(id)).toMatchObject({ status: 'expected', credit: null });
    await call('POST', `/transactions/${creditId}/restore`);
    expect(await read(id)).toMatchObject({ status: 'received', credit: { id: creditId } });
  });

  it('keeps another credit that was linked while the first was deleted', async () => {
    const { id } = await add();
    const [first, second] = [credit(), credit()];
    await link(id, first.id);
    await call('DELETE', `/transactions/${first.id}`);
    expect((await link(id, second.id)).status).toBe(200);
    await call('POST', `/transactions/${first.id}/restore`);
    expect((await read(id)).credit?.id).toBe(second.id);
    expect((await link((await add()).id, first.id)).status).toBe(200);
  });

  it('is expected again when the amount of the credit becomes money out', async () => {
    const { id } = await add();
    const { id: creditId } = credit();
    await link(id, creditId);
    await call('PATCH', `/transactions/${creditId}`, { amount: -8000 });
    expect(await read(id)).toMatchObject({ status: 'expected' });
  });

  it('never takes the transaction along when it is deleted', async () => {
    const { id } = await add();
    const { id: creditId } = credit();
    await link(id, creditId);
    const { version } = await read(id);
    expect((await call('DELETE', `/refunds/${id}`)).status).toBe(400);
    expect((await call('DELETE', `/refunds/${id}`, { version })).status).toBe(204);
    expect(await list()).toEqual([]);
    expect(rowOf(creditId)).toMatchObject({ deletedAt: null, amount: 8000 });
  });

  it('never pays something that repeats as well', async () => {
    const { id } = await add({ payeeName: 'Family Benefit' });
    const { id: payeeId } = db.query.payees.findFirst().sync() ?? { id: '' };
    const { id: creditId } = credit({ payeeId, date: on });
    await link(id, creditId);
    const income = await call('POST', '/recurring', {
      ...{ kind: 'income', payeeName: 'Family Benefit', amount: 8000, accountId: card },
      ...{ schedule: { every: 'once' }, startDate: on },
    });
    expect(income.status).toBe(201);
    expect(rowOf(creditId)?.recurringOccurrenceId).toBeNull();
    const { body } = await call('GET', `/recurring/occurrences?seriesId=${income.body.id}`);
    const due = `/recurring/occurrences/${body.occurrences[0].id}/link`;
    const refused = await call('POST', due, { transactionId: creditId });
    expect([refused.status, JSON.stringify(refused.body)]).toEqual([
      409,
      expect.stringMatching(/refund already/),
    ]);

    // So it is not offered either, on either side.
    const { body: found } = await call('GET', due.replace(/link$/, 'payments'));
    expect(found).toEqual([]);
    const { body: links } = await call('GET', `/recurring/transactions/${creditId}`);
    expect(links).toEqual({ paid: null, open: [] });

    // And the other way round: what pays the income is no refund.
    const other = credit({ payeeId, date: on });
    expect((await call('POST', due, { transactionId: other.id })).status).toBe(200);
    expect((await link((await add()).id, other.id)).status).toBe(409);
  });
});

describe('one credit is one thing', () => {
  const pairs = async () => (await call('GET', '/transfers/suggestions')).body.count as number;
  /** A credit and money of the same amount that left another account the day before. */
  function twoSides() {
    const savings = addAccount(db, { name: 'Savings' }).id;
    const out = credit({ accountId: savings, amount: -8000, date: inDays(-2) });
    return { out, into: credit() };
  }

  it('is not suggested, offered or taken as the side of a transfer', async () => {
    const { out, into } = twoSides();
    expect(await pairs()).toBe(1);
    const { id } = await add();
    await link(id, into.id);
    expect(await pairs()).toBe(0);
    const lineIds = [out.id, into.id];
    const refused = await call('POST', '/transfers', { lineIds });
    expect([refused.status, JSON.stringify(refused.body)]).toEqual([
      422,
      expect.stringContaining('is_refund'),
    ]);
    const query = `accountId=${card}&ownAccountId=${out.accountId}&amount=-8000&date=${on}`;
    expect((await call('GET', `/transfers/candidates?${query}`)).body).toEqual([]);

    await call('POST', `/refunds/${id}/unlink`, { version: (await read(id)).version });
    expect(await pairs()).toBe(1);
    expect((await call('POST', '/transfers', { lineIds })).status).toBeLessThan(300);
  });

  it('keeps the parts of a split credit out of transfers too', async () => {
    const { out, into } = twoSides();
    const whole = credit({ amount: 9000 });
    await call('DELETE', `/transactions/${into.id}`);
    setParts(db, whole.id, [{ amount: 8000 }, { amount: 1000 }], 'manual');
    const part = db.select().from(transactions).where(eq(transactions.parentId, whole.id)).all();
    const partId = part.find(({ amount }) => amount === 8000)?.id ?? '';
    expect(await pairs()).toBe(1);
    await link((await add()).id, whole.id);
    expect(await pairs()).toBe(0);
    expect(() => linkLines(db, [out.id, partId], 'manual')).toThrow(/a refund you waited for/);
  });

  it('is no split with a part that is linked, or with only transfers in it', async () => {
    const { out, into } = twoSides();
    await call('DELETE', `/transactions/${into.id}`);
    const [linked, filed, mixed] = [credit(), credit(), credit()];
    setParts(db, linked.id, [{ amount: 7000 }, { amount: 1000 }], 'manual');
    const parts = [{ amount: 7000, categoryId: transfers }, { amount: 1000 }];
    setParts(db, mixed.id, parts, 'manual');
    setParts(
      db,
      filed.id,
      parts.map((part) => ({ ...part, categoryId: transfers })),
      'manual',
    );
    db.update(transactions).set({ amount: -7000 }).where(eq(transactions.id, out.id)).run();
    const lines = db.select().from(transactions).where(eq(transactions.parentId, linked.id)).all();
    const partId = lines.find(({ amount }) => amount === 7000)?.id ?? '';
    linkLines(db, [out.id, partId], 'manual');

    const { id } = await add();
    expect(await suggestions(id)).toEqual([mixed.id]);
    for (const { id: creditId } of [linked, filed]) {
      const refused = await link(id, creditId);
      expect([refused.status, JSON.stringify(refused.body)]).toEqual([
        422,
        expect.stringContaining('is_transfer'),
      ]);
    }
    expect((await link(id, mixed.id)).status).toBe(200);
  });

  it('does not become a transfer again when the other side of an old one comes back', async () => {
    const { out, into } = twoSides();
    linkLines(db, [out.id, into.id], 'manual');
    await call('DELETE', `/transactions/${out.id}`);
    await call('PATCH', `/transactions/${into.id}`, { categoryId: clothing });
    const { id } = await add();
    expect((await link(id, into.id)).status).toBe(200);
    await call('POST', `/transactions/${out.id}/restore`);
    expect((await call('GET', `/transactions/${into.id}`)).body.transfer ?? null).toBeNull();
    expect((await read(id)).status).toBe('received');
  });

  it('is not claimed back once it is a transfer', async () => {
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
    const { out, into } = twoSides();
    const { id } = await add();
    await link(id, into.id);
    const use = (currency: Currency) =>
      db.update(accounts).set({ currency }).where(eq(accounts.id, card)).run();
    // The refund is in the other account by now, so it only remembers the credit.
    db.update(expectedRefunds).set({ accountId: dollars }).where(eq(expectedRefunds.id, id)).run();
    expect((await read(id)).status).toBe('expected');
    linkLines(db, [out.id, into.id], 'manual');
    use('USD');
    expect((await read(id)).status).toBe('expected');
  });

  it('is free once its refund is in another currency, and is not claimed back', async () => {
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
    const { id } = await add();
    const { id: creditId } = credit({ date: on });
    await link(id, creditId);
    await call('DELETE', `/transactions/${creditId}`);
    const move = async (accountId: string) =>
      call('PATCH', `/refunds/${id}`, {
        ...{ version: (await read(id)).version, accountId, amount: 8000 },
      });
    expect((await move(dollars)).status).toBe(200);
    await call('POST', `/transactions/${creditId}/restore`);
    expect(await read(id)).toMatchObject({ status: 'expected', credit: null });

    const income = await call('POST', '/recurring', {
      ...{ kind: 'income', payeeName: 'Family Benefit', amount: 8000, accountId: card },
      ...{ schedule: { every: 'once' }, startDate: on },
    });
    const { body } = await call('GET', `/recurring/occurrences?seriesId=${income.body.id}`);
    const due = `/recurring/occurrences/${body.occurrences[0].id}/link`;
    expect((await call('POST', due, { transactionId: creditId })).status).toBe(200);

    expect((await move(card)).status).toBe(200);
    expect(await read(id)).toMatchObject({ status: 'expected', credit: null });
    expect(rowOf(creditId)?.recurringOccurrenceId).toBe(body.occurrences[0].id);
  });
});

describe('a credit that was filed as a transfer since', () => {
  const spent = async () => {
    const { body } = await call('GET', `/reports/summary?period=${periodOf(on, 'month')}`);
    return body.currencies[0]?.spending.total.spending;
  };
  const start = async () => {
    credit({ amount: -10_000, date: on, categoryId: clothing });
    const row = credit({ date: on, categoryId: clothing, originalDescription: 'RADISH CREDIT' });
    const { id } = await add();
    await link(id, row.id);
    expect(await read(id)).toMatchObject({ status: 'received', isLeftOut: false });
    expect(await spent()).toBe(2000);
    return { id, creditId: row.id };
  };

  it('is still received, and says that reports leave it out, by hand', async () => {
    const { id, creditId } = await start();
    await call('PATCH', `/transactions/${creditId}`, { categoryId: transfers });
    expect(await read(id)).toMatchObject({ status: 'received', isLeftOut: true });
    expect((await list())[0]?.isLeftOut).toBe(true);
    expect(await spent()).toBe(10_000);
    // The owner can count a transfer all the same.
    await call('PATCH', `/transactions/${creditId}`, { excludeFromReports: false });
    expect((await read(id)).isLeftOut).toBe(false);
  });

  it('says so too when a rule did it', async () => {
    const { id, creditId } = await start();
    db.update(transactions)
      .set({ categorySource: 'rule', manualFields: [] })
      .where(eq(transactions.id, creditId))
      .run();
    const { body: rule } = await call('POST', '/rules', {
      conditions: { payee: { field: 'original', match: 'contains', groups: [['radish']] } },
      actions: { categoryId: transfers },
    });
    const { token } = (await call('POST', '/rules/preview', { ruleId: rule.id })).body;
    const applied = await call('POST', '/rules/apply', { ruleId: rule.id, token });
    expect(applied.body.changed).toBe(1);
    expect(await read(id)).toMatchObject({ status: 'received', isLeftOut: true });
    expect(await spent()).toBe(10_000);
  });

  it('says nothing of a split with a part that counts', async () => {
    const { id, creditId } = await start();
    const parts = [{ amount: 7000, categoryId: transfers }, { amount: 1000 }];
    setParts(db, creditId, parts, 'manual');
    expect((await read(id)).isLeftOut).toBe(false);
  });
});

describe('suggesting credits', () => {
  it('does not bring back one that was unlinked, but the owner can still link it', async () => {
    const [{ id }, other] = [await add(), await add()];
    const { id: creditId } = credit();
    const unlink = async (more: object = {}) =>
      call('POST', `/refunds/${id}/unlink`, { version: (await read(id)).version, ...more });
    await link(id, creditId);
    // Undo makes it as if it had not been linked.
    await unlink({ isUndo: true });
    expect(await suggestions(id)).toEqual([creditId]);
    await link(id, creditId);
    expect((await unlink()).status).toBe(200);
    expect(await suggestions(id)).toEqual([]);
    expect(await suggestions(other.id)).toEqual([creditId]);
    expect((await link(id, creditId)).status).toBe(200);
    await unlink({ isUndo: true });
    expect(await suggestions(id)).toEqual([]);
  });

  it('goes by payee, then amount, then day', async () => {
    const { id: payeeId } = addPayee(db, shop);
    const { id } = await add({ expectedDate: inDays(-10) });
    const near = credit({ date: inDays(-9) });
    const far = credit({ date: inDays(-30) });
    const partly = credit({ payeeId, amount: 3000, date: inDays(-10) });
    const mostly = credit({ payeeId, amount: 7900, date: inDays(-40) });
    expect(await suggestions(id)).toEqual([mostly.id, partly.id, near.id, far.id]);
  });

  it('takes the older of two that fit equally well, and at most five', async () => {
    const { id } = await add({ expectedDate: inDays(-10) });
    const all = [-12, -8, -9, -11, -10, -10, -10].map((day) => credit({ date: inDays(day) }).id);
    expect(await suggestions(id)).toEqual([4, 5, 6, 2, 3].map((index) => all[index]));
  });

  it('leaves out what cannot be it', async () => {
    const { id: payeeId } = addPayee(db, shop);
    const { id } = await add({ expectedDate: on });
    const savings = addAccount(db, { name: 'Savings' }).id;
    credit({ amount: 7999 });
    credit({ payeeId, amount: -8000 });
    credit({ payeeId, accountId: savings });
    credit({ payeeId, date: inDays(-91) });
    credit({ payeeId, date: inDays(91) });
    const [moved, out] = [credit({ payeeId }), credit({ accountId: savings, amount: -8000 })];
    linkLines(db, [out.id, moved.id], 'manual');
    await call('DELETE', `/transactions/${credit({ payeeId }).id}`);
    await link((await add()).id, credit({ payeeId }).id);
    expect(await suggestions(id)).toEqual([]);
    const edges = [credit({ payeeId, date: inDays(-90) }), credit({ payeeId, date: inDays(90) })];
    expect(await suggestions(id)).toEqual(edges.map((each) => each.id));
  });

  it('has a split once, with its total', async () => {
    const { id } = await add();
    const split = credit();
    setParts(db, split.id, [{ amount: 5000 }, { amount: 3000 }], 'manual');
    expect(await suggestions(id)).toEqual([split.id]);
  });

  it('leaves out what is in a category for transfers', async () => {
    const { id } = await add();
    credit({ categoryId: transfers });
    expect(await suggestions(id)).toEqual([]);
  });
});

describe('searching for its credit', () => {
  const search = async (id: string, text: string) => {
    const { status, body } = await call(
      'GET',
      `/refunds/${id}/credits?text=${encodeURIComponent(text)}`,
    );
    expect(status).toBe(200);
    return (body as RefundCredit[]).map((each) => each.id);
  };

  it('finds any credit in the currency by payee, bank text or notes, the closest day first', async () => {
    const { id } = await add({ expectedDate: on });
    const { id: payeeId } = addPayee(db, 'Crêperie Moineau');
    const savings = addAccount(db, { name: 'Savings' }).id;
    const far = credit({ payeeId, amount: 1, date: inDays(-300) });
    const near = credit({ notes: 'From the creperie', accountId: savings });
    credit({ payeeId: addPayee(db, 'Somewhere Else').id });
    expect(await suggestions(id)).not.toContain(far.id);
    expect(await search(id, 'CREPERIE')).toEqual([near.id, far.id]);
    expect(await search(id, '100%')).toEqual([]);
  });

  it('leaves out what cannot be linked', async () => {
    const { id: payeeId } = addPayee(db, shop);
    const { id } = await add();
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
    credit({ payeeId, amount: -8000 });
    credit({ payeeId, accountId: dollars });
    credit({ payeeId, categoryId: transfers });
    await call('DELETE', `/transactions/${credit({ payeeId }).id}`);
    await link((await add()).id, credit({ payeeId }).id);
    expect(await search(id, 'radish')).toEqual([]);
    expect((await call('GET', `/refunds/${id}/credits?text=`)).status).toBe(400);
    expect((await call('GET', `/refunds/${clothing}/credits?text=a`)).status).toBe(404);
  });
});

describe('in the calendar', () => {
  it('counts on its day until it is received, and then through its credit only', async () => {
    const { id } = await add();
    expect(await outlook()).toEqual({ refunds: 1, closing: 8000, overdue: 0 });
    const { currencies } = await project();
    expect(currencies[0]?.events[0]).toMatchObject({
      ...{ source: 'refund', refundId: id, name: shop, day: inDays(5), amount: 8000 },
    });
    const { id: creditId } = credit({ amount: 7100 });
    expect(await outlook()).toMatchObject({ refunds: 1, closing: 15_100 });
    await link(id, creditId);
    expect(await outlook()).toEqual({ refunds: 0, closing: 7100, overdue: 0 });
    await call('DELETE', `/transactions/${creditId}`);
    expect(await outlook()).toEqual({ refunds: 1, closing: 8000, overdue: 0 });
  });

  it('counts a credit dated ahead on its own day, once', async () => {
    const { id } = await add({ expectedDate: inDays(-3) });
    await link(id, credit({ date: inDays(4) }).id);
    const { currencies, overdue } = await project();
    expect(overdue).toBe(0);
    expect(currencies[0]?.events.map(({ source, day }) => [source, day])).toEqual([
      ['transaction', inDays(4)],
    ]);
  });

  it('counts an overdue one as due today, however old, or leaves it out', async () => {
    await add({ expectedDate: inDays(-400) });
    expect(await outlook()).toEqual({ refunds: 1, closing: 8000, overdue: 1 });
    const { currencies } = await project();
    expect(currencies[0]?.events[0]).toMatchObject({ day: on, date: inDays(-400) });
    expect(await outlook('&overdue=out')).toEqual({ refunds: 0, closing: 0, overdue: 1 });
  });

  it('has one that is due today, and none after the range', async () => {
    await add({ expectedDate: on });
    await add({ expectedDate: inDays(13), amount: 20 });
    await add({ expectedDate: inDays(14), amount: 300 });
    expect(await outlook('&span=2w')).toEqual({ refunds: 2, closing: 8020, overdue: 0 });
  });

  it('counts nothing for a closed account, which can still get its credit linked', async () => {
    const { id } = await add();
    await add({ expectedDate: inDays(-1) });
    const { id: creditId } = credit({ date: inDays(-20) });
    const close = { closedAt: `${on}T12:00:00.000Z` };
    db.update(accounts).set(close).where(eq(accounts.id, card)).run();
    expect(await outlook()).toEqual({ refunds: 0, closing: 8000, overdue: 0 });
    expect(await month(inDays(5))).toEqual([]);
    expect((await list()).map(({ status }) => status)).toEqual(['expected', 'expected']);
    expect((await link(id, creditId)).status).toBe(200);
  });

  it('goes with its account, and is expected again when that of its credit goes', async () => {
    const savings = addAccount(db, { name: 'Savings' }).id;
    const { id: gone } = await add({ accountId: savings });
    const { id: kept } = await add();
    await link(kept, credit({ accountId: savings }).id);
    await link((await add({ accountId: savings })).id, credit().id);
    const lost = async (id: string) => (await call('GET', `/accounts/${id}`)).body.account.refunds;
    expect(await lost(savings)).toEqual({ expected: 1, received: 1 });
    expect(await lost(card)).toEqual({ expected: 0, received: 1 });
    db.delete(accounts).where(eq(accounts.id, savings)).run();
    expect((await call('GET', `/refunds/${gone}`)).status).toBe(404);
    expect(await read(kept)).toMatchObject({ status: 'expected', credit: null });
  });

  it('adds nothing up across currencies, also when an account changes its own', async () => {
    const savings = addAccount(db, { name: 'Savings' }).id;
    const { id } = await add();
    const { id: creditId } = credit({ accountId: savings });
    await link(id, creditId);
    const use = (currency: Currency) =>
      db.update(accounts).set({ currency }).where(eq(accounts.id, savings)).run();
    use('USD');
    expect(await read(id)).toMatchObject({ status: 'expected', credit: null, currency: 'CAD' });
    expect(await outlook()).toMatchObject({ refunds: 1, closing: 8000 });
    use('CAD');
    expect(await read(id)).toMatchObject({ status: 'received', credit: { id: creditId } });

    // While it is in another currency, another refund there can have the credit, and keeps it.
    use('USD');
    const { id: other } = await add({ accountId: savings });
    expect((await link(other, creditId)).status).toBe(200);
    use('CAD');
    expect((await read(id)).status).toBe('expected');
    expect((await read(other)).status).toBe('received');
  });

  async function month(date: string) {
    const query = `month=${periodOf(date, 'month')}&account=${card}`;
    const { days } = (await call('GET', `/calendar/month?${query}`)).body as CalendarMonth;
    const day = days.find((each) => each.date === date);
    return (day?.entries ?? []).map((entry) => [
      ...[entry.source, 'status' in entry ? entry.status : null, entry.name, entry.counted.in],
    ]);
  }

  it('is in the month on its expected day, and as its transaction once received', async () => {
    const { id } = await add();
    await add({ expectedDate: inDays(-2), amount: 10 });
    expect(await month(inDays(5))).toEqual([['refund', 'upcoming', shop, 8000]]);
    expect(await month(inDays(-2))).toEqual([['refund', 'overdue', shop, 10]]);
    const { id: payeeId } = addPayee(db, 'Tin Mitten');
    await link(id, credit({ payeeId, date: inDays(-1) }).id);
    expect(await month(inDays(5))).toEqual([]);
    expect(await month(inDays(-1))).toEqual([['transaction', null, 'Tin Mitten', 8000]]);
  });

  it('is only in the accounts asked for', async () => {
    const savings = addAccount(db, { name: 'Savings' }).id;
    await add({ accountId: savings });
    expect(await outlook()).toEqual({ refunds: 0, closing: 0, overdue: 0 });
    expect(await month(inDays(5))).toEqual([]);
  });
});

it('follows its payee and category when those are merged', async () => {
  const { id } = await add({ categoryId: clothing });
  const { id: to } = addPayee(db, 'Left Radish');
  const { payeeId: from } = db.select().from(expectedRefunds).get() ?? {};
  const shoes = addCategory(db, 'Shoes').id;
  const merges = [
    await call('POST', '/payees/merge', { fromIds: [from], toId: to }),
    await call('POST', `/categories/${clothing}/merge`, { toId: shoes }),
  ];
  expect(merges.map(({ status }) => status)).toEqual([204, 204]);
  expect(await read(id)).toMatchObject({ payeeName: 'Left Radish', categoryId: shoes });
});
