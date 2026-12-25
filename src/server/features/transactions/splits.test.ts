import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { transactions as table, transfers } from '../../../db/schema/index.ts';
import { newId } from '../../../shared/ids.ts';
import { allocate } from '../../../shared/money.ts';
import type {
  Transaction,
  TransactionPart,
  TransactionTotals,
} from '../../../shared/transactions.ts';
import { accountBalance, ledgerLines } from '../../lib/ledger.ts';
import {
  addAccount,
  addCategory,
  addTag,
  addTransaction,
  heardDuring,
  requester,
  testApp,
} from '../../lib/testing.ts';

let db: Db;
let request: ReturnType<typeof requester>;
let everyday: string;
let food: string;
let home: string;
let move: string;
let trip: string;
beforeEach(() => {
  const made = testApp();
  db = made.db;
  request = requester(made.app, '/api/transactions');
  everyday = addAccount(db, { name: 'Everyday' }).id;
  [food, home] = [addCategory(db, 'Food').id, addCategory(db, 'Home').id];
  move = addCategory(db, 'Moves', { kind: 'transfer' }).id;
  trip = addTag(db, 'Trip').id;
});

async function ask<T = Transaction>(method: string, path: string, json?: object, status = 200) {
  const answer = await request(method, path, json);
  expect(answer.status, JSON.stringify(answer.body)).toBe(status);
  return answer.body as T;
}
const add = (values: Partial<Parameters<typeof addTransaction>[1]> = {}) =>
  addTransaction(db, { accountId: everyday, amount: -1000, ...values }).id;
const read = (id: string) => ask('GET', `/${id}`);
const known = ({ amount, parts }: Transaction) => ({
  amountBefore: amount,
  partsBefore: parts.map(({ id, amount }) => ({ id, amount })),
});
/** Along with parts goes what is stored now, unless `json` says what it was made from. */
const change = async (id: string, json: object, status = 200) =>
  ask('PATCH', `/${id}`, { ...('parts' in json && known(await read(id))), ...json }, status);
const amounts = ({ parts }: Transaction) => parts.map(({ amount }) => amount);
const counted = { excludeFromPlan: false, excludeFromReports: false };
const leftOut = { excludeFromPlan: true, excludeFromReports: true };

