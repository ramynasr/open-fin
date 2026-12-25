import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../../../db/client.ts';
import {
  notificationRules,
  notifications,
  trackers,
  transactions,
} from '../../../db/schema/index.ts';
import { randomFor } from '../../../db/seed/index.ts';
import { addDays, addMonths, today } from '../../../shared/dates.ts';
import { filterFromParams } from '../../../shared/filters.ts';
import { newId } from '../../../shared/ids.ts';
import type { Notice, NoticeList, NoticeSettings } from '../../../shared/notifications.ts';
import { setOpeningBalance } from '../../lib/anchors.ts';
import { emit, startDailyTimer } from '../../lib/hooks.ts';
import { checkNotices, mostAtOnce } from '../../lib/notices.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTransaction,
  queryCounted,
  requester,
  testApp,
} from '../../lib/testing.ts';

const day = today();
let db: Database;
let call: ReturnType<typeof requester>;
let accountId: string;

beforeEach(() => {
  const test = testApp();
  db = test.db as Database;
  call = requester(test.app, '/api');
  accountId = addAccount(db, { name: 'Everyday' }).id;
  setOpeningBalance(db, accountId, addDays(day, -400), 5_000_00);
  checkNotices(db);
});

const list = async (kind?: string) => {
  const { items } = (await call('GET', '/notifications?limit=200')).body as NoticeList;
  return items.filter((notice) => !kind || notice.kind === kind);
};
const unread = async () => (await call('GET', '/notifications/unread')).body.count as number;
const setKind = (kind: string, change: object) =>
  call('PATCH', `/notifications/settings/${kind}`, change);
/** Adds a transaction as the owner does, and gives its id. */
const enter = async (amount: number, more: object = {}) => {
  const values = { accountId, date: day, amount, payeeName: 'Loon Shop', ...more };
  const { status, body } = await call('POST', '/transactions', values);
  expect(status, JSON.stringify(body)).toBe(201);
  return body.id as string;
};
/** Saves rows as an import does, in one go. */
async function importRows(rows: Parameters<typeof addTransaction>[1][]) {
  const ids = db.transaction((tx) => rows.map((row) => addTransaction(tx, row).id));
  await emit('transactions.changed', { db, transactionIds: ids, source: 'import' });
  return ids;
}
const subjectOf = ({ link }: Notice) => new URLSearchParams(link?.split('?')[1]).get('open');

