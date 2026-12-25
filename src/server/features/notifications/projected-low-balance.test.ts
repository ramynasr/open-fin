import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { accounts } from '../../../db/schema/index.ts';
import type { Projection } from '../../../shared/calendar.ts';
import { addDays, today } from '../../../shared/dates.ts';
import type { NoticeList, NoticeSettings } from '../../../shared/notifications.ts';
import type { SeriesCreate } from '../../../shared/recurring.ts';
import { setOpeningBalance } from '../../lib/anchors.ts';
import { checkNotices } from '../../lib/notices.ts';
import { addAccount, requester, testApp } from '../../lib/testing.ts';

const on = today();
const inDays = (days: number) => addDays(on, days);
let db: Db;
let call: ReturnType<typeof requester>;
let accountId: string;

beforeEach(() => {
  const made = testApp();
  db = made.db;
  call = requester(made.app, '/api');
  accountId = opened({ name: 'Everyday' }, 1_000_00);
  checkNotices(db);
});

function opened(values: Parameters<typeof addAccount>[1], balance: number) {
  const { id } = addAccount(db, values);
  setOpeningBalance(db, id, inDays(-30), balance);
  return id;
}
const all = async () => ((await call('GET', '/notifications')).body as NoticeList).items;
const told = async (kind = 'projected_low_balance') =>
  (await all()).filter((notice) => notice.kind === kind);
/** The daily look, some days later. */
const look = (days = 0) =>
  checkNotices(db, { isDaily: true, now: new Date(`${inDays(days)}T09:00:00`) });
async function expectOnce(amount: number, days: number, more: Partial<SeriesCreate> = {}) {
  const { status, body } = await call('POST', '/recurring', {
    ...{ kind: amount < 0 ? 'bill' : 'income', payeeName: 'Loon Hydro', amount, accountId },
    ...{ schedule: { every: 'once' }, startDate: inDays(days), ...more },
  });
  expect(status, JSON.stringify(body)).toBe(201);
  const { occurrences } = (await call('GET', '/recurring/occurrences?status=open')).body;
  return occurrences.find((each: { seriesId: string }) => each.seriesId === body.id).id as string;
}
const enter = async (amount: number, more: object = {}) => {
  const values = { accountId, date: on, amount, payeeName: 'Loon Shop', ...more };
  const { status, body } = await call('POST', '/transactions', values);
  expect(status, JSON.stringify(body)).toBe(201);
  return body.id as string;
};
async function setKind(kind: string, change: object) {
  const { kinds } = (await call('GET', '/notifications/settings')).body as NoticeSettings;
  const { version } = kinds.find(({ id }) => id === kind) ?? {};
  const { status, body } = await call('PATCH', `/notifications/settings/${kind}`, {
    version,
    ...change,
  });
  expect(status, JSON.stringify(body)).toBe(200);
}
const money = (amount: number, currency = 'CAD') => ({ amount, currency });

it('tells the day and the lowest amount, as the calendar has them, and only once', async () => {
  await expectOnce(-950_00, 5);
  await expectOnce(-30_00, 9, { payeeName: 'Tin Mitten' });
  await expectOnce(700_00, 11);
  look();
  const [notice, ...others] = await told();
  expect(others).toEqual([]);
  expect(notice).toMatchObject({
    title: 'Low balance ahead: Everyday',
    text: [
      ...[money(20_00), ' expected on ', { date: inDays(9) }],
      ...[', and below ', money(100_00), ' from ', { date: inDays(5) }],
    ],
  });
  const link = new URL(notice?.link ?? '', 'http://app.invalid');
  expect(link.pathname).toBe('/calendar');
  const { currencies } = (await call('GET', `/calendar/projection${link.search}`))
    .body as Projection;
  expect(currencies[0]?.accounts).toMatchObject([
    { id: accountId, lowest: { date: inDays(9), balance: 20_00 } },
  ]);

  look();
  look(1);
  look(2);
  await enter(-1_00);
  expect(await told()).toHaveLength(1);
  expect(await told('low_balance')).toEqual([]);
});

it('says it shorter when the first day is the lowest', async () => {
  await expectOnce(-1_020_00, 3);
  look();
  expect((await told())[0]?.text).toEqual([
    ...[money(-20_00), ' expected on ', { date: inDays(3) }],
    ...[', which is below ', money(100_00)],
  ]);
});