describe('splitting', () => {
  it('adds a transaction with its parts, each with what is its own', async () => {
    const parts = [
      { amount: -900, categoryId: food, notes: ' Bread ', tagIds: [trip] },
      { amount: -400, categoryId: move },
      { amount: -200, categoryId: move, excludeFromReports: false },
      { amount: 500, categoryId: home, excludeFromPlan: true },
    ];
    const split = await ask(
      'POST',
      '',
      { date: '2026-03-03', accountId: everyday, amount: -1000, notes: 'Shop', parts },
      201,
    );
    expect(split).toMatchObject({ amount: -1000, categoryId: null, notes: 'Shop', ...counted });
    expect(split.parts).toMatchObject([
      { ...parts[0], notes: 'Bread', ...counted, derivedExclusions: [] },
      { ...parts[1], ...leftOut, derivedExclusions: ['excludeFromPlan', 'excludeFromReports'] },
      { ...parts[2], excludeFromPlan: true, derivedExclusions: ['excludeFromPlan'] },
      { ...parts[3], excludeFromReports: false, derivedExclusions: [] },
    ]);
  });

  it('takes the place of the category, and gives it back with the whole', async () => {
    const id = add({ categoryId: move });
    const parts = [
      { amount: -300, categoryId: food },
      { amount: -700, categoryId: null },
    ];
    expect(await change(id, { categoryId: null, parts })).toMatchObject({
      categoryId: null,
      ...counted,
      parts,
    });
    const whole = await change(id, { categoryId: move, parts: [] });
    expect(whole).toMatchObject({ categoryId: move, ...leftOut, amount: -1000, parts: [] });
  });

  it('changes the total together with the parts, and the balance with it', async () => {
    const id = add({ parts: [{ amount: -400, notes: 'a' }, { amount: -600 }] });
    const [a, b] = (await read(id)).parts;
    const changed = await change(id, {
      amount: -1250,
      date: '2026-03-20',
      parts: [{ id: a?.id, amount: -650 }, { id: b?.id, amount: -700 }, { amount: 100 }],
    });
    expect(changed).toMatchObject({ amount: -1250, date: '2026-03-20' });
    expect(amounts(changed)).toEqual([-650, -700, 100]);
    expect(changed.parts[0]).toMatchObject({ id: a?.id, notes: 'a' });
    expect(accountBalance(db, everyday, '2026-03-20')).toBe(-1250);
    expect(ledgerLines(db, { scope: 'all', to: '2026-03-19' })).toEqual([]);
    // The whole again, with another amount.
    expect(await change(id, { amount: -80, parts: [] })).toMatchObject({ amount: -80, parts: [] });
  });

  it('changes only what is sent of a part, and marks only that as set by hand', async () => {
    const id = add({
      parts: [{ amount: -400, categoryId: food, notes: 'a', tagIds: [trip] }, { amount: -600 }],
    });
    const [a, b] = (await read(id)).parts;
    const manual = (part?: { id: string }) =>
      db
        .select()
        .from(table)
        .where(eq(table.id, part?.id ?? ''))
        .get()?.manualFields;
    await change(id, { parts: [{ id: a?.id, amount: -400, notes: null }, b] }, 400);
    await change(id, {
      parts: [
        { id: a?.id, amount: -500, notes: null },
        { id: b?.id, amount: -500 },
      ],
    });
    expect((await read(id)).parts[0]).toMatchObject({
      categoryId: food,
      tagIds: [trip],
      notes: null,
    });
    expect([manual(a), manual(b)]).toEqual([['notes'], []]);
  });

  it('takes the exclusions of a part as they should end up, also with a transfer category', async () => {
    const id = add({ parts: [{ amount: -400, categoryId: food }, { amount: -600 }] });
    const [a, b] = (await read(id)).parts;
    const rest = { id: b?.id, amount: -600 };
    const first = { id: a?.id, amount: -400 };
    const given = { categoryId: move, excludeFromPlan: false, excludeFromReports: true };
    const changed = await change(id, { parts: [{ ...first, ...given }, rest] });
    expect(changed.parts[0]).toMatchObject(given);
    const back = await change(id, { parts: [{ ...first, categoryId: food }, rest] });
    expect(back.parts[0]).toMatchObject(counted);
  });

  it('is refused when it does not add up, and changes nothing', async () => {
    const id = add({ categoryId: food, notes: 'before' });
    const parts = [{ amount: -300 }, { amount: -600 }];
    const answer = await change(id, { notes: 'after', parts }, 422);
    expect(answer).toMatchObject({ error: { code: 'unbalanced_split' } });
    await change(id, { amount: -800, parts }, 422);
    await change(id, { parts: [{ amount: -1000 }] }, 400);
    await change(id, { parts: [{ amount: -300, categoryId: newId() }, { amount: -700 }] }, 422);
    await change(id, { parts: [{ amount: -300, tagIds: [newId()] }, { amount: -700 }] }, 422);
    await change(id, { parts: [{ id: newId(), amount: -300 }, { amount: -700 }] }, 422);
    await change(id, { parts: [{ amount: -999.5 }, { amount: -0.5 }] }, 400);
    await change(id, { categoryId: food, parts: [{ amount: -300 }, { amount: -700 }] }, 422);
    expect(await read(id)).toMatchObject({ categoryId: food, notes: 'before', parts: [] });
  });

  it('is not saved over parts that came from elsewhere meanwhile', async () => {
    const id = add({ parts: [{ amount: -600 }, { amount: -400 }] });
    const before = known(await read(id));
    const [a, b] = before.partsBefore;
    const elsewhere = [{ ...a, amount: -500 }, { ...b }, { amount: -100, notes: 'Gift' }];
    const now = await change(id, { ...before, parts: elsewhere });
    const answer = await change(id, { ...before, notes: 'x', parts: before.partsBefore }, 409);
    expect(answer).toMatchObject({ error: { code: 'split_changed' } });
    expect(await read(id)).toEqual(now);
    const [c, , e] = known(now).partsBefore;
    await change(id, { parts: [], partsBefore: [c, c, e] }, 409);
    await change(id, { parts: [] });
    // Two that both split what was whole.
    const halves = [{ amount: -500 }, { amount: -500 }];
    await change(id, { parts: halves, partsBefore: [] });
    await change(id, { parts: halves, partsBefore: [] }, 409);
    expect(amounts(await read(id))).toEqual([-500, -500]);
    // Whoever sends parts has to say what they were made from.
    await ask('PATCH', `/${id}`, { parts: halves }, 400);
    await ask('PATCH', `/${id}`, { parts: halves, partsBefore: [] }, 400);
  });

  it('is not made from an amount that changed meanwhile', async () => {
    const id = add();
    const before = known(await read(id));
    await change(id, { amount: -1200 });
    const halves = [{ amount: -500 }, { amount: -500 }];
    for (const json of [{ parts: halves }, { amount: -1000, parts: halves }]) {
      const answer = await change(id, { ...before, ...json }, 409);
      expect(answer).toMatchObject({ error: { code: 'split_changed' } });
    }
    expect(await read(id)).toMatchObject({ amount: -1200, parts: [] });
  });

  it('keeps the tags that were given to a part elsewhere meanwhile', async () => {
    const [work, party] = [addTag(db, 'Work').id, addTag(db, 'Birthdays').id];
    const id = add({ parts: [{ amount: -400, tagIds: [trip] }, { amount: -600 }] });
    const before = known(await read(id));
    const [a, b] = before.partsBefore;
    const save = (changes: object) =>
      change(id, { ...before, parts: [{ ...a, ...changes }, { ...b }] });
    await save({ addTagIds: [party] });
    const saved = await save({ addTagIds: [work], removeTagIds: [trip] });
    expect(saved.parts[0]?.tagIds.toSorted()).toEqual([party, work].toSorted());
    await change(id, { parts: [{ ...a, addTagIds: [newId()] }, { ...b }] }, 422);
    const added = await change(id, {
      parts: [{ ...a }, { ...b, amount: -500 }, { amount: -100, addTagIds: [trip] }],
    });
    expect(added.parts[2]?.tagIds).toEqual([trip]);
  });

  it('counts as much as the whole did, also as a transfer that the owner counts', async () => {
    const spent = () =>
      ledgerLines(db, { scope: 'reports' }).reduce((sum, { amount }) => sum + amount, 0);
    add({ amount: -50, categoryId: food });
    for (const exclusions of [counted, leftOut, { ...counted, excludeFromReports: true }]) {
      const id = add({ categoryId: move, ...exclusions });
      const before = spent();
      const parts = [
        { amount: -400, categoryId: move, ...exclusions },
        { amount: -600, categoryId: move, ...exclusions },
      ];
      await change(id, { categoryId: null, ...counted, parts });
      expect(spent()).toBe(before);
      const whole = await change(id, { categoryId: move, ...exclusions, parts: [] });
      expect(whole).toMatchObject(exclusions);
      expect(spent()).toBe(before);
    }
  });

  it('is announced once, as a change of the whole transaction', async () => {
    const id = add();
    const parts = [{ amount: -300 }, { amount: -700 }];
    expect(await heardDuring(() => change(id, { notes: 'x', parts }))).toEqual([[id]]);
  });
});