describe('large amounts', () => {
  it('tells an expense and a deposit from the threshold on', async () => {
    await enter(-499_99);
    await enter(999_99);
    expect(await list()).toEqual([]);
    const out = await enter(-500_00);
    const into = await enter(1000_00);
    const notices = await list();
    expect(notices).toMatchObject([
      {
        ...{ kind: 'large_deposit', title: 'Large deposit: Loon Shop', readAt: null },
        text: [{ amount: 1000_00, currency: 'CAD' }, ' on ', { date: day }, ', Everyday'],
        link: `/transactions?open=${into}`,
      },
      {
        ...{ kind: 'large_expense', title: 'Large expense: Loon Shop' },
        text: [{ amount: 500_00, currency: 'CAD' }, ' on ', { date: day }, ', Everyday'],
        link: `/transactions?open=${out}`,
      },
    ]);
  });

  it('tells a transaction once, however often and in however many requests it changes', async () => {
    const id = await enter(-100_00);
    await call('PATCH', `/transactions/${id}`, { amount: -600_00 });
    expect(await list()).toHaveLength(1);
    await Promise.all(
      [-700_00, -800_00, -900_00].map((amount) => call('PATCH', `/transactions/${id}`, { amount })),
    );
    await call('DELETE', `/transactions/${id}`);
    await call('POST', `/transactions/${id}/restore`);
    const [notice, ...others] = await list();
    expect(others).toEqual([]);
    // It stays as it was told.
    expect(notice?.text[0]).toEqual({ amount: 600_00, currency: 'CAD' });
  });

  it('leaves out transfers and what reports leave out', async () => {
    const transfer = addCategory(db, 'Between accounts', { kind: 'transfer' }).id;
    await enter(-900_00, { categoryId: transfer });
    await enter(-900_00, { excludeFromReports: true });
    const hidden = addAccount(db, { excludeFromReports: true }).id;
    await enter(-900_00, { accountId: hidden });
    expect(await list()).toEqual([]);
  });

  it('has a threshold for each currency', async () => {
    const dollars = addAccount(db, { currency: 'USD' }).id;
    await setKind('large_expense', { settings: { amounts: { CAD: 500_00, USD: 50_00 } } });
    await enter(-60_00);
    await enter(-60_00, { accountId: dollars });
    expect((await list()).map(({ text }) => text[0])).toEqual([{ amount: 60_00, currency: 'USD' }]);
  });

  it('looks at the parts of a split, and tells the split once', async () => {
    const split = (...amounts: number[]) =>
      enter(
        amounts.reduce((sum, amount) => sum + amount, 0),
        { parts: amounts.map((amount) => ({ amount })) },
      );
    await split(-300_00, -300_00);
    expect(await list()).toEqual([]);
    const id = await split(-600_00, -700_00, -20_00);
    const notices = await list();
    expect(notices.map(subjectOf)).toEqual([id]);
    expect(notices[0]?.text[0]).toMatchObject({ amount: 1300_00 });
  });

  it('is only about the last days, which are a setting', async () => {
    await enter(-900_00, { date: addDays(day, -7) });
    await enter(-900_00, { date: addDays(day, 1) });
    expect(await list()).toEqual([]);
    await enter(-900_00, { date: addDays(day, -6) });
    expect(await list()).toHaveLength(1);
    await setKind('large_expense', { settings: { days: 8 } });
    await enter(-901_00, { date: addDays(day, -7) });
    expect(await list()).toHaveLength(2);
  });

  it('tells what was entered ahead of time on its day', async () => {
    const id = await enter(-900_00, { date: addDays(day, 1) });
    checkNotices(db, { isDaily: true });
    expect(await list()).toEqual([]);
    const tomorrow = new Date(`${addDays(day, 1)}T09:00:00`);
    checkNotices(db, { isDaily: true, now: tomorrow });
    checkNotices(db, { isDaily: true, now: tomorrow });
    expect((await list()).map(subjectOf)).toEqual([id]);
  });

  it('is only about what was added since the kind was switched on', async () => {
    const id = await enter(-100_00);
    db.update(transactions).set({ createdAt: '2020-01-01T00:00:00.000Z' }).run();
    await call('PATCH', `/transactions/${id}`, { amount: -900_00 });
    expect(await list()).toEqual([]);
  });

  it('says nothing about two years of history, and all of it stays quiet afterwards', async () => {
    const ids = await importRows(
      Array.from({ length: 700 }, (_, index) => ({
        ...{ accountId, amount: -900_00 - index, reviewed: true },
        date: addDays(day, -7 - index),
      })),
    );
    await emit('transactions.changed', { db, transactionIds: ids, source: 'manual' });
    expect(await list('large_expense')).toEqual([]);
  });

  it('sums up what is too much, with a link that finds it', async () => {
    const dollars = addAccount(db, { currency: 'USD' }).id;
    const count = mostAtOnce + 143;
    await importRows(
      Array.from({ length: count }, (_, index) => ({
        accountId: index % 3 === 0 ? dollars : accountId,
        amount: -500_00 - index,
        date: addDays(day, -(index % 7)),
      })),
    );
    const told = await list('large_expense');
    expect(told).toHaveLength(mostAtOnce + 2);
    // The largest is on top, and the sums come after all others.
    expect(told[0]?.text[0]).toMatchObject({ amount: 500_00 + count - 1 });
    const sums = told.slice(mostAtOnce);
    const [cad, usd] = sums.map(({ title }) => Number(/And (\d+) more/.exec(title)?.[1]));
    expect((cad ?? 0) + (usd ?? 0)).toBe(143);
    for (const { title, link, text } of sums) {
      const { body } = await call('GET', link?.replace('?', '/totals?') ?? '');
      const currency = title.slice(-3);
      const isIn = (index: number) => (index % 3 === 0) === (currency === 'USD');
      const all = Array.from({ length: count }, (_, index) => index).filter(isIn);
      expect(body.count, title).toBe(all.length);
      expect(text[0]).toEqual({ amount: 500_00, currency });
    }
  });

  it('agrees with SQL on made-up transactions of all sorts', async () => {
    const random = randomFor('notices');
    const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)] as T;
    const accounts = [
      accountId,
      addAccount(db, { currency: 'USD' }).id,
      addAccount(db, { type: 'credit_card' }).id,
      addAccount(db, { excludeFromReports: true }).id,
    ];
    const categoryIds = [
      null,
      addCategory(db, 'Food').id,
      addCategory(db, 'Pay', { kind: 'income' }).id,
      addCategory(db, 'Moves', { kind: 'transfer' }).id,
    ];
    await setKind('large_expense', { settings: { amounts: { CAD: 300_00, USD: 400_00 } } });
    await setKind('large_deposit', { settings: { amounts: { CAD: 500_00, USD: 200_00 } } });
    const amounts = [100_00, 200_00, 300_00, 399_99, 400_00, 500_00, 700_00];
    // In small batches, so that none has too much to tell.
    for (let batch = 0; batch < 40; batch += 1) {
      await importRows(
        Array.from({ length: 10 }, () => ({
          ...{ accountId: pick(accounts), categoryId: pick(categoryIds) },
          amount: pick(amounts) * pick([1, -1]),
          date: addDays(day, -Math.floor(random() * 10)),
          excludeFromReports: pick([undefined, undefined, true, false]),
        })),
      );
    }
    const expected = queryCounted(
      db,
      `select line.id, line.amount from line left join categories c on c.id = line.top
       where coalesce(c.kind, '') <> 'transfer' and line.date > '${addDays(day, -7)}'
         and (line.amount <= case line.currency when 'CAD' then -30000 else -40000 end
           or line.amount >= case line.currency when 'CAD' then 50000 else 20000 end)`,
    );
    const told = (await list()).filter(({ kind }) => kind.startsWith('large_'));
    expect(expected.length).toBeGreaterThan(30);
    expect(told.map((notice) => [subjectOf(notice), notice.kind]).toSorted()).toEqual(
      expected
        .map(({ id, amount }) => [id, Number(amount) < 0 ? 'large_expense' : 'large_deposit'])
        .toSorted(),
    );
  });
});

