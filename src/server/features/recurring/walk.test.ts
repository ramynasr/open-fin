import { eq } from 'drizzle-orm';
import { afterEach, expect, it, vi } from 'vitest';
import { transactions } from '../../../db/schema/index.ts';
import { addDays } from '../../../shared/dates.ts';
import { occurrencesBetween, type Schedule } from '../../../shared/recurrence.ts';
import type { Occurrence, OccurrenceList, Series } from '../../../shared/recurring.ts';
import { seeds } from '../../lib/test-mode.ts';
import { addAccount, addPayee, addTransaction, requester, testApp } from '../../lib/testing.ts';
import { daysApart } from './matching.ts';
import { keepUp } from './series.ts';

/*
 * Series that are changed at random, also while the clock is wrong. After each step it checks what must
 * always hold. A failure names its walk and every step, so that it can be repeated.
 */

const walks = 25;
const steps = 25;

/** Numbers that look random and are the same in every run. The high bits are the better ones. */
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

const schedules: Schedule[] = [
  { every: 'once' },
  { every: 'once' },
  { every: 'week', interval: 1 },
  { every: 'week', interval: 2, weekdays: [1, 4] },
  { every: 'month', interval: 1, days: [1] },
  { every: 'month', interval: 1, days: [15, 31] },
  { every: 'month', interval: 3, days: [20] },
  { every: 'year', interval: 1 },
];

/** What a series went through, as far as that says what to expect of it. */
interface Known {
  id: string;
  /** Falls due once, and always did. */
  isPureOnce: boolean;
  /** Repeats and had no other dates or end since this day, so no date after it may be missing. */
  steadySince: string | null;
  /** What was dropped by ending it, which must not come back. */
  dropped: Set<string>;
}

