import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { transactions as table, transferRejections, transfers } from '../../../db/schema/index.ts';
import { addDays } from '../../../shared/dates.ts';
import { newId } from '../../../shared/ids.ts';
import type { Transaction } from '../../../shared/transactions.ts';
import type { TransferSide, TransferSuggestions } from '../../../shared/transfers.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTransaction,
  heardDuring,
  testApp,
} from '../../lib/testing.ts';

let db: Db;
let app: ReturnType<typeof testApp>['app'];
let everyday: string;
let savings: string;
let card: string;
let dollars: string;
let food: string;
let move: string;
let payment: string;
beforeEach(() => {
  ({ db, app } = testApp());
  everyday = addAccount(db, { name: 'Everyday' }).id;
  savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
  card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
  dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
  food = addCategory(db, 'Food').id;
  move = addCategory(db, 'Transfers', { kind: 'transfer', systemKey: 'transfer' }).id;
  const paid = { kind: 'transfer', systemKey: 'card_payment', parentId: move } as const;
  payment = addCategory(db, 'Card payment', paid).id;
});

async function call<T = Transaction>(method: string, path: string, json?: object, status = 200) {
  const response = await app.request(`/api/${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: json && JSON.stringify(json),
  });
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return JSON.parse(text || 'null') as T;
}
const add = (accountId: string, amount: number, more: object = {}) =>
  addTransaction(db, { accountId, amount, ...more }).id;
const read = (id: string) => call('GET', `transactions/${id}`);
const change = async <T = Transaction>(id: string, json: object, status = 200) => {
  const { amount, parts } = await read(id);
  const partsBefore = parts.map(({ id, amount }) => ({ id, amount }));
  const seen = 'parts' in json && { amountBefore: amount, partsBefore };
  return call<T>('PATCH', `transactions/${id}`, { ...seen, ...json }, status);
};
const refused = async (id: string, json: object) =>
  (await change<{ error: { code: string } }>(id, json, 422)).error.code;
const link = (a: string, b: string, status = 204) =>
  call<{ error: { code: string } }>('POST', 'transfers', { lineIds: [a, b] }, status);
const pairs = () =>
  db
    .select({ out: transfers.outTransactionId, in: transfers.inTransactionId })
    .from(transfers)
    .all();
const leftOut = { excludeFromPlan: true, excludeFromReports: true };
const otherSideOf = async ({ transfer }: { transfer: Transaction['transfer'] }) =>
  read(transfer?.transactionId ?? '');

describe('adding the other side', () => {
  const entered = { date: '2026-03-03', payeeName: 'Rainy days' };

  it('comes with a new transaction, on the same day and out of the plan and reports', async () => {
    let made: Transaction | undefined;
    const heard = await heardDuring(async () => {
      const json = { ...entered, accountId: everyday, amount: -5000, status: 'pending' };
      made = await call('POST', 'transactions', { ...json, transfer: { accountId: savings } }, 201);
    });
    const out = made as unknown as Transaction;
    const into = await otherSideOf(out);
    expect(out).toMatchObject({ categoryId: move, ...leftOut, transfer: { accountId: savings } });
    expect(into).toMatchObject({
      ...entered,
      accountId: savings,
      amount: 5000,
      status: 'pending',
      reviewed: true,
      categoryId: move,
      ...leftOut,
      transfer: { transactionId: out.id, accountId: everyday },
    });
    expect(pairs()).toEqual([{ out: out.id, in: into.id }]);
    expect(heard).toEqual([[out.id, into.id].toSorted()]);
  });

  it('works for money that comes in, and for a transaction that is there', async () => {
    const id = add(savings, 700, { categoryId: food });
    const into = await change(id, { amount: 800, transfer: { accountId: everyday } });
    expect(into).toMatchObject({ amount: 800, categoryId: move, ...leftOut });
    expect(await otherSideOf(into)).toMatchObject({ accountId: everyday, amount: -800 });
    expect(pairs()).toEqual([{ out: into.transfer?.transactionId, in: id }]);
  });

  it('is a card payment when the money goes to a card', async () => {
    const paid = await change(add(everyday, -900), { transfer: { accountId: card } });
    expect(paid.categoryId).toBe(payment);
    expect((await otherSideOf(paid)).categoryId).toBe(payment);
    const cash = await change(add(card, -900), { transfer: { accountId: everyday } });
    expect(cash.categoryId).toBe(move);
  });

  it('keeps a transfer category and exclusions that were chosen', async () => {
    const own = addCategory(db, 'To Robin', { kind: 'transfer' }).id;
    const chosen = { categoryId: own, excludeFromPlan: false };
    const row = await change(add(everyday, -900), { ...chosen, transfer: { accountId: savings } });
    expect(row).toMatchObject({ ...chosen, excludeFromReports: true });
  });

  it('needs an amount of its own in another currency', async () => {
    const id = add(everyday, -1000);
    expect(await refused(id, { transfer: { accountId: dollars } })).toBe('needs_amount');
    expect(await refused(id, { transfer: { accountId: dollars, amount: -730 } })).toBe(
      'same_direction',
    );
    expect(await refused(id, { transfer: { accountId: savings, amount: 999 } })).toBe(
      'other_amount',
    );
    expect(await refused(id, { transfer: { accountId: everyday } })).toBe('same_account');
    // Nothing is left of what was refused.
    expect(db.select().from(table).all()).toHaveLength(1);
    const row = await change(id, { transfer: { accountId: dollars, amount: 730 } });
    expect(await otherSideOf(row)).toMatchObject({ amount: 730, accountId: dollars });
  });

  it('links parts of a split, new ones and those that are there', async () => {
    const parts = [
      { amount: -100, transfer: { accountId: savings } },
      { amount: -200, categoryId: food },
      { amount: -300, transfer: { accountId: card } },
    ];
    const values = { date: '2026-03-03', accountId: everyday, amount: -600 };
    const split = await call('POST', 'transactions', { ...values, parts }, 201);
    expect(split.parts.map(({ transfer }) => transfer?.accountId)).toEqual([
      savings,
      undefined,
      card,
    ]);
    const [a, b, c] = split.parts as [Transaction, Transaction, Transaction];
    expect(await otherSideOf(a)).toMatchObject({
      amount: 100,
      transfer: { transactionId: split.id, partId: a.id },
    });
    const changed = await change(split.id, {
      amount: -700,
      parts: [
        { id: a.id, amount: -100 },
        { id: b.id, amount: -200, transfer: { accountId: savings } },
        { id: c.id, amount: -300 },
        { amount: -100, transfer: { accountId: card } },
      ],
    });
    expect(changed.parts.map(({ transfer }) => transfer?.accountId)).toEqual([
      savings,
      savings,
      card,
      card,
    ]);
    expect(await otherSideOf(changed.parts[3] as Transaction)).toMatchObject({ amount: 100 });
  });
});

describe('linking two transactions', () => {
  it('takes them in any order, and makes both transfers', async () => {
    const [into, out] = [add(savings, 500, { date: '2026-03-12' }), add(everyday, -500)];
    const heard = await heardDuring(() => link(into, out));
    expect(pairs()).toEqual([{ out, in: into }]);
    expect(await read(out)).toMatchObject({ categoryId: move, ...leftOut, date: '2026-03-10' });
    expect(await read(into)).toMatchObject({ categoryId: move, ...leftOut, date: '2026-03-12' });
    expect(heard).toEqual([[into, out].toSorted()]);
  });

  it('refuses what cannot be the two sides of one move', async () => {
    const out = add(everyday, -500);
    const split = await read(add(savings, 500, { parts: [{ amount: 200 }, { amount: 300 }] }));
    for (const [other, code] of [
      [add(everyday, 500), 'same_account'],
      [add(savings, -500), 'same_direction'],
      [add(savings, 0), 'same_direction'],
      [add(savings, 501), 'other_amount'],
      [split.id, 'split_side'],
    ] as const) {
      expect((await link(out, other, 422)).error.code).toBe(code);
    }
    await link(out, newId(), 404);
    await link(out, add(savings, 500, { deletedAt: '2026-03-11T00:00:00.000Z' }), 404);
    await link(out, add(savings, 500));
    expect((await link(out, add(savings, 500), 422)).error.code).toBe('already_linked');
    expect(pairs()).toHaveLength(1);
  });

  it('links two currencies whatever the amounts are', async () => {
    await link(add(everyday, -1000), add(dollars, 731));
    expect(pairs()).toHaveLength(1);
  });

  it('lets a new link take the place of one whose other side is deleted', async () => {
    const [out, first, second] = [add(everyday, -500), add(savings, 500), add(savings, 500)];
    await link(out, first);
    await call('DELETE', `transactions/${first}`, undefined, 204);
    await link(out, second);
    expect(pairs()).toEqual([{ out, in: second }]);
    const back = await call('POST', `transactions/${first}/restore`);
    expect(back).toMatchObject({ transfer: null });
  });
});

describe('unlinking', () => {
  it('leaves both sides as transfers that are not suggested again', async () => {
    const [out, into] = [add(everyday, -500), add(savings, 500)];
    await link(out, into);
    const { transfer } = await read(out);
    const heard = await heardDuring(() =>
      call('DELETE', `transfers/${transfer?.id}`, undefined, 204),
    );
    expect(heard).toEqual([[out, into].toSorted()]);
    for (const id of [out, into]) {
      expect(await read(id)).toMatchObject({ transfer: null, categoryId: move, ...leftOut });
    }
    await call('DELETE', `transfers/${transfer?.id}`, undefined, 404);
    expect(await suggested()).toEqual([]);
    // Now each goes its own way.
    await change(out, { amount: -900, date: '2026-04-01', accountId: card });
    expect(await read(into)).toMatchObject({ amount: 500, date: '2026-03-10' });
    // Linking them by hand takes that back.
    await change(out, { amount: -500, accountId: everyday });
    await link(out, into);
    expect(db.select().from(transferRejections).all()).toEqual([]);
  });
});

describe('changing one side', () => {
  let out: string;
  let into: string;
  beforeEach(async () => {
    out = add(everyday, -500);
    into = add(savings, 500, { date: '2026-03-11', status: 'pending' });
    await link(out, into);
  });

  it('changes the amount and the date of the other in the same step', async () => {
    const heard = await heardDuring(() => change(into, { amount: 650, date: '2026-03-20' }));
    expect(await read(out)).toMatchObject({ amount: -650, date: '2026-03-20', status: 'cleared' });
    expect(await read(into)).toMatchObject({ status: 'pending' });
    expect(heard).toEqual([[out, into].toSorted()]);
  });

  it('leaves everything else of the other side alone', async () => {
    await change(out, { notes: 'For the trip', payeeName: 'Robin', reviewed: true, flag: 'red' });
    expect(await read(into)).toMatchObject({ notes: null, payeeId: null, date: '2026-03-11' });
  });

  it('turns the transfer round when the amount changes direction', async () => {
    await change(out, { amount: 500 });
    expect(await read(into)).toMatchObject({ amount: -500, transfer: { transactionId: out } });
    expect(pairs()).toEqual([{ out: into, in: out }]);
  });

  it('refuses what would break it, and changes neither side', async () => {
    const before = [await read(out), await read(into)];
    expect(await refused(out, { accountId: card })).toBe('linked_transfer');
    expect(await refused(out, { amount: 0 })).toBe('linked_transfer');
    expect(await refused(out, { transfer: { accountId: card } })).toBe('linked_transfer');
    const parts = [{ amount: -100 }, { amount: -400 }];
    expect(await refused(out, { parts })).toBe('linked_transfer');
    expect(await refused(out, { amount: -600, tagIds: [newId()] })).toBe('unprocessable_entity');
    expect([await read(out), await read(into)]).toEqual(before);
  });

  it('follows into a closed account', async () => {
    await call('PATCH', `accounts/${savings}`, { closed: true });
    await change(out, { amount: -650 });
    expect((await read(into)).amount).toBe(650);
  });

  it('leaves a deleted side alone, which comes back without the link', async () => {
    await call('DELETE', `transactions/${into}`, undefined, 204);
    await change(out, { amount: -650, date: '2026-04-01' });
    const back = await call('POST', `transactions/${into}/restore`);
    expect(back).toMatchObject({ amount: 500, date: '2026-03-11', unlinked: true });
  });

  it('takes both sides along when both are deleted, and back', async () => {
    const target = { kind: 'rows', ids: [out, into] };
    await call('POST', 'transactions/bulk/delete', { target });
    expect(pairs()).toHaveLength(1);
    await call('POST', 'transactions/bulk/restore', { ids: [out, into] });
    expect((await read(out)).transfer?.transactionId).toBe(into);
  });

  it('keeps the amounts of two currencies apart, and only shares the day', async () => {
    const [cad, usd] = [add(everyday, -1000), add(dollars, 730)];
    await link(cad, usd);
    await change(cad, { amount: -1100, date: '2026-03-25' });
    expect(await read(usd)).toMatchObject({ amount: 730, date: '2026-03-25' });
    expect(await refused(cad, { amount: 1100 })).toBe('linked_transfer');
  });
});

describe('a part of a split as a side', () => {
  let split: Transaction;
  let kept: string;
  let moved: string;
  let into: string;
  beforeEach(async () => {
    split = await read(
      add(everyday, 3000, { parts: [{ amount: 3400, categoryId: food }, { amount: -400 }] }),
    );
    [kept, moved] = split.parts.map(({ id }) => id) as [string, string];
    into = add(savings, 400);
    await link(moved, into);
  });

  it('has its amount mirrored when the split changes', async () => {
    const parts = [
      { id: kept, amount: 3500 },
      { id: moved, amount: -500 },
    ];
    await change(split.id, { parts });
    expect((await read(into)).amount).toBe(500);
  });

  it('is changed in its split and not from the other side', async () => {
    expect(await refused(into, { amount: 450 })).toBe('linked_transfer');
    const gone = [{ id: kept, amount: 3400 }, { amount: -400 }];
    expect(await refused(split.id, { parts: gone })).toBe('linked_transfer');
    expect(await refused(split.id, { parts: [] })).toBe('linked_transfer');
    expect((await read(split.id)).parts.map(({ amount }) => amount)).toEqual([3400, -400]);
  });

  it('takes its split and all that is linked to that to another day', async () => {
    const paid = add(card, -3400);
    await link(kept, paid);
    await change(into, { date: '2026-04-04' });
    for (const id of [split.id, paid, into]) expect((await read(id)).date).toBe('2026-04-04');
    const dates = db.select().from(table).where(eq(table.parentId, split.id)).all();
    expect(dates.map(({ date }) => date)).toEqual(['2026-04-04', '2026-04-04']);
  });
});

const suggestions = () => call<TransferSuggestions>('GET', 'transfers/suggestions');
const suggested = async () =>
  (await suggestions()).items.map(({ out, in: into }) => [out.id, into.id]);

describe('suggestions', () => {
  it('offers opposite amounts in two accounts within five days', async () => {
    const at = (accountId: string, amount: number, day: number, more = {}) =>
      add(accountId, amount, { date: `2026-03-${String(day).padStart(2, '0')}`, ...more });
    const robin = addPayee(db, 'Robin').id;
    const wanted = [
      [at(everyday, -100, 10, { payeeId: robin }), at(savings, 100, 15)],
      [at(everyday, -200, 9, { categoryId: move }), at(card, 200, 4, { categoryId: food })],
    ];
    at(everyday, -300, 10);
    at(savings, 300, 16);
    at(everyday, -400, 10);
    at(everyday, 400, 10);
    at(everyday, -500, 10);
    at(dollars, 500, 10);
    at(everyday, -600, 10);
    at(savings, 600, 10, { deletedAt: '2026-03-11T00:00:00.000Z' });
    await link(at(everyday, -700, 10), at(savings, 700, 10));
    // What the owner called groceries is not a transfer.
    at(everyday, -800, 10);
    await change(at(savings, 800, 10), { categoryId: food });
    // Neither is a split as a whole, but a part of it can be.
    at(everyday, -900, 10);
    const split = await read(at(savings, 900, 10, { parts: [{ amount: 850 }, { amount: 50 }] }));
    wanted.push([at(card, -50, 10), split.parts[1]?.id as string]);

    const answer = await suggestions();
    expect(answer.count).toBe(3);
    const found = answer.items.map(({ out, in: into }) => [out.id, into.id]);
    expect(found.toSorted()).toEqual(wanted.toSorted());
    expect(answer.items[0]).toEqual({
      out: {
        id: wanted[0]?.[0],
        transactionId: wanted[0]?.[0],
        accountId: everyday,
        date: '2026-03-10',
        amount: -100,
        name: 'Robin',
        categoryId: null,
      },
      in: expect.objectContaining({ id: wanted[0]?.[1], name: null }),
    });
  });

  it('puts each line in one pair at most, with the nearest day', async () => {
    const near = add(everyday, -100, { date: '2026-03-12' });
    const far = add(everyday, -100, { date: '2026-03-10' });
    const into = add(savings, 100, { date: '2026-03-13' });
    expect(await suggested()).toEqual([[near, into]]);
    await call('POST', 'transfers/rejections', { outLineId: near, inLineId: into }, 204);
    expect(await suggested()).toEqual([[far, into]]);
    await link(far, into);
    expect(await suggested()).toEqual([]);
  });

  it('remembers what was turned down, until that is taken back', async () => {
    const pair = { outLineId: add(everyday, -100), inLineId: add(savings, 100) };
    await call('POST', 'transfers/rejections', pair, 204);
    await call('POST', 'transfers/rejections', pair, 204);
    expect(await suggestions()).toEqual({ count: 0, items: [] });
    await call('POST', 'transfers/rejections/undo', pair, 204);
    expect((await suggestions()).count).toBe(1);
    await call('POST', 'transfers/rejections', { ...pair, inLineId: newId() }, 404);
  });

  it('offers a side again when its other side is deleted', async () => {
    const [out, first, second] = [add(everyday, -100), add(savings, 100), add(card, 100)];
    await link(out, first);
    expect(await suggested()).toEqual([]);
    await call('DELETE', `transactions/${first}`, undefined, 204);
    expect(await suggested()).toEqual([[out, second]]);
  });
});

describe('candidates for the other side', () => {
  const find = (query: Record<string, string | number>) => {
    const all = { ownAccountId: everyday, accountId: savings, date: '2026-03-10', ...query };
    const params = new URLSearchParams(
      Object.entries(all).map(([key, value]) => [key, `${value}`]),
    );
    return call<TransferSide[]>('GET', `transfers/candidates?${params}`);
  };
  const idsOf = (sides: TransferSide[]) => sides.map(({ id }) => id);

  it('finds the same amount in a month around, the nearest first', async () => {
    const [late, near] = [
      add(savings, 100, { date: '2026-03-31' }),
      add(savings, 100, { date: '2026-03-08' }),
    ];
    add(savings, 100, { date: '2026-04-10' });
    add(savings, 101);
    add(savings, -100);
    add(card, 100);
    await link(add(savings, 100), add(card, -100));
    expect(idsOf(await find({ amount: -100 }))).toEqual([near, late]);
    expect(await find({ amount: 0 })).toEqual([]);
    expect(await find({ amount: -100, accountId: everyday })).toEqual([]);
  });

  it('finds a plausible amount in another currency', async () => {
    const [less, more] = [add(dollars, 730), add(dollars, 1990, { date: '2026-03-15' })];
    for (const amount of [499, 2001, -730]) add(dollars, amount);
    add(dollars, 730, { date: '2026-03-16' });
    expect(idsOf(await find({ amount: -1000, accountId: dollars }))).toEqual([less, more]);
  });
});

it('never leaves half a pair, whatever is changed, linked, unlinked and deleted', async () => {
  let seed = 7;
  const random = (below: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  const pick = <T>(list: T[]) => list[random(list.length)] as T;
  const accountIds = [everyday, savings, card, dollars];
  const ids = Array.from({ length: 24 }, (_, index) =>
    add(accountIds[index % 4] as string, (index % 8 < 4 ? -1 : 1) * 100 * (1 + (index % 3))),
  );
  let mostLinked = 0;
  for (let round = 0; round < 250; round += 1) {
    const id = pick(ids);
    const row = await app.request(`/api/transactions/${id}`);
    const isThere = row.status === 200;
    const { transfer } = isThere ? ((await row.json()) as Transaction) : { transfer: null };
    const send = (method: string, path: string, json?: object) =>
      app.request(`/api/${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: json && JSON.stringify(json),
      });
    const actions = [
      () => send('PATCH', `transactions/${id}`, { amount: (random(9) - 4) * 100 }),
      () => send('PATCH', `transactions/${id}`, { date: addDays('2026-03-10', random(9)) }),
      () => send('PATCH', `transactions/${id}`, { accountId: pick(accountIds) }),
      () => send('POST', 'transfers', { lineIds: [id, pick(ids)] }),
      () => send('POST', 'transfers', { lineIds: [id, pick(ids)] }),
      () => (transfer ? send('DELETE', `transfers/${transfer.id}`) : undefined),
      () => send(isThere ? 'DELETE' : 'POST', `transactions/${id}${isThere ? '' : '/restore'}`),
    ];
    const answer = await pick(actions)();
    expect(answer?.status ?? 200).toBeLessThan(500);

    const broken = db.all(sql`
      select o.id, i.id from transfers x
      join transactions o on o.id = x.out_transaction_id
      join transactions i on i.id = x.in_transaction_id
      join accounts a on a.id = o.account_id
      join accounts b on b.id = i.account_id
      where o.deleted_at is null and i.deleted_at is null and (
        o.account_id = i.account_id or o.amount >= 0 or i.amount <= 0
        or (a.currency = b.currency and o.amount <> -i.amount))`);
    expect(broken, `round ${round}`).toEqual([]);
    mostLinked = Math.max(mostLinked, pairs().length);
  }
  expect(mostLinked).toBeGreaterThan(2);
});