describe('low balance', () => {
  it('tells it when an account goes below, and again only after it was back above', async () => {
    await enter(-4_900_00, { categoryId: null, excludeFromReports: true });
    expect(await list('low_balance')).toEqual([]);
    await enter(-1);
    const [notice] = await list('low_balance');
    expect(notice).toMatchObject({
      title: 'Low balance: Everyday',
      link: `/accounts/${accountId}`,
      text: [
        { amount: 99_99, currency: 'CAD' },
        ' on ',
        { date: day },
        ', which is below ',
        { amount: 100_00, currency: 'CAD' },
      ],
    });
    await enter(-10_00);
    expect(await list('low_balance')).toHaveLength(1);
    await enter(10_01);
    await enter(-1);
    expect(await list('low_balance')).toHaveLength(2);
  });

  it('says nothing about an account that is new, or holds no money of yours', async () => {
    addAccount(db, { name: 'Empty' });
    await call('POST', '/accounts', { name: 'New', type: 'savings', openingBalance: 5_00 });
    const card = addAccount(db, { type: 'credit_card' }).id;
    setOpeningBalance(db, card, addDays(day, -10), 500_00);
    await enter(-50_00, { accountId: card });
    await enter(-460_00, { accountId: card });
    expect(await list('low_balance')).toEqual([]);
  });

  it('watches the accounts that were chosen', async () => {
    const other = addAccount(db, { name: 'Other' }).id;
    setOpeningBalance(db, other, addDays(day, -10), 500_00);
    await setKind('low_balance', { settings: { accountIds: [other] } });
    await enter(-4_950_00, { excludeFromReports: true });
    await enter(-450_00, { accountId: other });
    expect((await list('low_balance')).map(({ link }) => link)).toEqual([`/accounts/${other}`]);
  });

  it('applies a new limit at once', async () => {
    await setKind('low_balance', { settings: { amounts: { CAD: 5_000_01, USD: 0 } } });
    expect(await list('low_balance')).toHaveLength(1);
  });

  it('hears of a correction right away, and of a new account from its first day', async () => {
    const correct = (balance: number) =>
      call('POST', `/accounts/${accountId}/corrections`, { date: day, balance });
    const { id } = (await correct(20_00)).body;
    expect(await list('low_balance')).toHaveLength(1);
    await call('DELETE', `/accounts/${accountId}/corrections/${id}`);
    await correct(30_00);
    expect(await list('low_balance')).toHaveLength(2);

    const opening = { openingBalance: 500_00, openingDate: day };
    const values = { name: 'New', type: 'savings', ...opening };
    const other = (await call('POST', '/accounts', values)).body.id;
    await enter(-450_00, { accountId: other });
    expect((await list('low_balance'))[0]?.link).toBe(`/accounts/${other}`);
    await call('PATCH', `/accounts/${other}`, { ...opening, openingBalance: 5_000_00 });
    await call('PATCH', `/accounts/${other}`, opening);
    expect(await list('low_balance')).toHaveLength(4);
  });

  it('follows a random walk like SQL does', async () => {
    const random = randomFor('balance walk');
    const ids: string[] = [];
    let wasLow = false;
    let over = 0;
    let expected = 0;
    await setKind('low_balance', { settings: { amounts: { CAD: 5_000_00, USD: 0 } } });
    for (let step = 0; step < 120; step += 1) {
      if (ids.length > 0 && random() < 0.3) {
        const [id] = ids.splice(Math.floor(random() * ids.length), 1);
        await call('DELETE', `/transactions/${id}`);
      } else {
        // Some are dated ahead, which today's balance does not know.
        const date = addDays(day, 2 - Math.floor(random() * 10));
        // It is drawn back to the limit, to cross it often.
        ids.push(await enter(Math.round((random() - 0.5) * 100_00 - over / 2) || 1, { date }));
      }
      const row = db.get<{ balance: number }>(
        sql`select 500000 + coalesce(sum(amount), 0) as balance from transactions
          where deleted_at is null and account_id = ${accountId} and date <= ${day}`,
      );
      over = (row?.balance ?? 0) - 5_000_00;
      const isLow = over < 0;
      if (isLow && !wasLow) expected += 1;
      wasLow = isLow;
      expect(await list('low_balance'), `step ${step}`).toHaveLength(expected);
    }
    expect(expected).toBeGreaterThan(5);
  });
});

