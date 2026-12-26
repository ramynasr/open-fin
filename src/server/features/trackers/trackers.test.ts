import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { categories, payees, tags, trackers } from '../../../db/schema/index.ts';
import { seedBase } from '../../../db/seed/base.ts';
import { randomFor } from '../../../db/seed/index.ts';
import { addDays, daysInRange, periodRange, today } from '../../../shared/dates.ts';
import { newId } from '../../../shared/ids.ts';
import type { Spending } from '../../../shared/spending.ts';
import type { Tracker, TrackerDetail, TrackerList } from '../../../shared/trackers.ts';
import { ledgerLines } from '../../lib/ledger.ts';
import { reassignCategory, reassignPayee, reassignTag } from '../../lib/reassign.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
  createTestDb,
  queryCounted,
  requester,
  testApp,
} from '../../lib/testing.ts';
import { listSpent } from './service.ts';

vi.mock('../../lib/ledger.ts', async (original) => {
  const actual = await original<typeof import('../../lib/ledger.ts')>();
  return { ...actual, ledgerLines: vi.fn(actual.ledgerLines) };
});

afterEach(() => vi.useRealTimers());
const setToday = (date: string) =>
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${date}T12:00:00`) });

function open() {
  const db = createTestDb();
  const { app } = testApp({ db });
  const call = requester(app, '/api/trackers');
  const list = async () => ((await call('GET', '')).body as TrackerList).trackers;
  const read = async (id: string) => (await call('GET', `/${id}`)).body as TrackerDetail;
  const add = async (json: object): Promise<string> => {
    const { status, body } = await call('POST', '', { name: 'T', kind: 'category', ...json });
    expect(status, JSON.stringify(body)).toBe(201);
    return body.id;
  };
  return { app, db, call, list, read, add };
}

/** What separate SQL says was spent, one row for each line, whatever it matches twice. */
function spentIn(db: ReturnType<typeof open>['db'], where: string, from: string, to: string) {
  const [row] = queryCounted(
    db,
    `select sum(size) as total, count(*) as count from line where side = 'expense'
      and currency = 'CAD' and date between '${from}' and '${to}' and ${where}`,
  );
  return { spent: Number(row?.total ?? 0), count: Number(row?.count ?? 0) };
}
const quoted = (ids: string[]) => ids.map((id) => `'${id}'`).join();
const conditions = {
  category: (ids: string[]) => `category_id in (
    with recursive under(id) as (
      select id from categories where id in (${quoted(ids)})
      union select c.id from categories c join under on c.parent_id = under.id
    ) select id from under)`,
  payee: (ids: string[]) => `payee_id in (${quoted(ids)})`,
  tag: (ids: string[]) =>
    `exists (select 1 from transaction_tags where transaction_id in (line.id, line.parent_id) and tag_id in (${quoted(ids)}))`,
};

describe.each([today(), '2026-06-01', '2026-06-17', '2026-05-31', '2028-02-29'])(
  'on %s, the figures',
  (on) => {
    it('are those of the spending page and of separate SQL', async () => {
      setToday(on);
      const { app, db, add, list, read } = open();
      seedBase({ db, today: on, random: randomFor('base') });
      const month = on.slice(0, 7);
      const idOf = (name: string) =>
        db.select().from(categories).where(eq(categories.name, name)).get()?.id ?? '';
      // The most used ones, so that there is something to compare.
      const top = (column: string, from: string) =>
        db
          .all<{ id: string }>(
            sql.raw(`select ${column} as id from (select * from ${from}) where ${column} is not null
              group by 1 order by count(*) desc limit 3`),
          )
          .map(({ id }) => id);
      const dining = idOf('Dining');
      const accountIds = top('account_id', `transactions where category_id = '${dining}'`);
      const chosen = [
        { kind: 'category', itemIds: [idOf('Food and drink'), idOf('Groceries'), idOf('Transit')] },
        { kind: 'payee', itemIds: top('payee_id', 'transactions'), averageMonths: 12 },
        { kind: 'tag', itemIds: top('tag_id', 'transaction_tags'), averageMonths: 3 },
        { kind: 'category', itemIds: [dining], accountIds },
      ] as const;
      for (const [index, tracker] of chosen.entries()) {
        await add({ name: `T${index}`, monthlyTarget: 50_000, ...tracker });
      }

      const found = await list();
      expect(found).toHaveLength(chosen.length);
      for (const [index, { kind, itemIds, ...rest }] of chosen.entries()) {
        const { id, figures } = found[index] as Tracker;
        if (!figures) throw new Error('Expected figures');
        const accounts = 'accountIds' in rest ? rest.accountIds : null;
        const months = 'averageMonths' in rest ? rest.averageMonths : 6;
        const response = await app.request(
          `/api/spending?period=${month}&by=${kind}&compare=average-${months}&${kind}=${itemIds.join('.')}${
            accounts ? `&account=${accounts.join('.')}` : ''
          }`,
        );
        const page = (await response.json()) as Spending;
        const section = page.current.currencies.find(({ currency }) => currency === 'CAD');
        expect(figures.spent).toBe(section?.total.amount ?? 0);
        expect(figures.averageSoFar).toBe(section?.compared ?? 0);
        expect(figures.comparison).toEqual(page.comparison);

        const where = `${conditions[kind]([...itemIds])} and ${
          accounts ? `account_id in (${quoted([...accounts])})` : 'true'
        }`;
        expect(figures).toMatchObject(spentIn(db, where, `${month}-01`, on));
        for (const { month: key, amount } of figures.months) {
          const { from, to } = periodRange(key);
          const [end = to] = [to, on].sort();
          expect(amount, key).toBe(spentIn(db, where, from, end).spent);
        }
        const { spans } = figures.comparison;
        expect(spans).toHaveLength(months);
        const whole = spans.map(({ period }) => {
          const { from, to } = periodRange(period);
          return spentIn(db, where, from, to).spent;
        });
        const sum = whole.reduce((total, amount) => total + amount, 0);
        expect(figures.average).toBe(Math.round(sum / months));

        const left = daysInRange({ from: on, to: periodRange(month).to }) - 1;
        let [amount, days] = [0, 0];
        for (const { period, to } of spans) {
          const end = periodRange(period).to;
          if (to === end) continue;
          amount += spentIn(db, where, addDays(to, 1), end).spent;
          days += daysInRange({ from: to, to: end }) - 1;
        }
        const rest_ = left === 0 ? 0 : Math.round((Math.max(amount, 0) * left) / days);
        expect(figures.projection.amount).toBe(figures.spent + rest_);

        const detail = await read(id);
        expect(detail.tracker).toEqual(found[index]);
        expect(detail.running?.current.findLast((day) => day !== null)).toBe(figures.spent);
        expect(detail.items.map((item) => item.id).toSorted()).toEqual([...itemIds].toSorted());
        for (const item of detail.items) {
          const own = `${conditions[kind]([item.id])} and ${
            accounts ? `account_id in (${quoted([...accounts])})` : 'true'
          }`;
          expect(item).toMatchObject(spentIn(db, own, `${month}-01`, on));
        }
      }
    }, 30_000);
  },
);

describe('one or more items', () => {
  let test: ReturnType<typeof open>;
  let accountId: string;
  beforeEach(() => {
    setToday('2026-06-15');
    test = open();
    accountId = addAccount(test.db).id;
  });
  const spend = (amount: number, rest: object) =>
    addTransaction(test.db, { accountId, amount: -amount, date: '2026-06-03', ...rest });
  const only = async () => (await test.list())[0] as Tracker;

  const kinds = {
    category: {
      make: (name: string) => addCategory(test.db, name).id,
      of: (id: string) => ({ categoryId: id }),
      move: reassignCategory,
      table: categories,
    },
    payee: {
      make: (name: string) => addPayee(test.db, name).id,
      of: (id: string) => ({ payeeId: id }),
      move: reassignPayee,
      table: payees,
    },
    tag: {
      make: (name: string) => addTag(test.db, name).id,
      of: (id: string) => ({ tagIds: [id] }),
      move: reassignTag,
      table: tags,
    },
  };

  it.each(Object.entries(kinds))('follow a merged or deleted %s', async (kind, own) => {
    const { db, add } = test;
    const [a, b, c] = [own.make('Apple'), own.make('Beech'), own.make('Cedar')];
    spend(100, own.of(a));
    spend(20, own.of(b));
    spend(3, own.of(c));
    await add({ kind, itemIds: [a, b] });
    expect((await only()).figures?.spent).toBe(120);

    const remove = (id: string, to: string | null) => {
      own.move(db, id, to);
      db.delete(own.table).where(eq(own.table.id, id)).run();
    };
    remove(a, c);
    let tracker = await only();
    expect(tracker).toMatchObject({ gone: { items: 0 }, settings: { itemIds: [c, b] } });
    expect(tracker.figures?.spent).toBe(123);

    remove(b, null);
    tracker = await only();
    expect(tracker).toMatchObject({ problem: null, gone: { items: 1 }, figures: { spent: 103 } });

    remove(c, null);
    tracker = await only();
    expect(tracker).toMatchObject({ problem: 'no_items', gone: { items: 2 }, figures: null });
    const { items, running } = await test.read(tracker.id);
    expect([items, running]).toEqual([[], null]);
  });

  it('keep the parts of a category that was deleted', async () => {
    const { db, add } = test;
    const food = addCategory(db, 'Food').id;
    const parts = ['Bread', 'Tea'].map((name) => addCategory(db, name, { parentId: food }).id);
    for (const categoryId of parts) spend(50, { categoryId });
    await add({ itemIds: [food] });
    reassignCategory(db, food, null, parts);
    db.update(categories).set({ parentId: null }).where(eq(categories.parentId, food)).run();
    db.delete(categories).where(eq(categories.id, food)).run();
    expect(await only()).toMatchObject({ gone: { items: 1 }, figures: { spent: 100 } });
  });

  it('stay readable when a deleted category leaves more parts than anyone may choose', async () => {
    const { db, add, call } = test;
    const food = addCategory(db, 'Food').id;
    const parts = Array.from(
      { length: 101 },
      (_, index) => addCategory(db, `Part ${index}`, { parentId: food }).id,
    );
    spend(50, { categoryId: parts[100] });
    const id = await add({ itemIds: [food] });
    reassignCategory(db, food, null, parts);
    db.update(categories).set({ parentId: null }).where(eq(categories.parentId, food)).run();
    db.delete(categories).where(eq(categories.id, food)).run();
    expect(await only()).toMatchObject({ problem: null, figures: { spent: 50 } });
    expect((await call('PATCH', `/${id}`, { name: 'Meals' })).status).toBe(204);
    // Another choice is held to the limit.
    expect((await call('PATCH', `/${id}`, { itemIds: parts })).status).toBe(400);
  });

  it('are kept once, however often they are sent', async () => {
    const { db, add, read } = test;
    const [a, b] = [addCategory(db, 'Apple').id, addCategory(db, 'Beech').id];
    const id = await add({ itemIds: [a, b, a], accountIds: [accountId, accountId] });
    const { tracker, items } = await read(id);
    expect(tracker.settings).toMatchObject({ itemIds: [a, b], accountIds: [accountId] });
    expect(items).toHaveLength(2);
  });

  it('read the ledger once for all trackers, and not at all without any', async () => {
    const { db, add, list } = test;
    vi.mocked(ledgerLines).mockClear();
    expect(await list()).toEqual([]);
    expect(ledgerLines).not.toHaveBeenCalled();
    const categoryId = addCategory(db, 'Food').id;
    await add({ name: 'One', itemIds: [categoryId] });
    await add({ name: 'Two', itemIds: [categoryId] });
    // Adding one looks for notices, which reads it as well.
    vi.mocked(ledgerLines).mockClear();
    expect(await list()).toHaveLength(2);
    expect(ledgerLines).toHaveBeenCalledTimes(1);
  });

  it('do without a deleted account, but never watch all of them instead', async () => {
    const { db, add, call } = test;
    const categoryId = addCategory(db, 'Food').id;
    const other = addAccount(db, { name: 'Other' }).id;
    spend(70, { categoryId });
    spend(5, { categoryId, accountId: other });
    const id = await add({ itemIds: [categoryId], accountIds: [accountId] });
    expect((await only()).figures?.spent).toBe(70);
    const store = (ids: string[]) =>
      db.update(trackers).set({ accountIds: ids }).where(eq(trackers.id, id)).run();
    store([other, newId()]);
    expect(await only()).toMatchObject({ gone: { accounts: 1 }, figures: { spent: 5 } });
    store([newId()]);
    expect(await only()).toMatchObject({ problem: 'no_accounts', figures: null });
    expect((await call('PATCH', `/${id}`, { accountIds: null })).status).toBe(204);
    expect((await only()).figures?.spent).toBe(75);
  });

  it.each(['[', 'null', '{"a":1}', '["not an id"]', '[]'])(
    'that are stored as %s need attention, and stop nothing else',
    async (text) => {
      const { db, add, call, app } = test;
      const [a, b] = [addCategory(db, 'Apple').id, addCategory(db, 'Beech').id];
      const id = await add({ itemIds: [a] });
      await add({ name: 'Other', itemIds: [a, b] });
      const broken = text === '[' ? `["${a}"` : text;
      db.run(sql`update trackers set item_ids = ${broken} where id = ${id}`);
      const [first, second] = await test.list();
      expect(first).toMatchObject({ name: 'T', problem: 'unreadable', settings: null });
      expect(second?.problem).toBeNull();
      expect((await test.read(id)).tracker.problem).toBe('unreadable');

      const merge = await requester(app, '/api/categories')('POST', `/${a}/merge`, {
        toId: b,
      });
      expect(merge.status).toBeLessThan(300);
      expect((await test.list())[1]?.settings?.itemIds).toEqual([b]);
      // The owner repairs it by choosing again.
      expect((await call('PATCH', `/${id}`, { itemIds: [b], accountIds: null })).status).toBe(204);
      expect((await test.list())[0]?.problem).toBeNull();
    },
  );

  it('count splits by their parts, refunds against them, and nothing that is excluded', async () => {
    const { db, add } = test;
    const food = addCategory(db, 'Food').id;
    const moves = addCategory(db, 'Moves', { kind: 'transfer' }).id;
    const tagId = addTag(db, 'Trip').id;
    spend(100, { categoryId: food, tagIds: [tagId] });
    spend(-30, { categoryId: food });
    spend(9, { categoryId: food, excludeFromReports: true });
    spend(8, { categoryId: food, date: '2026-06-16' });
    spend(500, { categoryId: moves });
    await add({ itemIds: [food, moves] });
    await add({ name: 'Trip', kind: 'tag', itemIds: [tagId] });
    const [byCategory, byTag] = await test.list();
    expect(byCategory?.figures).toMatchObject({ spent: 70, count: 2 });
    expect(byTag?.figures).toMatchObject({ spent: 100, count: 1 });
  });

  it('follow a run of the rules', async () => {
    const { db, app, add } = test;
    const [food, fun] = [addCategory(db, 'Food').id, addCategory(db, 'Fun').id];
    spend(100, { categoryId: fun, originalDescription: 'CEDAR OVEN 12' });
    spend(40, { originalDescription: 'CEDAR OVEN 31' });
    spend(5, { categoryId: fun });
    for (const id of [food, fun]) await add({ name: id, itemIds: [id] });
    const spent = async () => (await test.list()).map(({ figures }) => figures?.spent);
    expect(await spent()).toEqual([0, 105]);

    const rules = requester(app, '/api/rules');
    const payee = { field: 'original', match: 'contains', groups: [['cedar', 'oven']] };
    await rules('POST', '', { conditions: { payee }, actions: { categoryId: food } });
    const { token } = (await rules('POST', '/preview', {})).body;
    expect((await rules('POST', '/apply', { token })).body).toMatchObject({ changed: 2 });
    expect(await spent()).toEqual([140, 5]);
  });

  it('leave out what was linked as a transfer, unless the owner counts it in reports', async () => {
    const { db, app, add } = test;
    const payeeId = addPayee(db, 'Quay Card').id;
    const out = spend(100, { payeeId, date: '2026-06-02' });
    const card = addAccount(db, { type: 'credit_card', name: 'Card' }).id;
    const back = spend(-100, { date: '2026-06-02', accountId: card });
    addCategory(db, 'Transfers', { kind: 'transfer', systemKey: 'transfer' });
    addCategory(db, 'Card payment', { kind: 'transfer', systemKey: 'card_payment' });
    await add({ kind: 'payee', itemIds: [payeeId] });
    expect((await only()).figures).toMatchObject({ spent: 100, count: 1 });

    const link = { lineIds: [out.id, back.id] };
    expect((await requester(app, '/api/transfers')('POST', '', link)).status).toBe(200);
    expect((await only()).figures).toMatchObject({ spent: 0, count: 0 });

    const edit = { excludeFromReports: false };
    await requester(app, '/api/transactions')('PATCH', `/${out.id}`, edit);
    expect((await only()).figures).toMatchObject({ spent: 100, count: 1 });
  });

  it('are refused when they are unknown, or are income', async () => {
    const { db, call } = test;
    const pay = addCategory(db, 'Pay', { kind: 'income' }).id;
    const food = addCategory(db, 'Food').id;
    const post = async (json: object) => {
      const { status, body } = await call('POST', '', { name: 'T', kind: 'category', ...json });
      return [status, body.error?.code];
    };
    expect(await post({ itemIds: [newId()] })).toEqual([422, 'unknown_item']);
    expect(await post({ itemIds: [food], kind: 'tag' })).toEqual([422, 'unknown_item']);
    expect(await post({ itemIds: [pay] })).toEqual([422, 'income_category']);
    expect(await post({ itemIds: [food], accountIds: [newId()] })).toEqual([
      ...[422, 'unknown_account'],
    ]);
    expect(await post({ itemIds: [food], monthlyTarget: 0 })).toEqual([400, 'validation']);
    expect(await test.list()).toEqual([]);
  });
});

it('have spent as much for a notice as on their page, on any day', async () => {
  const { db, add, list } = open();
  seedBase({ db, today: '2026-06-28', random: randomFor('base') });
  const idsIn = (table: typeof categories | typeof payees | typeof tags, count: number) =>
    db
      .select({ id: table.id })
      .from(table)
      .all()
      .slice(0, count)
      .map(({ id }) => id);
  const spending = db.select().from(categories).where(eq(categories.kind, 'expense')).all();
  const target = { monthlyTarget: 100_00 };
  await add({ ...target, name: 'A', itemIds: spending.slice(0, 40).map(({ id }) => id) });
  await add({ ...target, name: 'B', kind: 'payee', itemIds: idsIn(payees, 60) });
  await add({ ...target, name: 'C', kind: 'tag', itemIds: idsIn(tags, 9) });
  await add({ ...target, name: 'D', kind: 'payee', itemIds: idsIn(payees, 90), currency: 'USD' });
  await add({ name: 'Without a target', itemIds: [spending[0]?.id] });
  let total = 0;
  for (const day of ['2026-05-01', '2026-05-31', '2026-06-01', '2026-06-17', '2026-06-28']) {
    setToday(day);
    const shown = (await list()).slice(0, 4).map(({ figures }) => figures?.spent);
    expect(listSpent(db, day).map(({ spent }) => spent)).toEqual(shown);
    total += shown.filter((spent) => spent).length;
  }
  expect(total).toBeGreaterThan(8);
});

it('are created, changed, moved and deleted', async () => {
  const { db, add, call, list } = open();
  const food = addCategory(db, 'Food').id;
  const tag = addTag(db, 'Trip').id;
  const ids = [];
  for (const name of ['One', 'Two', 'Three']) ids.push(await add({ name, itemIds: [food] }));
  const names = async () => (await list()).map(({ name }) => name);
  const [one, two, three] = ids;
  expect((await list())[0]?.settings).toEqual({
    ...{ name: 'One', kind: 'category', itemIds: [food], accountIds: null },
    ...{ currency: 'CAD', monthlyTarget: null, averageMonths: 6 },
  });

  for (const [id, to] of [
    [three, 'earlier'],
    [one, 'earlier'],
    [two, 'later'],
  ]) {
    expect((await call('POST', `/${id}/move`, { to })).status).toBe(204);
  }
  expect(await names()).toEqual(['One', 'Three', 'Two']);

  const taken = await call('PATCH', `/${two}`, { name: 'óne' });
  expect([taken.status, taken.body.error.code]).toEqual([409, 'name_taken']);
  // A page shows one space, so no more are saved.
  expect((await call('PATCH', `/${two}`, { name: ' Two  too ' })).status).toBe(204);
  await add({ name: 'Four  more', itemIds: [food] });
  expect(await names()).toEqual(['One', 'Three', 'Two too', 'Four more']);
  expect((await call('DELETE', `/${(await list())[3]?.id}`)).status).toBe(204);
  expect((await call('PATCH', `/${two}`, { name: 'TWO', monthlyTarget: 500 })).status).toBe(204);
  expect((await call('PATCH', `/${two}`, { kind: 'tag', itemIds: [tag] })).status).toBe(204);
  expect((await list())[2]?.settings).toMatchObject({ name: 'TWO', kind: 'tag', itemIds: [tag] });
  expect((await call('PATCH', `/${two}`, { itemIds: [food] })).status).toBe(422);

  expect((await call('DELETE', `/${one}`)).status).toBe(204);
  expect(await names()).toEqual(['Three', 'TWO']);
  for (const [method, path, json] of [
    ['GET', `/${one}`],
    ['DELETE', `/${one}`],
    ['PATCH', `/${one}`, { name: 'X' }],
    ['POST', `/${one}/move`, { to: 'later' }],
  ] as const) {
    expect((await call(method, path, json)).status, method).toBe(404);
  }
});
