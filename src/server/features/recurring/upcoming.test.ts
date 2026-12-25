import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Occurrence, SeriesCreate, Upcoming } from '../../../shared/recurring.ts';
import { addAccount, addCategory, requester, testApp } from '../../lib/testing.ts';

/** `GET /api/recurring/upcoming`, for the card on the overview. */
let app: ReturnType<typeof testApp>['app'];
let call: ReturnType<typeof requester>;
let accountId: string;
let savings: string;

const goTo = (date: string) => vi.setSystemTime(new Date(`${date}T23:30:00`));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  goTo('2026-03-10');
  const test = testApp();
  app = test.app;
  call = requester(app, '/api/recurring');
  accountId = addAccount(test.db).id;
  savings = addAccount(test.db, { name: 'Savings', currency: 'USD' }).id;
  addCategory(test.db, 'Moves', { kind: 'transfer', systemKey: 'transfer' });
});
afterEach(() => {
  vi.useRealTimers();
});

/** Due once, unless it is told otherwise. */
async function create(name: string, startDate: string, values: Partial<SeriesCreate> = {}) {
  const { status, body } = await call('POST', '', {
    ...{ kind: 'bill', payeeName: name, amount: -1000, accountId, startDate },
    ...{ schedule: { every: 'once' }, ...values },
  });
  expect(status, JSON.stringify(body)).toBe(201);
}
const upcoming = async () => (await call('GET', '/upcoming')).body as Upcoming;
const shown = async () => (await upcoming()).first.map(({ name, dueDate }) => `${name} ${dueDate}`);

it('has what is overdue and due in 14 days, the soonest first, as the page has it', async () => {
  await create('Too late', '2026-03-25');
  await create('Last day', '2026-03-24', { accountId: savings, kind: 'income', amount: 700 });
  await create('Today', '2026-03-10', { matchMode: 'any' });
  await create('Overdue', '2026-03-09');
  const { today, count, first } = await upcoming();
  expect([today, count]).toEqual(['2026-03-10', 3]);
  expect(
    first.map((each) => [each.name, each.amount, each.currency, each.overdue, each.isEstimate]),
  ).toEqual([
    ['Overdue', -1000, 'CAD', true, false],
    ['Today', -1000, 'CAD', false, true],
    ['Last day', 700, 'USD', false, false],
  ]);
  const page: Occurrence[] = (await call('GET', '/occurrences?status=open&to=2026-03-24')).body
    .occurrences;
  expect(page.map(({ id }) => id)).toEqual(first.map(({ id }) => id));

  // What is paid or dismissed is no longer due.
  const paid = await call('POST', `/occurrences/${first[0]?.id}/pay`, {
    date: today,
    amount: -1000,
  });
  const dismissed = await call('POST', `/occurrences/${first[1]?.id}/dismiss`);
  expect([paid.status, dismissed.status]).toEqual([200, 200]);
  expect(await shown()).toEqual(['Last day 2026-03-24']);
});

it('has the first six, and counts them all', async () => {
  await create('Daily walk', '2026-03-10', { schedule: { every: 'week', interval: 1 } });
  for (const day of [11, 12, 13, 14, 15]) await create(`Bill ${day}`, `2026-03-${day}`);
  const { count, first } = await upcoming();
  expect([count, first.length]).toEqual([8, 6]);
  expect(first.at(-1)?.name).toBe('Bill 15');
});

it('keeps what was overdue when its account was closed, and nothing from that day on', async () => {
  await create('Lessons', '2026-03-09', { schedule: { every: 'week', interval: 1 } });
  goTo('2026-03-16');
  expect(await shown()).toEqual(
    ['2026-03-09', '2026-03-16', '2026-03-23', '2026-03-30'].map((date) => `Lessons ${date}`),
  );
  const { status } = await requester(app, '/api/accounts')('PATCH', `/${accountId}`, {
    closed: true,
  });
  expect(status).toBe(200);
  expect(await shown()).toEqual(['Lessons 2026-03-09']);
});