describe('a split and transfers', () => {
  const link = (outTransactionId: string, inTransactionId: string) =>
    db.insert(transfers).values({ outTransactionId, inTransactionId }).run();

  it('is out of date before it is anything else', async () => {
    const savings = addAccount(db, { name: 'Savings' }).id;
    const id = add({ parts: [{ amount: -400, categoryId: move }, { amount: -600 }] });
    const before = known(await read(id));
    const [a, b] = before.partsBefore;
    await change(id, {
      parts: [
        { ...a, amount: -300 },
        { ...b, amount: -700 },
      ],
    });
    link(a?.id ?? '', add({ amount: 300, accountId: savings }));
    const answer = await change(id, { ...before, parts: before.partsBefore }, 409);
    expect(answer).toMatchObject({ error: { code: 'split_changed' } });
  });

  it('keeps the part that is linked as it is, and lets the others and the total change', async () => {
    const savings = addAccount(db, { name: 'Savings' }).id;
    const id = add({ parts: [{ amount: -400, categoryId: move }, { amount: -600 }] });
    const [a, b] = (await read(id)).parts as [TransactionPart, TransactionPart];
    link(a.id, add({ amount: 400, accountId: savings }));
    const kept = { id: a.id, amount: -400 };
    const answer = await change(id, { amount: -900, parts: [kept, { id: b.id, amount: -500 }] });
    expect(answer.parts[0]?.transfer).toMatchObject({ accountId: savings });
    for (const [amount, parts] of [
      [
        -900,
        [
          { ...kept, amount: -300 },
          { id: b.id, amount: -600 },
        ],
      ],
      [-900, [{ id: b.id, amount: -500 }, { amount: -400 }]],
      [-900, []],
    ] as const) {
      const refused = await change(id, { amount, parts }, 422);
      expect(refused).toMatchObject({ error: { code: 'linked_transfer' } });
    }
  });

  it('cannot take the place of a side', async () => {
    const savings = addAccount(db, { name: 'Savings' }).id;
    const id = add({ categoryId: move });
    link(id, add({ amount: 1000, accountId: savings }));
    const refused = await change(id, { parts: [{ amount: -400 }, { amount: -600 }] }, 422);
    expect(refused).toMatchObject({ error: { code: 'linked_transfer' } });
  });
});