describe('transactions to sort', () => {
  const rows = (count: number) =>
    Array.from({ length: count }, () => ({ accountId, date: '2024-01-05', amount: -1_00 }));

  it('tells it once above the number, with a link that shows as many', async () => {
    await importRows(rows(25));
    expect(await list()).toEqual([]);
    const [id] = await importRows(rows(3));
    await importRows(rows(1));
    const notices = await list();
    expect(notices.map(({ title }) => title)).toEqual(['28 transactions to sort']);
    const path = notices[0]?.link?.replace('?', '/totals?') ?? '';
    expect((await call('GET', path)).body.count).toBe(29);
    expect(filterFromParams(Object.fromEntries(new URLSearchParams(path.split('?')[1])))).toEqual({
      ...{ uncategorised: true, reviewed: false },
    });
    expect(id).toBeTruthy();
  });

  it('tells it again after there were fewer, but not on the same day', async () => {
    const categoryId = addCategory(db, 'Food').id;
    const [first] = await importRows(rows(26));
    const sorted = (value: string | null) =>
      call('PATCH', `/transactions/${first}`, { categoryId: value });
    await sorted(categoryId);
    await sorted(null);
    expect(await list()).toHaveLength(1);
    await sorted(categoryId);
    const tomorrow = new Date(`${addDays(day, 1)}T09:00:00`);
    checkNotices(db, { isDaily: true, now: tomorrow });
    db.update(transactions).set({ categoryId: null }).run();
    checkNotices(db, { isDaily: true, now: tomorrow });
    checkNotices(db, { isDaily: true, now: tomorrow });
    expect(await list()).toHaveLength(2);
  });
});

describe('bills', () => {
  const series = (dueDate: string, more: object = {}) =>
    call('POST', '/recurring', {
      ...{ kind: 'bill', payeeName: 'Loon Hydro', amount: -80_00, accountId, startDate: dueDate },
      schedule: { every: 'month', interval: 1, days: [Number(dueDate.slice(8))] },
      ...more,
    });

  it('tells each due date once, from three days ahead', async () => {
    const due = addDays(day, 3);
    await series(due);
    await series(addDays(day, 4), { payeeName: 'Later' });
    await series(due, { payeeName: 'Work', kind: 'income', amount: 900_00 });
    checkNotices(db, { isDaily: true });
    checkNotices(db, { isDaily: true });
    expect(await list()).toMatchObject([
      {
        ...{ kind: 'bill_due', title: 'Due soon: Loon Hydro', link: '/recurring' },
        text: [{ amount: 80_00, currency: 'CAD' }, ' on ', { date: due }],
      },
    ]);
    checkNotices(db, { isDaily: true, now: new Date(`${addDays(day, 1)}T09:00:00`) });
    expect(await list()).toHaveLength(2);
    // The next month is news.
    checkNotices(db, { isDaily: true, now: new Date(`${addMonths(due, 1)}T09:00:00`) });
    expect((await list()).filter(({ title }) => title.endsWith('Hydro'))).toHaveLength(2);
  });

  it('says nothing about one that is paid', async () => {
    addPayee(db, 'Loon Hydro');
    await enter(-80_00, { payeeName: 'Loon Hydro' });
    await series(addDays(day, 2));
    checkNotices(db, { isDaily: true });
    expect(await list()).toEqual([]);
  });
});