it.each(seeds(walks))('holds in walk %i', async (walk) => {
  const random = randomFrom(walk);
  const pick = <T>(items: readonly T[]) => items[random(items.length)] as T;
  let today = pick(['2026-03-10', '2027-01-31', '2028-02-29', '2026-12-31']);
  vi.useFakeTimers({ toFake: ['Date'] });
  const goTo = (date: string) => {
    today = date;
    vi.setSystemTime(new Date(`${date}T12:00:00`));
  };
  goTo(today);
  const { app, db } = testApp();
  const call = requester(app, '/api/recurring');
  const register = requester(app, '/api/transactions');
  const accountId = addAccount(db).id;
  const payeeName = 'Brick Parsnip Rentals';
  const payeeId = addPayee(db, payeeName).id;
  const log: string[] = [];
  const known: Known[] = [];
  const read = async () => (await call('GET', '/occurrences')).body as OccurrenceList;
  const day = () => addDays(today, random(90) - 30);

  async function check() {
    const { occurrences, horizon } = await read();
    const { series } = (await call('GET', '')).body as { series: Series[] };
    const said = log.join('\n');
    expect(horizon >= addDays(today, 390), said).toBe(true);
    for (const each of known) {
      const row = series.find(({ id }) => id === each.id);
      const own = occurrences.filter(({ seriesId }) => seriesId === each.id);
      const scheduled = own.map(({ scheduledDate }) => scheduledDate);
      expect(new Set(scheduled).size, said).toBe(scheduled.length);
      if (!row?.schedule) throw new Error(`A series is gone\n${said}`);
      if (row.schedule.every === 'once') expect(scheduled, said).toContain(row.startDate);
      if (each.isPureOnce) expect(own.length, said).toBe(1);
      for (const date of each.dropped) expect(scheduled, said).not.toContain(date);
      if (each.steadySince) {
        const { schedule, startDate, endDate } = row;
        const range = { from: addDays(each.steadySince, 1), to: horizon };
        const missing = occurrencesBetween({ schedule, startDate, endDate }, range).filter(
          // Something that was there before the last change can stand for a date near it.
          (date) => !scheduled.some((other) => daysApart(other, date) <= 10),
        );
        expect(missing, said).toEqual([]);
      }
    }
    for (const { status, transaction } of occurrences) {
      expect(status === 'paid', said).toBe(transaction !== null);
    }
  }

  async function create() {
    const schedule = pick(schedules);
    const startDate = day();
    const values = { kind: 'bill', payeeName, amount: -1000 * (1 + random(9)), accountId };
    const { body } = await call('POST', '', { ...values, schedule, startDate });
    log.push(`${today} create ${JSON.stringify(schedule)} from ${startDate}`);
    const isOnce = schedule.every === 'once';
    known.push({
      id: body.id,
      isPureOnce: isOnce,
      steadySince: isOnce ? null : today,
      dropped: new Set(),
    });
  }

  async function edit(each: Known) {
    const changes = {
      ...(random(2) && { startDate: day() }),
      ...(random(2) && { amount: -1000 * (1 + random(9)) }),
      ...(!random(3) && { schedule: pick(schedules) }),
      ...(!random(3) && { endDate: null }),
      ...(!random(4) && { excludeFromPlan: Boolean(random(2)) }),
    };
    const before = (await call('GET', `/${each.id}`)).body as Series;
    const { status, body } = await call('PATCH', `/${each.id}`, changes);
    log.push(`${today} edit ${each.id.slice(-4)} ${JSON.stringify(changes)} ${status}`);
    if (status !== 200) return expect(body.error.code, log.join('\n')).toBe('ends_first');
    const { schedule, endDate } = body as Series;
    if (schedule?.every !== 'once') each.isPureOnce = false;
    const timing = (of: Series) => JSON.stringify([of.schedule, of.startDate, of.endDate]);
    if (timing(body) !== timing(before)) {
      each.dropped.clear();
      each.steadySince = schedule?.every === 'once' || endDate ? null : today;
    }
    if (!each.isPureOnce) return;
    const [only] = (await read()).occurrences.filter(({ seriesId }) => seriesId === each.id);
    if (only?.status !== 'open') return;
    const said = log.join('\n');
    if ('startDate' in changes) expect(only.scheduledDate, said).toBe(changes.startDate);
    if ('amount' in changes && (body as Series).amount !== only.amount) {
      // The amount it had already is no change.
      expect(only.edited, said).toBe(true);
    }
  }

  async function end(each: Known) {
    const before = (await read()).occurrences;
    await call('POST', `/${each.id}/end`);
    log.push(`${today} end ${each.id.slice(-4)}`);
    const left = new Set((await read()).occurrences.map(({ id }) => id));
    const gone = before.filter(({ id, seriesId }) => seriesId === each.id && !left.has(id));
    each.dropped = new Set(gone.map(({ scheduledDate }) => scheduledDate));
    each.steadySince = null;
  }

  async function act({ id, status, scheduledDate, transaction }: Occurrence) {
    const actions = {
      open: ['pay', 'dismiss', 'change'],
      paid: ['unlink', 'delete'],
      dismissed: ['restore'],
    };
    const action = pick(actions[status]);
    log.push(`${today} ${action} ${scheduledDate}`);
    if (action === 'change') {
      const own = pick([{ dueDate: day() }, { amount: -500 }, { notes: 'x' }, { amount: null }]);
      await call('PATCH', `/occurrences/${id}`, own);
    } else if (action === 'delete') await register('DELETE', `/${transaction?.id}`);
    else {
      const body = action === 'pay' ? { date: today, amount: -1000 } : undefined;
      await call('POST', `/occurrences/${id}/${action}`, body);
    }
  }

  await create();
  for (let step = 0; step < steps; step++) {
    const each = pick(known);
    const kind = random(12);
    if (kind === 0 && known.length < 3) await create();
    else if (kind < 4) await edit(each);
    else if (kind === 4) await end(each);
    else if (kind < 7) {
      // Mostly forward. Now and then the clock is wrong for a while: a day back, or years ahead.
      const real = today;
      const days = pick([1, 1, 20, 45, 400, -1, 3650]);
      goTo(addDays(today, days));
      log.push(`${real} go to ${today}`);
      keepUp(db, today);
      if (days < 0 || days > 1000) {
        if (random(2)) await create();
        if (random(2)) await edit(each);
        await check();
        goTo(real);
        log.push(`back to ${real}`);
        keepUp(db, today);
      }
    } else if (kind === 7) {
      const date = day();
      const { id } = addTransaction(db, { accountId, payeeId, date, amount: -3000 });
      await register('PATCH', `/${id}`, { notes: 'Seen' });
      log.push(`${today} payment on ${date}`);
    } else {
      const own = (await read()).occurrences.filter(({ seriesId }) => seriesId === each.id);
      if (own.length > 0) await act(pick(own));
    }
    await check();
  }
  const linked = db.select().from(transactions).where(eq(transactions.payeeId, payeeId)).all();
  const paid = linked.flatMap(({ recurringOccurrenceId }) => recurringOccurrenceId ?? []);
  expect(new Set(paid).size, log.join('\n')).toBe(paid.length);
});
