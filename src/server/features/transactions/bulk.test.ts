import { eq, isNull, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { categories, payees, transactions as table, transfers } from '../../../db/schema/index.ts';
import { newId } from '../../../shared/ids.ts';
import type {
  BulkChanges,
  BulkDeletion,
  BulkResult,
  BulkTarget,
  BulkUndone,
  ChangedLines,
  Transaction,
  TransactionPage,
} from '../../../shared/transactions.ts';
import { registerListener } from '../../lib/hooks.ts';
import { ledgerLines } from '../../lib/ledger.ts';
import { quick } from '../../lib/test-mode.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
  type createTestDb,
  testApp,
} from '../../lib/testing.ts';
import { createTransactions, updateTransactions } from '../../lib/transactions.ts';
import { linkLines } from '../transfers/link.ts';
import { changeInBulk } from './bulk.ts';

let db: Db;
let app: ReturnType<typeof testApp>['app'];
let everyday: string;
let food: string;
let home: string;
let trip: string;
let work: string;
beforeEach(() => {
  ({ db, app } = testApp());
  everyday = addAccount(db, { name: 'Everyday' }).id;
  [food, home] = [addCategory(db, 'Food').id, addCategory(db, 'Home').id];
  [trip, work] = [addTag(db, 'Trip').id, addTag(db, 'Work').id];
});

const add = (values: Partial<Parameters<typeof addTransaction>[1]> = {}) =>
  addTransaction(db, { accountId: everyday, amount: -1000, ...values }).id;