/** What the database holds, added up without any of the app's own code. */
const plainSums = () =>
  db.all<{ category: string | null; lines: number; total: number }>(
    sql`select c.name as category, count(*) as lines, sum(t.amount) as total
       from transactions t left join categories c on c.id = t.category_id
       left join transactions p on p.id = t.parent_id
       where t.deleted_at is null and p.deleted_at is null
         and not exists (select 1 from transactions x where x.parent_id = t.id)
       group by 1 order by 1`,
  );

it('keeps every line under its category, however often transactions are split', async () => {
  let seed = 7;
  const random = (below: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  const pick = () => [food, home, move, null][random(4)] as string | null;
  const ids = Array.from({ length: 25 }, () => add({ amount: random(20_000) - 10_000 }));
  const deleted = new Set<string>();
  for (let round = 0; round < 120; round += 1) {
    const id = ids[random(ids.length)] as string;
    if (deleted.has(id)) {
      await ask('POST', `/${id}/restore`);
      deleted.delete(id);
      continue;
    }
    if (random(6) === 0) {
      await ask('DELETE', `/${id}`, undefined, 204);
      deleted.add(id);
      continue;
    }
    const { parts: before } = await read(id);
    const amount = random(20_000) - 10_000;
    const count = random(5);
    const shares = count < 2 ? [] : allocate(amount, Array(count).fill(1));
    // Money back in one part, which the first has to make up for.
    if (shares.length > 0) shares.splice(0, 2, (shares[0] ?? 0) - 321, (shares[1] ?? 0) + 321);
    const parts = shares.map((share, index) => ({
      ...(random(2) === 0 && before[index] && { id: before[index].id }),
      amount: share,
      categoryId: pick(),
    }));
    await change(id, { amount, parts, ...(parts.length === 0 && { categoryId: pick() }) });
  }

  const sums = plainSums();
  expect(sums.length).toBe(4);
  const lines = ledgerLines(db, { scope: 'all' });
  const names = new Map([
    [food, 'Food'],
    [home, 'Home'],
    [move, 'Moves'],
  ]);
  const groups = Map.groupBy(lines, (line) => names.get(line.categoryId ?? '') ?? null);
  const own = sums.map(({ category }) => {
    const group = groups.get(category) ?? [];
    return { category, lines: group.length, total: group.reduce((sum, l) => sum + l.amount, 0) };
  });
  expect(own).toEqual(sums);
  const totals = await ask<TransactionTotals>('GET', '/totals');
  expect(totals.count).toBe(ids.length - deleted.size);
  const net = sums.reduce((sum, { total }) => sum + total, 0);
  expect(totals.currencies[0]?.net).toBe(net);
  expect(accountBalance(db, everyday, '2026-12-31')).toBe(net);
});