describe('trackers', () => {
  let food: string;
  beforeEach(() => {
    food = addCategory(db, 'Food').id;
  });
  const track = async (monthlyTarget: number | null, more: object = {}) => {
    const values = { name: 'Eating', kind: 'category', itemIds: [food], monthlyTarget, ...more };
    const { status, body } = await call('POST', '/trackers', values);
    expect(status, JSON.stringify(body)).toBe(201);
    return body.id as string;
  };
  const spend = (amount: number, more: object = {}) =>
    enter(-amount, { categoryId: food, ...more });
  const news = async () => (await list('tracker_target')).map(({ title }) => title);

  it('tells near and over once each, with the amount of the tracker page', async () => {
    const id = await track(100_00);
    await spend(79_99);
    expect(await news()).toEqual([]);
    await spend(1);
    expect(await list('tracker_target')).toMatchObject([
      {
        title: 'Near target: Eating',
        link: `/trackers/${id}`,
        text: [
          { amount: 80_00, currency: 'CAD' },
          ' spent this month up to ',
          { date: day },
          ', of a target of ',
          { amount: 100_00, currency: 'CAD' },
        ],
      },
    ]);
    // Exactly the target is not over it.
    await spend(20_00);
    expect(await news()).toEqual(['Near target: Eating']);
    await spend(1);
    const [over] = await list('tracker_target');
    expect(over?.title).toBe('Over target: Eating');
    const { figures } = (await call('GET', `/trackers/${id}`)).body.tracker;
    expect(over?.text[0]).toEqual({ amount: figures.spent, currency: 'CAD' });

    // Money back, and spent again, is not news in the same month.
    const back = await enter(90_00, { categoryId: food });
    await call('DELETE', `/transactions/${back}`);
    await spend(500);
    expect(await news()).toEqual(['Over target: Eating', 'Near target: Eating']);
  });

  it('tells only the larger news when one bill passes both', async () => {
    await track(100_00);
    const bill = await spend(150_00);
    expect(await news()).toEqual(['Over target: Eating']);
    await call('PATCH', `/transactions/${bill}`, { amount: -90_00 });
    expect(await news()).toEqual(['Over target: Eating']);
  });

  it('goes by what is spent, not by where the month is heading', async () => {
    const id = await track(100_00);
    for (const months of [1, 2, 3]) {
      await spend(3_000_00, { date: addMonths(day, -months) });
    }
    await spend(1);
    expect(await news()).toEqual([]);
    const { figures } = (await call('GET', `/trackers/${id}`)).body.tracker;
    expect(figures.spent).toBe(1);
  });

  it('is silent about a tracker that is over from the start, or has no target', async () => {
    await spend(500_00);
    await track(100_00);
    await track(null, { name: 'Without' });
    await spend(500_00);
    expect(await news()).toEqual([]);
  });

  it('applies a new target and a new percentage at once', async () => {
    const id = await track(100_00);
    await spend(50_00);
    await setKind('tracker_target', { settings: { percent: 50 } });
    expect(await news()).toEqual(['Near target: Eating']);
    await call('PATCH', `/trackers/${id}`, { monthlyTarget: 40_00 });
    expect(await news()).toEqual(['Over target: Eating', 'Near target: Eating']);
  });

  it('tells a month that is over on its first day, right after one that ended over', () => {
    const [last, first] = ['2026-03-31', '2026-04-01'];
    db.insert(trackers)
      .values({
        ...{ id: newId(), name: 'Eating', kind: 'category', itemIds: [food] },
        ...{ monthlyTarget: 100_00, position: 0 },
      })
      .run();
    const lookOn = (date: string) =>
      checkNotices(db, { only: ['tracker_target'], now: new Date(`${date}T12:00:00`) });
    addTransaction(db, { accountId, date: last, amount: -101_00, categoryId: food });
    lookOn(last);
    addTransaction(db, { accountId, date: first, amount: -102_00, categoryId: food });
    expect(lookOn(first)).toBe(1);
  });

  it('starts again each month, and agrees with SQL on every day', () => {
    const random = randomFor('tracker walk');
    const trackerId = newId();
    const start = '2026-01-01';
    const days = Array.from({ length: 150 }, (_, index) => addDays(start, index));
    for (const date of days) {
      const amount = -Math.round(random() * 60_00);
      if (random() < 0.7) addTransaction(db, { accountId, date, amount, categoryId: food });
    }
    db.insert(trackers)
      .values({
        ...{ id: trackerId, name: 'Eating', kind: 'category', itemIds: [food] },
        ...{ monthlyTarget: 500_00, position: 0 },
      })
      .run();
    db.delete(notificationRules).run();
    const told = () =>
      db
        .select()
        .from(notifications)
        .where(eq(notifications.kind, 'tracker_target'))
        .all()
        .map(({ title, createdAt }) => `${createdAt.slice(0, 10)} ${title}`)
        .sort();
    const expected: string[] = [];
    const seen = new Set<string>();
    for (const [index, date] of days.entries()) {
      checkNotices(db, { isDaily: true, now: new Date(`${date}T12:00:00`) });
      const row = db.get<{ spent: number }>(
        sql`select -sum(amount) as spent from transactions
          where category_id = ${food} and date <= ${date} and date >= ${`${date.slice(0, 7)}-01`}`,
      );
      const spent = row?.spent ?? 0;
      const month = date.slice(0, 7);
      const tell = (what: string, isTold: boolean) => {
        if (seen.has(month + what)) return;
        seen.add(month + what);
        if (isTold && index > 0) expected.push(`${date} ${what} target: Eating`);
      };
      if (spent > 500_00) {
        tell('Over', true);
        tell('Near', false);
      } else if (spent >= 400_00) tell('Near', true);
    }
    expect(told()).toEqual(expected.sort());
    expect(expected.length).toBeGreaterThan(6);
  });
});