async function call<T>(method: string, path: string, body?: unknown, status = 200): Promise<T> {
  const response = await app.request(`/api/transactions${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return JSON.parse(text);
}
const rows = (...ids: string[]) => ({ kind: 'rows', ids });
const matching = (filter: object = {}, rest: object = {}) => ({
  kind: 'matching',
  filter,
  ...rest,
});
const changeForUndo = (target: object, changes: BulkChanges) =>
  call<BulkResult>('POST', '/bulk', { target, changes });
/** What the owner is told of a change, without what undoes it. */
async function change(target: object, changes: BulkChanges): Promise<Omit<BulkResult, 'undo'>> {
  const { undo: _, ...counts } = await changeForUndo(target, changes);
  return counts;
}
const read = (id: string) => call<Transaction>('GET', `/${id}`);
const result = (
  changed: number,
  { partly = 0, ...skipped }: Partial<BulkResult['skipped'] & { partly: number }> = {},
): Omit<BulkResult, 'undo'> => ({
  changed,
  partly,
  skipped: { split: 0, unchanged: 0, missing: 0, ...skipped },
});

/** What the app announces from here on, until the test ends. */
function announcements() {
  const events: unknown[] = [];
  onTestFinished(
    registerListener('transactions.changed', ({ db: _, ...event }) => void events.push(event), {
      name: 'test',
      phase: 'notify',
    }),
  );
  return events;
}

const stored = (id: string) => db.select().from(table).where(eq(table.id, id)).get();

/** Every line by its notes, as the totals of the app see it. */
const lines = () =>
  Object.fromEntries(ledgerLines(db, { scope: 'all' }).map((line) => [line.notes, line]));

/** A split of three parts, called a, b and c, and the ids of the split and the parts. */
function addSplit(values: Partial<Parameters<typeof addTransaction>[1]> = {}) {
  const id = add({
    amount: -900,
    parts: [
      { amount: -400, categoryId: food, notes: 'a' },
      { amount: -300, categoryId: food, notes: 'b' },
      { amount: -200, categoryId: home, notes: 'c' },
    ],
    ...values,
  });
  return id;
}

describe('rows picked by hand', () => {
  it('get every change that is sent, marked as made by hand, and are announced once', async () => {
    const events = announcements();
    const [one, two, other] = [add({ tagIds: [work] }), add(), add()];
    const changes: BulkChanges = {
      categoryId: food,
      payeeName: 'Tern Cafe',
      notes: 'Ferry trip',
      flag: 'blue',
      reviewed: true,
      addTagIds: [trip],
      removeTagIds: [work],
      excludeFromPlan: true,
    };
    expect(await change(rows(one, two), changes)).toEqual(result(2));
    for (const id of [one, two]) {
      expect(await read(id)).toMatchObject({
        categoryId: food,
        payeeName: 'Tern Cafe',
        notes: 'Ferry trip',
        flag: 'blue',
        reviewed: true,
        tagIds: [trip],
        excludeFromPlan: true,
        excludeFromReports: false,
      });
      expect(stored(id)?.manualFields).toEqual([
        'payee',
        'category',
        'tags',
        'notes',
        'excludeFromPlan',
        'reviewed',
      ]);
    }
    expect(await read(other)).toMatchObject({ categoryId: null, payeeName: null, tagIds: [] });
    expect(events).toEqual([{ transactionIds: [one, two], source: 'manual' }]);
  });

  it('change what the owner had set by hand before', async () => {
    const id = add();
    updateTransactions(db, [id], { categoryId: food, notes: 'Mine' }, 'manual');
    expect(await change(rows(id), { categoryId: home, notes: 'New' })).toEqual(result(1));
    expect(await read(id)).toMatchObject({ categoryId: home, notes: 'New' });
  });

  it('are counted when nothing changes, and when they are gone', async () => {
    const [same, changed, gone] = [add({ categoryId: food }), add(), add()];
    updateTransactions(db, [gone], { deletedAt: new Date().toISOString() }, 'manual');
    const target = rows(same, changed, gone, newId());
    expect(await change(target, { categoryId: food })).toEqual(
      result(1, { unchanged: 1, missing: 2 }),
    );
    expect(stored(gone)?.categoryId).toBeNull();
  });

  it('keep the categories of a split, and say so', async () => {
    const [split, plain] = [addSplit(), add()];
    expect(await change(rows(split, plain), { categoryId: home })).toEqual(result(1, { split: 1 }));
    expect((await read(split)).parts.map((part) => part.categoryId)).toEqual([food, food, home]);
    // The rest of the same change still reaches it.
    expect(await change(rows(split), { categoryId: home, reviewed: true })).toEqual(
      result(1, { split: 1 }),
    );
  });

  it('keep a transfer in the plan and reports when that is asked for along with it', async () => {
    const transfer = addCategory(db, 'Between accounts', { kind: 'transfer' }).id;
    const [one, two] = [add(), add()];
    await change(rows(one), { categoryId: transfer });
    await change(rows(two), { categoryId: transfer, excludeFromReports: false });
    expect(await read(one)).toMatchObject({ excludeFromPlan: true, excludeFromReports: true });
    expect(await read(two)).toMatchObject({ excludeFromPlan: true, excludeFromReports: false });
  });

  it('can be thousands of ids', async () => {
    const id = add();
    const others = Array.from({ length: 5000 }, () => newId());
    expect(await change(rows(id, ...others), { flag: 'red' })).toEqual(
      result(1, { missing: 5000 }),
    );
  });
});

describe('parts of a split picked by hand', () => {
  /** The ids of the split and of its parts a, b and c. */
  async function addNamedSplit(values: Parameters<typeof addSplit>[0] = {}) {
    const split = addSplit(values);
    const [a, b, c] = (await read(split)).parts.map((part) => part.id) as [string, string, string];
    return { split, a, b, c };
  }

  it('change alone, their categories too', async () => {
    const { split, c } = await addNamedSplit();
    const changes = {
      categoryId: food,
      addTagIds: [trip],
      notes: 'c, changed',
      excludeFromReports: true,
    };
    expect(await change(rows(c), changes)).toEqual(result(1, { partly: 1 }));
    const { a, b, 'c, changed': changed } = lines();
    expect(changed).toMatchObject({ categoryId: food, tagIds: [trip], inReports: false });
    for (const line of [a, b]) expect(line).toMatchObject({ tagIds: [], inReports: true });
    expect(await read(split)).toMatchObject({ tagIds: [], notes: null, excludeFromReports: false });
  });

  it('are the whole split when all are given, or the split is as well', async () => {
    const [one, two] = [await addNamedSplit(), await addNamedSplit()];
    const target = rows(one.a, one.b, one.c, two.split, two.a);
    expect(await change(target, { addTagIds: [trip] })).toEqual(result(2));
    for (const { split } of [one, two]) {
      const row = await read(split);
      expect([row, ...row.parts].map((own) => own.tagIds)).toEqual([[trip], [], [], []]);
    }
    // Only a split that is named itself keeps its categories.
    expect(await change(target, { categoryId: home })).toEqual(result(1, { split: 1 }));
  });

  it('change what they share, and are deleted, as a whole', async () => {
    const { split, a } = await addNamedSplit();
    expect(await change(rows(a), { reviewed: true, payeeName: 'Tern Cafe' })).toEqual(result(1));
    expect(await read(split)).toMatchObject({ reviewed: true, payeeName: 'Tern Cafe' });
    const deletion = await call<BulkDeletion>('POST', '/bulk/delete', { target: rows(a) });
    expect(deletion).toEqual({ ids: [split], missing: 0, transferSides: 0 });
  });

  it('are gone with their split', async () => {
    const { split, a } = await addNamedSplit();
    updateTransactions(db, [split], { deletedAt: new Date().toISOString() }, 'manual');
    expect(await change(rows(a), { categoryId: home })).toEqual(result(0, { missing: 1 }));
    expect(stored(a)?.categoryId).toBe(food);
  });
});

describe('everything that matches', () => {
  it('leaves out the exceptions and what does not match', async () => {
    const [one, except, other] = [
      add({ categoryId: food }),
      add({ categoryId: food }),
      add({ categoryId: home }),
    ];
    const target = matching({ categoryIds: [food] }, { except: [except] });
    expect(await change(target, { addTagIds: [trip] })).toEqual(result(1));
    expect((await read(one)).tagIds).toEqual([trip]);
    for (const id of [except, other]) expect((await read(id)).tagIds).toEqual([]);
  });

  it('changes only the parts of a split that match', async () => {
    const split = addSplit();
    const target = matching({ categoryIds: [food] });
    const changes = { categoryId: null, addTagIds: [trip], excludeFromReports: true };
    expect(await change(target, changes)).toEqual(result(1, { partly: 1 }));
    const { a, b, c } = lines();
    for (const line of [a, b]) {
      expect(line).toMatchObject({ categoryId: null, tagIds: [trip], inReports: false });
    }
    expect(c).toMatchObject({ categoryId: home, tagIds: [], inReports: true });
    expect(await read(split)).toMatchObject({ tagIds: [], excludeFromReports: false });
  });

  it('leaves out every part of a split that is an exception', async () => {
    const split = addSplit();
    const target = matching({ categoryIds: [food] }, { except: [split] });
    expect(await change(target, { categoryId: home })).toEqual(result(0));
    expect((await read(split)).parts.map((part) => part.categoryId)).toEqual([food, food, home]);
  });

  it('changes what the parts share on the whole split', async () => {
    const split = addSplit();
    await change(matching({ categoryIds: [home] }), { payeeName: 'Tern Cafe', reviewed: true });
    expect(await read(split)).toMatchObject({ payeeName: 'Tern Cafe', reviewed: true });
  });

  it('can be what is left to review, line by line', async () => {
    const split = addSplit({ reviewed: true });
    const part = (await read(split)).parts[0]?.id as string;
    updateTransactions(db, [part], { categoryId: null }, 'manual');
    const [done, open] = [
      add({ reviewed: true, categoryId: food, notes: 'done' }),
      add({ categoryId: food, notes: 'open' }),
    ];
    const target = matching({}, { view: 'review' });
    expect(await change(target, { addTagIds: [trip] })).toEqual(result(2, { partly: 1 }));
    expect((await read(done)).tagIds).toEqual([]);
    expect((await read(open)).tagIds).toEqual([trip]);
    const { a, b, c } = lines();
    expect([a, b, c].map((line) => line?.tagIds)).toEqual([[trip], [], []]);
  });

  it('refuses a target or change it cannot read, and records that do not exist', async () => {
    const id = add();
    const refuse = (body: object, status: number) => call('POST', '/bulk', body, status);
    const changes = { reviewed: true };
    await refuse({ target: matching({ categories: [food] }), changes }, 400);
    await refuse({ target: { kind: 'matching' }, changes }, 400);
    await refuse({ target: rows(), changes }, 400);
    await refuse({ target: rows(id), changes: {} }, 400);
    await refuse({ target: rows(id), changes: { amount: 5 } }, 400);
    const lost = { payeeName: 'Tern Cafe', categoryId: newId() };
    await refuse({ target: rows(id), changes: lost }, 422);
    await refuse({ target: rows(id), changes: { addTagIds: [newId()] } }, 422);
    expect(await read(id)).toMatchObject({ reviewed: false, payeeName: null });
  });
});

describe('what a split holds for its parts', () => {
  it('goes to the split itself when all of its parts are meant', async () => {
    const split = addSplit();
    const changes = { addTagIds: [trip], excludeFromPlan: true, notes: 'Whole' };
    expect(await change(rows(split), changes)).toEqual(result(1));
    const row = await read(split);
    expect(row).toMatchObject({ tagIds: [trip], excludeFromPlan: true, notes: 'Whole' });
    expect(row.parts.map((part) => [part.tagIds, part.excludeFromPlan, part.notes])).toEqual([
      [[], false, 'a'],
      [[], false, 'b'],
      [[], false, 'c'],
    ]);
  });

  it('is taken from the split and all of its parts', async () => {
    const split = addSplit({ tagIds: [trip, work], excludeFromPlan: true, notes: 'Whole' });
    const part = (await read(split)).parts[1]?.id as string;
    updateTransactions(db, [part], { tagIds: [trip], excludeFromPlan: true }, 'manual');
    const changes = { removeTagIds: [trip], excludeFromPlan: false, notes: null };
    expect(await change(rows(split), changes)).toEqual(result(1));
    const row = await read(split);
    for (const own of [row, ...row.parts]) {
      expect(own).toMatchObject({ excludeFromPlan: false, notes: null });
      expect(own.tagIds).not.toContain(trip);
    }
    expect(row.tagIds).toEqual([work]);
  });

  it('stays with the parts that were not meant, when it is taken from others', async () => {
    const split = addSplit({ tagIds: [trip, work], excludeFromPlan: true });
    const target = matching({ categoryIds: [food], tagIds: [trip] });
    const changes = { removeTagIds: [trip], excludeFromPlan: false };
    expect(await change(target, changes)).toEqual(result(1, { partly: 1 }));
    const { a, b, c } = lines();
    for (const line of [a, b]) expect(line).toMatchObject({ tagIds: [work], inPlan: true });
    expect(c?.tagIds.toSorted()).toEqual([trip, work].toSorted());
    expect(c?.inPlan).toBe(false);
    // The other tag is still that of the split.
    expect((await read(split)).tagIds).toEqual([work]);
  });

  it('is not given to a part again', async () => {
    const split = addSplit({ tagIds: [trip], excludeFromPlan: true });
    const target = matching({ categoryIds: [food] });
    expect(await change(target, { addTagIds: [trip], excludeFromPlan: true })).toEqual(
      result(0, { unchanged: 1 }),
    );
    await change(target, { addTagIds: [trip, work], excludeFromReports: true });
    expect((await read(split)).parts).toMatchObject([
      { tagIds: [work], excludeFromPlan: false, excludeFromReports: true },
      { tagIds: [work], excludeFromPlan: false, excludeFromReports: true },
      { tagIds: [], excludeFromPlan: false, excludeFromReports: false },
    ]);
  });

  it('is not given to a split when each of its parts has it, which would change nothing', async () => {
    const [all, some] = [addSplit(), addSplit()];
    const partsOf = async (id: string) => (await read(id)).parts.map((part) => part.id);
    const [parts, [first]] = [await partsOf(all), await partsOf(some)];
    const having = [...parts, first as string];
    updateTransactions(db, having, { excludeFromPlan: true, addTagIds: [trip] }, 'manual');
    for (const changes of [{ excludeFromPlan: true }, { addTagIds: [trip] }]) {
      expect(await change(rows(...parts), changes)).toEqual(result(0, { unchanged: 1 }));
      expect(await change(rows(all, some), changes)).toEqual(result(1, { unchanged: 1 }));
    }
    expect(await read(all)).toMatchObject({ excludeFromPlan: false, tagIds: [] });
    expect(await read(some)).toMatchObject({ excludeFromPlan: true, tagIds: [trip] });
  });

  it('is left alone when it is not what is taken away', async () => {
    const split = addSplit({ tagIds: [work], excludeFromReports: true });
    const changes = { removeTagIds: [trip], excludeFromPlan: false };
    expect(await change(matching({ categoryIds: [food] }), changes)).toEqual(
      result(0, { unchanged: 1 }),
    );
    expect(await read(split)).toMatchObject({ tagIds: [work], excludeFromReports: true });
  });
});

describe('tags that some splits have on every part', () => {
  /** Runs it, and counts the statements that were given more than half of the rows. */
  async function countPasses(rowCount: number, run: () => Promise<unknown>) {
    const client = (db as ReturnType<typeof createTestDb>).$client;
    let passes = 0;
    const watch = <T extends object>(statement: T): T =>
      new Proxy(statement, {
        get(target, key) {
          const value = Reflect.get(target, key);
          if (typeof value !== 'function') return value;
          return (...given: unknown[]) => {
            const isLong = (text: unknown) =>
              typeof text === 'string' && text.length > (rowCount / 2) * newId().length;
            if (['all', 'get', 'run'].includes(String(key)) && given.some(isLong)) passes += 1;
            const answer = value.apply(target, given);
            return answer === target ? watch(target) : answer;
          };
        },
      });
    const prepare = client.prepare.bind(client);
    const spy = vi
      .spyOn(client, 'prepare')
      .mockImplementation(((source: string) => watch(prepare(source))) as typeof client.prepare);
    await run();
    spy.mockRestore();
    return passes;
  }

  it('do not make a change of all rows go over them once more for each tag', async () => {
    const [old, older] = [addTag(db, 'Old').id, addTag(db, 'Older').id];
    const plain = Array.from({ length: 300 }, () => add({ tagIds: [old, older] }));
    const changes = { addTagIds: [trip, work], removeTagIds: [old, older] };
    const without = await countPasses(plain.length, async () => {
      expect(await change(matching(), changes)).toEqual(result(plain.length));
    });
    expect(without).toBeGreaterThan(0);

    await change(matching(), { addTagIds: [old, older], removeTagIds: [trip, work] });
    const splits = [addSplit(), addSplit(), addSplit()];
    const parts = await Promise.all(splits.map(async (id) => (await read(id)).parts));
    const idsOf = (index: number) => parts[index]?.map((part) => part.id) ?? [];
    // One has the first new tag on every part, one the second and an old one, and one has both.
    updateTransactions(db, idsOf(0), { addTagIds: [trip] }, 'manual');
    updateTransactions(db, idsOf(1), { addTagIds: [work, old] }, 'manual');
    updateTransactions(db, idsOf(2), { addTagIds: [trip, work] }, 'manual');
    const withSplits = await countPasses(plain.length, async () => {
      expect(await change(matching(), changes)).toEqual(result(plain.length + 2, { unchanged: 1 }));
    });
    expect(withSplits).toBe(without);

    const tagsOf = async (id: string) => {
      const row = await read(id);
      return [row, ...row.parts].map(({ tagIds }) =>
        tagIds.map((tag) => (tag === trip ? 'trip' : tag === work ? 'work' : 'old')).toSorted(),
      );
    };
    expect(await tagsOf(splits[0] as string)).toEqual([['work'], ['trip'], ['trip'], ['trip']]);
    expect(await tagsOf(splits[1] as string)).toEqual([['trip'], ['work'], ['work'], ['work']]);
    const both = ['trip', 'work'];
    expect(await tagsOf(splits[2] as string)).toEqual([[], both, both, both]);
    expect(await tagsOf(plain[7] as string)).toEqual([both]);
  });
});

describe('a change by a rule', () => {
  const byRule = (target: BulkTarget, changes: BulkChanges) =>
    changeInBulk(db, target, changes, 'rule').changedIds;

  it('leaves alone what the owner set by hand', async () => {
    const [mine, free] = [add(), add()];
    updateTransactions(db, [mine], { categoryId: home }, 'manual');
    const target = { kind: 'rows' as const, ids: [mine, free] };
    expect(byRule(target, { categoryId: food })).toEqual([free]);
    expect([stored(mine), stored(free)]).toMatchObject([
      { categoryId: home, categorySource: 'manual' },
      { categoryId: food, categorySource: 'rule', manualFields: [] },
    ]);
  });

  it('takes nothing from a split that the owner gave it, and gives its parts nothing', async () => {
    const split = addSplit();
    updateTransactions(db, [split], { tagIds: [trip], excludeFromPlan: true }, 'manual');
    const before = await read(split);
    const target = { kind: 'matching' as const, filter: { categoryIds: [food] }, except: [] };
    expect(byRule(target, { removeTagIds: [trip], excludeFromPlan: false })).toEqual([]);
    expect(await read(split)).toEqual(before);
  });

  it('leaves the parts it is not for as they were, also those the owner decided on', async () => {
    const split = addSplit({ excludeFromPlan: true });
    const other = (await read(split)).parts[2]?.id as string;
    updateTransactions(db, [other], { excludeFromPlan: true }, 'manual');
    updateTransactions(db, [other], { excludeFromPlan: false }, 'manual');
    const target = { kind: 'matching' as const, filter: { categoryIds: [food] }, except: [] };
    expect(byRule(target, { excludeFromPlan: false })).toEqual([split]);
    const { a, b, c } = lines();
    expect([a, b, c].map((line) => line?.inPlan)).toEqual([true, true, false]);
  });
});

it('changes nothing at all when it fails on the way', async () => {
  const ids = [add({ categoryId: food }), add({ categoryId: food })];
  const events = announcements();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  db.run(sql`create trigger refuse_tags before insert on transaction_tags
    begin select raise(abort, 'no more tags'); end`);
  const changes = { categoryId: home, payeeName: 'Tern Cafe', reviewed: true, addTagIds: [trip] };
  await call('POST', '/bulk', { target: rows(...ids), changes }, 500);
  expect(log).toHaveBeenCalledOnce();
  for (const id of ids) {
    expect(await read(id)).toMatchObject({ categoryId: food, reviewed: false, payeeId: null });
  }
  expect(db.select().from(payees).all()).toEqual([]);
  expect(events).toEqual([]);
});

it('adds no payee when there is nothing to give it to', async () => {
  const changes = { payeeName: 'Tern Cafe' };
  await change(matching({ categoryIds: [food] }), changes);
  expect(await change(rows(newId()), changes)).toEqual(result(0, { missing: 1 }));
  expect(db.select().from(payees).all()).toEqual([]);
});

describe('undoing a change', () => {
  const undo = (undo: BulkResult['undo'], status?: number) =>
    call<BulkUndone>('POST', '/bulk/undo', undo, status);
  /** Everything stored of these rows and their parts that a change can reach. */
  const state = async (...ids: string[]) =>
    Promise.all(
      ids.map(async (id) => {
        const { updatedAt: _, ...row } = stored(id) as typeof table.$inferSelect;
        const { tagIds, parts } = await read(id);
        const marks = parts.map((part) => stored(part.id)?.manualFields);
        return { row, tagIds: tagIds.toSorted(), parts, marks };
      }),
    );

  it('puts back what each row had, with who had set it, and is announced', async () => {
    const shop = addPayee(db, 'Corner Shop').id;
    const [one, two, other] = [
      add({ payeeId: shop, notes: 'Milk', tagIds: [work], flag: 'red', categoryId: food }),
      add({ notes: 'n'.repeat(2500), reviewed: true }),
      add(),
    ];
    updateTransactions(db, [two], { categoryId: home }, 'rule');
    const before = await state(one, two, other);
    const { undo: lines } = await changeForUndo(rows(one, two), {
      categoryId: addCategory(db, 'Between accounts', { kind: 'transfer' }).id,
      payeeName: 'Tern Cafe',
      notes: 'Ferry trip',
      flag: 'blue',
      reviewed: true,
      addTagIds: [trip],
      removeTagIds: [work],
    });
    expect(await read(two)).toMatchObject({ payeeName: 'Tern Cafe', excludeFromPlan: true });
    const events = announcements();
    expect(await undo(lines)).toEqual({ changed: 2, stayed: 0 });
    expect(await state(one, two, other)).toEqual(before);
    expect(events).toEqual([{ transactionIds: [one, two], source: 'manual' }]);
  });

  it('has nothing for rows that were like that already', async () => {
    const [same, other] = [add({ flag: 'red' }), add()];
    const { undo } = await changeForUndo(rows(same, other), { flag: 'red' });
    expect(undo.lines.flatMap(({ ids }) => ids)).toEqual([other]);
  });

  it('puts back the parts of a split, and what was taken from the split for some of them', async () => {
    const split = addSplit({ tagIds: [trip], excludeFromPlan: true });
    const before = await state(split);
    const { undo: lines } = await changeForUndo(matching({ categoryIds: [food] }), {
      categoryId: home,
      removeTagIds: [trip],
      excludeFromPlan: false,
    });
    expect(await state(split)).not.toEqual(before);
    expect(await undo(lines)).toEqual({ changed: 1, stayed: 0 });
    expect(await state(split)).toEqual(before);
  });

  it('leaves alone what has changed again since, and other changes to the same row', async () => {
    const [again, noted, gone] = [add(), add({ categoryId: food }), add()];
    const { undo: lines } = await changeForUndo(rows(again, noted, gone), {
      categoryId: home,
      addTagIds: [trip],
    });
    await call('PATCH', `/${again}`, { categoryId: food });
    await call('PATCH', `/${noted}`, { notes: 'Later', addTagIds: [work] });
    updateTransactions(db, [gone], { deletedAt: new Date().toISOString() }, 'manual');
    expect(await undo(lines)).toEqual({ changed: 1, stayed: 2 });
    expect(await read(again)).toMatchObject({ categoryId: food, tagIds: [trip] });
    expect(await read(noted)).toMatchObject({ categoryId: food, notes: 'Later', tagIds: [work] });
    expect(stored(gone)?.categoryId).toBe(home);
  });

  it('takes a second change back before the first', async () => {
    const id = add({ flag: 'red' });
    const first = await changeForUndo(rows(id), { flag: 'blue' });
    const second = await changeForUndo(rows(id), { flag: 'green' });
    expect(await undo(first.undo)).toEqual({ changed: 0, stayed: 1 });
    expect(await undo(second.undo)).toEqual({ changed: 1, stayed: 0 });
    expect(await undo(first.undo)).toEqual({ changed: 1, stayed: 0 });
    expect((await read(id)).flag).toBe('red');
  });

  it('gives a transaction that was split since no category, and none one that is gone', async () => {
    const lost = addCategory(db, 'Lost').id;
    const [split, plain] = [add({ categoryId: food }), add({ categoryId: lost })];
    const { undo: lines } = await changeForUndo(rows(split, plain), { categoryId: null });
    const parts = [{ amount: -400, categoryId: home }, { amount: -600 }];
    await call('PATCH', `/${split}`, { parts, amountBefore: -1000, partsBefore: [] });
    db.delete(categories).where(eq(categories.id, lost)).run();
    expect(await undo(lines)).toEqual({ changed: 0, stayed: 2 });
    expect([stored(split)?.categoryId, stored(plain)?.categoryId]).toEqual([null, null]);
  });

  it('leaves a row alone that became a transfer after it was left out of the plan', async () => {
    const id = add({ categoryId: food });
    const { undo: lines } = await changeForUndo(rows(id), { excludeFromPlan: true });
    const between = addCategory(db, 'Between accounts', { kind: 'transfer' }).id;
    await call('PATCH', `/${id}`, { categoryId: between });
    expect(await undo(lines)).toEqual({ changed: 0, stayed: 1 });
    expect(await read(id)).toMatchObject({ categoryId: between, excludeFromPlan: true });
  });

  it('leaves the whole split alone when a part that changed is gone', async () => {
    const split = addSplit();
    const { undo: lines } = await changeForUndo(matching({ categoryIds: [food] }), {
      categoryId: home,
    });
    const [a, b, c] = (await read(split)).parts;
    const parts = [
      { id: a?.id, amount: -700 },
      { id: c?.id, amount: -200 },
    ];
    const partsBefore = [a, b, c].map((part) => ({ id: part?.id, amount: part?.amount }));
    await call('PATCH', `/${split}`, { parts, amountBefore: -900, partsBefore });
    expect(await undo(lines)).toEqual({ changed: 0, stayed: 1 });
    expect((await read(split)).parts.map(({ categoryId }) => categoryId)).toEqual([home, home]);
  });

  it('does nothing the second time, and does not say that anything has changed since', async () => {
    const [plain, split] = [add({ tagIds: [work] }), addSplit()];
    const { undo: lines } = await changeForUndo(rows(plain, split), {
      flag: 'red',
      addTagIds: [trip],
      removeTagIds: [work],
    });
    expect(await undo(lines)).toEqual({ changed: 2, stayed: 0 });
    const before = await state(plain, split);
    const events = announcements();
    expect(await undo(lines)).toEqual({ changed: 0, stayed: 0 });
    expect(await state(plain, split)).toEqual(before);
    expect(events).toEqual([]);
  });

  it('keeps the tags set by hand when the owner has changed them again since', async () => {
    const [same, tagged] = [add(), add()];
    const { undo: lines } = await changeForUndo(rows(same, tagged), { addTagIds: [trip] });
    await call('PATCH', `/${tagged}`, { addTagIds: [work] });
    expect(await undo(lines)).toEqual({ changed: 2, stayed: 0 });
    expect((await read(tagged)).tagIds).toEqual([work]);
    expect([same, tagged].map((id) => stored(id)?.manualFields)).toEqual([[], ['tags']]);
  });

  it('leaves rows alone that were linked as a transfer since, and not those linked before', async () => {
    const savings = addAccount(db, { name: 'Savings' }).id;
    addCategory(db, 'Transfers', { kind: 'transfer', systemKey: 'transfer' });
    const pair = () => [add(), add({ accountId: savings, amount: 1000 })] as const;
    const [before, since] = [pair(), pair()];
    linkLines(db, [...before], 'manual');
    const between = addCategory(db, 'Between accounts', { kind: 'transfer' }).id;
    const former = stored(before[0])?.categoryId;
    const { undo: lines } = await changeForUndo(rows(...before, ...since), { categoryId: between });
    linkLines(db, [...since], 'manual');
    expect(await undo(lines)).toEqual({ changed: 2, stayed: 2 });
    const categoryOf = (id: string) => stored(id)?.categoryId;
    expect(before.map(categoryOf)).toEqual([former, former]);
    expect(since.map(categoryOf)).toEqual([between, between]);
    expect(await read(since[0])).toMatchObject({ excludeFromPlan: true, excludeFromReports: true });
  });

  it('refuses what is not the answer to a change', async () => {
    const [id, split] = [add(), addSplit()];
    const { undo: ofRow } = await changeForUndo(rows(id), { flag: 'red' });
    const [line] = ofRow.lines as [ChangedLines];
    const refused = async (values: object) =>
      call('POST', '/bulk/undo', { lines: [{ ...line, ...values }] }, 400);
    await refused({ before: { ...line.before, amount: 1 }, after: { ...line.after, amount: 1 } });
    // Without what the change left, nobody could tell whether it is still like that.
    await refused({ after: {} });
    await refused({ before: { ...line.before, notes: 'Milk' } });

    // The parts take these from the split.
    const part = (await read(split)).parts[0]?.id as string;
    for (const [field, before, after] of [
      ['payeeId', addPayee(db, 'Corner Shop').id, null],
      ['flag', 'blue', null],
      ['reviewed', true, false],
    ] as const) {
      const values = { ids: [part], before: { [field]: before }, after: { [field]: after } };
      await refused({ ...values, parentId: split });
      const asWhole = { lines: [{ ...line, ...values, parentId: null }] };
      expect(await undo(asWhole)).toEqual({ changed: 0, stayed: 1 });
      expect(stored(part)?.[field]).toBe(after);
    }
    expect(await undo(ofRow)).toEqual({ changed: 1, stayed: 0 });
  });
});

describe('deleting', () => {
  it('and restoring are announced, each once', async () => {
    const [one, two] = [add(), add()];
    const events = announcements();
    await call('POST', '/bulk/delete', { target: rows(one, two) });
    await call('POST', '/bulk/restore', { ids: [one, two] });
    const event = { transactionIds: [one, two], source: 'manual' };
    expect(events).toEqual([event, event]);
    // Nothing is left to bring back.
    await call('POST', '/bulk/restore', { ids: [one, two] });
    expect(events).toHaveLength(2);
  });

  it('takes all that matches out of the list, and brings back exactly that', async () => {
    const shop = addPayee(db, 'Corner Shop').id;
    const split = addSplit({ payeeId: shop });
    const [one, except] = [add({ payeeId: shop }), add({ payeeId: shop })];
    const before = add();
    updateTransactions(db, [before], { deletedAt: new Date().toISOString() }, 'manual');
    const listed = async () =>
      (await call<TransactionPage>('GET', '')).items.map(({ id }) => id).toSorted();
    const all = await listed();

    const target = matching({ payeeIds: [shop] }, { except: [except] });
    const deletion = await call<BulkDeletion>('POST', '/bulk/delete', { target });
    expect(deletion.ids.toSorted()).toEqual([split, one].toSorted());
    expect(deletion.missing).toBe(0);
    expect(await listed()).toEqual([except]);

    const restored = await call('POST', '/bulk/restore', { ids: deletion.ids });
    expect(restored).toEqual({ changed: 2, unlinked: 0 });
    expect(await listed()).toEqual(all);
    expect((await read(split)).parts).toHaveLength(3);
  });

  it('of one side of a transfer frees the other, which decides whether they are linked again', async () => {
    const savings = addAccount(db, { name: 'Savings' }).id;
    const move = (amount: number) => {
      const [out, into] = [add({ amount: -amount }), add({ amount, accountId: savings })] as const;
      db.insert(transfers).values({ outTransactionId: out, inTransactionId: into }).run();
      return [out, into] as const;
    };
    const [kept, changed] = [move(700), move(900)];
    const { ids } = await call<BulkDeletion>('POST', '/bulk/delete', {
      target: rows(kept[0], changed[0]),
    });
    expect((await read(kept[1])).transfer).toBeNull();
    await call('PATCH', `/${changed[1]}`, { amount: 950 });

    expect(await call('POST', '/bulk/restore', { ids })).toEqual({ changed: 2, unlinked: 1 });
    expect((await read(kept[1])).transfer).toMatchObject({ transactionId: kept[0] });
    expect((await read(changed[1])).transfer).toBeNull();
  });

  it('of both sides of a transfer between currencies, one by one, keeps them linked', async () => {
    const abroad = addAccount(db, { name: 'Abroad', currency: 'USD' }).id;
    const [out, into] = [add({ amount: -1370 }), add({ amount: 1000, accountId: abroad })];
    db.insert(transfers).values({ outTransactionId: out, inTransactionId: into }).run();
    for (const id of [out, into]) await call('POST', '/bulk/delete', { target: rows(id) });
    for (const id of [out, into]) {
      const restored = await call('POST', '/bulk/restore', { ids: [id] });
      expect(restored).toEqual({ changed: 1, unlinked: 0 });
    }
    expect((await read(out)).transfer).toMatchObject({ transactionId: into });
  });

  it('counts what is linked to something that stays, before and after', async () => {
    const savings = addAccount(db, { name: 'Savings' }).id;
    const move = (out: string, amount: number) => {
      const into = add({ amount, accountId: savings });
      db.insert(transfers).values({ outTransactionId: out, inTransactionId: into }).run();
      return into;
    };
    const parts = [{ amount: -100 }, { amount: -200 }];
    const split = add({ amount: -300, parts });
    // Two of its parts are, which is one transaction all the same.
    for (const part of (await read(split)).parts) move(part.id, -part.amount);
    const [one, both, gone] = [add({ amount: -5 }), add({ amount: -6 }), add({ amount: -7 })];
    move(one, 5);
    const also = move(both, 6);
    await call('POST', '/bulk/delete', { target: rows(move(gone, 7)) });

    const target = rows(split, one, both, also, gone, add());
    expect(await call('POST', '/bulk/delete/check', { target })).toEqual({ transferSides: 2 });
    const all = matching({ accountIds: [everyday] }, { except: [one] });
    expect(await call('POST', '/bulk/delete/check', { target: all })).toEqual({ transferSides: 2 });
    const deletion = await call<BulkDeletion>('POST', '/bulk/delete', { target });
    expect(deletion).toMatchObject({ transferSides: 2 });
    expect(await call('POST', '/bulk/delete/check', { target })).toEqual({ transferSides: 0 });
  });

  it('counts the rows that were gone already', async () => {
    const target = rows(add(), newId());
    const deletion = await call<BulkDeletion>('POST', '/bulk/delete', { target });
    expect(deletion).toMatchObject({ ids: [target.ids[0]], missing: 1 });
  });
});

const bulkCount = quick ? 1100 : 40_000;
it(`changes ${bulkCount.toLocaleString('en-US')} rows at once, and only those`, {
  timeout: 180_000,
}, async () => {
  const count = bulkCount;
  // Keep the same rows and tags, but read the category tree only once per batch.
  const batch = 1000;
  db.transaction((tx) => {
    for (let start = 0; start < count; start += batch) {
      const rows = Array.from({ length: Math.min(batch, count - start) }, (_, offset) => {
        const index = start + offset;
        const values = {
          accountId: everyday,
          date: '2026-03-10',
          amount: -index - 1,
          categoryId: food,
        };
        return index % 100 === 0 ? { ...values, tagIds: [work] } : values;
      });
      createTransactions(tx, rows, 'import');
    }
  });
  const others = [add({ categoryId: home }), add({ categoryId: food })];
  const target = matching({ categoryIds: [food] }, { except: [others[1]] });
  const isRight = (row: typeof table.$inferSelect) => row.categoryId === home && row.reviewed;

  const changes = { categoryId: home, addTagIds: [trip], reviewed: true };
  const start = performance.now();
  const { undo, ...counts } = await changeForUndo(target, changes);
  expect(counts).toEqual(result(count));
  const took = performance.now() - start;
  const all = db.select().from(table).where(isNull(table.deletedAt)).all();
  expect(all.filter(isRight)).toHaveLength(count);
  expect(ledgerLines(db, { scope: 'all', tagIds: [trip] })).toHaveLength(count);
  expect((await read(others[1] as string)).categoryId).toBe(food);

  expect(await call('POST', '/bulk/undo', undo)).toEqual({ changed: count, stayed: 0 });
  expect(ledgerLines(db, { scope: 'all', tagIds: [trip] })).toHaveLength(0);
  await change(target, changes);

  const { ids } = await call<BulkDeletion>('POST', '/bulk/delete', {
    target: matching({ tagIds: [trip] }),
  });
  expect(ids).toHaveLength(count);
  expect(await call('POST', '/bulk/restore', { ids })).toEqual({ changed: count, unlinked: 0 });
  // It blocks the server, so it has to stay a matter of seconds. The limit allows for slow machines.
  expect(took).toBeLessThan(20_000);
});