it('looks as far ahead as it is set, the last day included', async () => {
  await expectOnce(-950_00, 15);
  look();
  expect(await told()).toEqual([]);
  await setKind('projected_low_balance', { settings: { days: 15 } });
  expect(await told()).toHaveLength(1);
});

it('hears of it with the next change to a transaction, whatever is still to come', async () => {
  const other = opened({ name: 'Rainy days' }, 2_000_00);
  look();
  await expectOnce(-950_00, 4, { kind: 'transfer', toAccountId: other });
  await enter(-1_00);
  expect((await told()).map(({ title }) => title)).toEqual(['Low balance ahead: Everyday']);
  // One that was entered ahead counts as well.
  await enter(-1_950_00, { accountId: other, date: inDays(1) });
  expect((await told())[0]?.title).toBe('Low balance ahead: Rainy days');
});

it('tells it again after it recovered', async () => {
  await expectOnce(-950_00, 5);
  look();
  const id = await enter(500_00);
  expect(await told()).toHaveLength(1);
  await call('DELETE', `/transactions/${id}`);
  expect(await told()).toHaveLength(2);
});

it('leaves an account that is low already to the other kind', async () => {
  const bill = await expectOnce(-950_00, 5);
  await enter(-920_00);
  expect(await told('low_balance')).toHaveLength(1);
  look();
  expect(await told()).toEqual([]);
  // Paid back, and the bill would take it below once more: that is news.
  await enter(900_00);
  expect(await told()).toHaveLength(1);
  await call('POST', `/recurring/occurrences/${bill}/pay`, { date: on, amount: -950_00 });
  expect(await told('low_balance')).toHaveLength(2);
  expect(await told()).toHaveLength(1);
});

it('says nothing of what was so already, nor during a pause', async () => {
  const other = opened({ name: 'New' }, 300_00);
  await expectOnce(-250_00, 5, { accountId: other });
  look();
  expect(await told()).toEqual([]);

  await call('PATCH', '/notifications/settings', { isPaused: true });
  await expectOnce(-950_00, 5);
  look();
  await call('PATCH', '/notifications/settings', { isPaused: false });
  look();
  expect(await told()).toEqual([]);
});

it('goes by the amounts and accounts of the other kind, and follows them at once', async () => {
  const dollars = opened({ name: 'Dollars', currency: 'USD' }, 1_000_00);
  look();
  await setKind('low_balance', {
    settings: { amounts: { CAD: 0, USD: 600_00 }, accountIds: [accountId] },
  });
  await expectOnce(-950_00, 5);
  await expectOnce(-450_00, 5, { accountId: dollars });
  look();
  expect(await told()).toEqual([]);
  await setKind('low_balance', { settings: { accountIds: null } });
  // Nothing takes the other one below zero.
  expect((await told()).map(({ text }) => text.at(-1))).toEqual([money(600_00, 'USD')]);
  await setKind('low_balance', { settings: { amounts: { CAD: 50_01, USD: 600_00 } } });
  expect((await told()).map(({ text }) => text.at(-1))).toEqual([
    money(50_01),
    money(600_00, 'USD'),
  ]);
  expect(await told('low_balance')).toEqual([]);
});

it('says nothing of an account that is closed, without records, or not money of the owner', async () => {
  const closed = opened({ name: 'Closed' }, 1_000_00);
  const card = opened({ name: 'Card', type: 'credit_card' }, 1_000_00);
  const empty = addAccount(db, { name: 'Empty' }).id;
  look();
  for (const id of [closed, card, empty]) await expectOnce(-950_00, 5, { accountId: id });
  const closedAt = `${on}T12:00:00.000Z`;
  db.update(accounts).set({ closedAt }).where(eq(accounts.id, closed)).run();
  look();
  expect(await told()).toEqual([]);
  await expectOnce(-950_00, 5, { payeeName: 'Tin Mitten' });
  await call('DELETE', `/accounts/${accountId}`, { name: 'Everyday' });
  look();
  expect(await told()).toEqual([]);
});

it('is off when the owner turns it off', async () => {
  await setKind('projected_low_balance', { isOn: false });
  await expectOnce(-950_00, 5);
  look();
  expect(await told()).toEqual([]);
});