describe('the list', () => {
  const add = (count: number) =>
    db
      .insert(notifications)
      .values(
        Array.from({ length: count }, (_, index) => ({
          ...{ id: newId(), kind: 'large_expense', title: String(index), dedupeKey: newId() },
          createdAt: `2026-01-01T00:00:0${Math.floor(index / 3)}.000Z`,
        })),
      )
      .run();

  it('gives pages, the newest first, also when a notice goes in between', async () => {
    add(10);
    const seen: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const path: string = `/notifications?limit=3${cursor && `&cursor=${cursor}`}`;
      const { body } = (await call('GET', path)) as { body: NoticeList };
      seen.push(...body.items.map(({ title }) => title));
      cursor = body.nextCursor;
      const last = body.items.at(-1);
      if (last) db.delete(notifications).where(eq(notifications.id, last.id)).run();
    }
    expect(seen).toEqual(['9', '8', '7', '6', '5', '4', '3', '2', '1', '0']);
    expect((await call('GET', '/notifications?cursor=x')).status).toBe(400);
  });

  it('marks one as read and as unread', async () => {
    add(2);
    const id = (await list())[0]?.id;
    expect(await unread()).toBe(2);
    const { body } = await call('PATCH', `/notifications/${id}`, { isRead: true });
    expect(body.readAt).toBeTruthy();
    // It keeps the time at which it was read first.
    expect((await call('PATCH', `/notifications/${id}`, { isRead: true })).body).toEqual(body);
    expect(await unread()).toBe(1);
    await call('PATCH', `/notifications/${id}`, { isRead: false });
    expect(await unread()).toBe(2);
    const path = `/notifications/${newId()}`;
    expect((await call('PATCH', path, { isRead: true })).status).toBe(404);
  });

  it('marks all as read that were there to see, and no newer ones', async () => {
    add(6);
    const all = await list();
    const upTo = all[2]?.id;
    expect((await call('POST', '/notifications/read', { upTo })).status).toBe(204);
    expect((await list()).map(({ readAt }) => readAt !== null)).toEqual([
      ...[false, false, true, true, true, true],
    ]);
  });

  it('shows a notice whose text cannot be read without it', async () => {
    add(2);
    db.run(sql`update notifications set body = 'cut {' where title = '0'`);
    db.run(sql`update notifications set body = '[{"amount":"x"}]' where title = '1'`);
    expect((await list()).map(({ text }) => text)).toEqual([[], []]);
  });
});

