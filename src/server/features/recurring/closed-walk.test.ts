import { afterEach, expect, it, vi } from 'vitest';
import { addDays } from '../../../shared/dates.ts';
import { occurrencesBetween, type Schedule } from '../../../shared/recurrence.ts';
import type { Occurrence, Series } from '../../../shared/recurring.ts';
import { addAccount, requester, testApp } from '../../lib/testing.ts';
import { daysApart } from './matching.ts';
import { keepUp } from './series.ts';

/*
 * Series that are changed while their account is closed: the schedule, the first day, the amount and the
 * account, in any order, together or one by one. A series that repeats must end up as if the account had
 * been opened again, or replaced, before everything else. A bill that falls due once has rules of its
 * own, because its only date is dismissed and not dropped.
 */

const walks = 40;
const rounds = 4;

function randomFrom(seed: number) {
  let state = seed * 7919 + 17;
  return (below: number) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

afterEach(() => {
  vi.useRealTimers();
});

const repeating: Schedule[] = [
  { every: 'week', interval: 1 },
  { every: 'week', interval: 2, weekdays: [1, 4] },
  { every: 'month', interval: 1, days: [1] },
  { every: 'month', interval: 1, days: [5] },
  { every: 'month', interval: 1, days: [15, 31] },
];

const goTo = (date: string) => vi.setSystemTime(new Date(`${date}T12:00:00`));

/** One of two worlds in which the same happens, apart from the order. */
async function world(schedule: Schedule, startDate: string) {
  const { app, db } = testApp();
  const call = requester(app, '/api/recurring');
  const accounts = [addAccount(db).id, addAccount(db, { name: 'Savings' }).id];
  const values = { kind: 'bill', payeeName: 'Brick Parsnip Rentals', amount: -1000 };
  const { body } = await call('POST', '', {
    ...{ ...values, schedule, startDate, accountId: accounts[0] },
  });
  const read = async () => (await call('GET', '/occurrences')).body.occurrences as Occurrence[];
  let current = 0;
  return {
    db,
    read,
    seen: async () =>
      (await read()).map((each) =>
        [each.scheduledDate, each.dueDate, each.status, each.amount, each.notes].join(' '),
      ),
    series: async () => (await call('GET', `/${body.id}`)).body as Series,
    setClosed: async (closed: boolean) => {
      const { status } = await requester(app, '/api/accounts')('PATCH', `/${accounts[current]}`, {
        closed,
      });
      expect(status).toBe(200);
    },
    other: () => accounts[1 - current],
    /** The account it left is opened, which must not change anything about it. */
    moved: async () => {
      const path = `/${accounts[current]}`;
      await requester(app, '/api/accounts')('PATCH', path, { closed: false });
      current = 1 - current;
    },
    edit: async (changes: object) => {
      const { status, body: answer } = await call('PATCH', `/${body.id}`, changes);
      expect(status, JSON.stringify(answer)).toBe(200);
    },
    act: async (date: string, path: string, change?: object) => {
      const found = (await read()).find(({ scheduledDate }) => scheduledDate === date);
      const method = path ? 'POST' : 'PATCH';
      return call(method, `/occurrences/${found?.id}${path}`, change);
    },
  };
}

it.each(Array.from({ length: walks }, (_, walk) => walk))(
  'repeats as if open: %i',
  async (walk) => {
    const random = randomFrom(walk);
    const pick = <T>(items: readonly T[]) => items[random(items.length)] as T;
    vi.useFakeTimers({ toFake: ['Date'] });
    let today = pick(['2026-03-10', '2027-01-31', '2028-02-20', '2026-12-25']);
    goTo(today);
    const first = [pick(repeating), addDays(today, random(60) - 40)] as const;
    const closed = await world(...first);
    const model = await world(...first);
    const both = [closed, model];
    const log = [`${today} create ${JSON.stringify(first)}`];
    const go = (days: number) => {
      today = addDays(today, days);
      goTo(today);
      for (const { db } of both) keepUp(db, today);
    };

    for (let round = 0; round < rounds; round++) {
      // Something of its own, while the account is open.
      const own = (await closed.read()).filter(({ status }) => status === 'open').slice(0, 9);
      const { scheduledDate = '' } = pick(own) ?? {};
      const [path, change] = pick([
        ['/pay', { date: today, amount: -1000 }],
        ['/dismiss', undefined],
        ['', { notes: 'x' }],
        ['', { amount: -500 }],
      ] as const);
      for (const each of both) await each.act(scheduledDate, path, change);
      log.push(`${today} ${path || JSON.stringify(change)} ${scheduledDate}`);

      // Mostly just before something falls due, and on again soon after it.
      const next = (await closed.read()).find(
        (each) => each.dueDate > today && each.status === 'open',
      );
      const ahead = daysApart(next?.dueDate ?? today, today);
      go(random(4) ? Math.max(0, ahead - random(3)) : random(20));
      for (const each of both) await each.setClosed(true);
      log.push(`${today} close`);
      go(random(4) ? 1 + random(6) : random(50));

      const changes = [
        { schedule: pick(repeating) },
        { startDate: addDays(today, random(60) - 30) },
        { amount: -1000 * (2 + random(9)) },
      ]
        .filter(() => random(4))
        .sort(() => random(3) - 1);
      const isMove = random(2) === 1;
      const place = random(2) ? changes.length : random(changes.length + 1);
      const isTogether = isMove && random(2) === 1;
      log.push(`${today} ${isMove ? 'move' : 'reopen'} at ${place} of ${JSON.stringify(changes)}`);
      log.push(isTogether ? 'in one save' : 'one by one');
      if (isTogether) {
        const all = Object.assign({}, ...changes);
        await closed.edit({ ...all, accountId: closed.other() });
        await model.edit({ accountId: model.other() });
        if (changes.length > 0) await model.edit(all);
      } else {
        const open = (each: typeof closed) =>
          isMove ? each.edit({ accountId: each.other() }) : each.setClosed(false);
        await open(model);
        for (const [index, change] of changes.entries()) {
          if (index === place) await open(closed);
          await closed.edit(change);
          await model.edit(change);
        }
        if (place === changes.length) await open(closed);
      }
      if (isMove) for (const each of both) await each.moved();
      expect(await closed.seen(), log.join('\n')).toEqual(await model.seen());
      go(random(20));
      expect(await closed.seen(), log.join('\n')).toEqual(await model.seen());
    }
  },
);

const orders = [
  ['schedule', 'startDate', 'accountId'],
  ['startDate', 'schedule', 'accountId'],
  ['schedule startDate', 'accountId'],
  ['startDate accountId', 'schedule'],
  ['schedule startDate accountId'],
];
const cases = orders.flatMap((order) =>
  [-10, -3, 0, 4, 30].flatMap((days) =>
    ([{ every: 'once' }, ...repeating] as Schedule[]).map((schedule) => ({
      ...{ order, days, schedule },
    })),
  ),
);
it.each(cases)('a bill due once: $order, $days days on, $schedule', async (each) => {
  const { order, days, schedule } = each;
  vi.useFakeTimers({ toFake: ['Date'] });
  goTo('2026-03-10');
  const { edit, read, setClosed, other, series } = await world({ every: 'once' }, '2026-03-20');
  await setClosed(true);
  const today = '2026-04-01';
  goTo(today);
  const startDate = addDays(today, days);
  const all = { schedule, startDate, accountId: other() };
  for (const step of order) {
    const names = step.split(' ') as (keyof typeof all)[];
    await edit(Object.fromEntries(names.map((name) => [name, all[name]])));
  }
  const seen = (await read()).map(({ dueDate, status }) => `${dueDate} ${status}`);
  if (schedule.every === 'once') {
    // A day that passed before there was an open account is over; one chosen with it is due.
    const isChosen = order.some((step) => /startDate.*accountId/.test(step));
    expect(seen).toEqual([`${startDate} ${days >= 0 || isChosen ? 'open' : 'dismissed'}`]);
    return;
  }
  const to = (await read()).at(-1)?.dueDate ?? '';
  const planned = occurrencesBetween({ schedule, startDate, endDate: null }, { from: today, to });
  const opened = seen.filter((text) => text >= today);
  const wanted = planned.map((date) => `${date} open`);
  // Only a passed day that was chosen with the open account is due, so it can stand for the first one.
  const isKept = order[0] === 'startDate accountId' && days < 0;
  expect(isKept ? [wanted, wanted.slice(1)] : [wanted]).toContainEqual(opened);
  expect((await series()).problem).toBeNull();
});