describe('settings', () => {
  const read = async () => (await call('GET', '/notifications/settings')).body as NoticeSettings;

  it('lists each kind with its defaults, and reading them changes nothing', async () => {
    const fresh = testApp();
    const { body } = await requester(fresh.app, '/api')('GET', '/notifications/settings');
    expect(body.isPaused).toBe(false);
    const { kinds } = body as NoticeSettings;
    expect(kinds.map(({ name }) => name)).toEqual([
      'Bill due soon',
      'Large deposit',
      'Large expense',
      'Low balance',
      'Tracker near or over its target',
      'Transactions to sort',
    ]);
    expect(kinds.find(({ id }) => id === 'large_expense')).toMatchObject({
      isOn: true,
      settings: { amounts: { CAD: 500_00, USD: 500_00 }, days: 7 },
    });
    expect(fresh.db.get(sql`select count(*) as count from notification_rules`)).toEqual({
      count: 0,
    });
  });

  it('changes only what is sent, and refuses what a kind does not have', async () => {
    const { body } = await setKind('large_expense', { settings: { days: 3 } });
    expect(body.settings).toEqual({ amounts: { CAD: 500_00, USD: 500_00 }, days: 3 });
    for (const settings of [
      { days: 0 },
      { days: 2.5 },
      { amounts: { CAD: -1, USD: 1 } },
      { amounts: { CAD: 1 } },
      { other: 1 },
    ]) {
      const { status } = await setKind('large_expense', { settings });
      expect(status, JSON.stringify(settings)).toBe(400);
    }
    expect((await setKind('low_balance', { settings: { accountIds: [] } })).status).toBe(400);
    expect((await setKind('nothing', { isOn: true })).status).toBe(404);
    expect((await read()).kinds.find(({ id }) => id === 'large_expense')).toEqual(body);
  });

  it('tells nothing about what came while a kind was off', async () => {
    await setKind('large_expense', { isOn: false });
    const id = await enter(-900_00);
    await setKind('large_expense', { isOn: true });
    await call('PATCH', `/transactions/${id}`, { amount: -950_00 });
    expect(await list()).toEqual([]);
    await enter(-900_00);
    expect(await list()).toHaveLength(1);
  });

  it('keeps telling when a kind that is on is switched on again', async () => {
    const id = await enter(-100_00);
    await setKind('large_expense', { isOn: true });
    await call('PATCH', `/transactions/${id}`, { amount: -900_00 });
    expect(await list()).toHaveLength(1);
  });

  it('stops all kinds during a pause, keeps the old notices, and starts from how things are', async () => {
    await enter(-900_00);
    const { body } = await call('PATCH', '/notifications/settings', { isPaused: true });
    expect(body.isPaused).toBe(true);
    const id = await enter(-4_050_00);
    checkNotices(db, { isDaily: true });
    expect(await list()).toHaveLength(1);
    expect(await unread()).toBe(1);

    await call('PATCH', '/notifications/settings', { isPaused: false });
    await call('PATCH', `/transactions/${id}`, { notes: 'Changed' });
    checkNotices(db, { isDaily: true });
    expect(await list()).toHaveLength(1);
    // Back above, and below again.
    await enter(500_00, { excludeFromReports: true });
    await enter(-499_00);
    expect((await list()).map(({ kind }) => kind)).toEqual(['low_balance', 'large_expense']);
  });
});

it('looks once a day by itself, and not again after a restart', async () => {
  const due = addDays(day, 1);
  await call('POST', '/recurring', {
    ...{ kind: 'bill', payeeName: 'Loon Hydro', amount: -80_00, accountId, startDate: due },
    schedule: { every: 'month', interval: 1, days: [Number(due.slice(8))] },
  });
  for (let start = 0; start < 2; start += 1) {
    const stop = startDailyTimer(db);
    await new Promise((resolve) => setTimeout(resolve, 50));
    stop();
    expect(await list('bill_due')).toHaveLength(1);
  }
});
