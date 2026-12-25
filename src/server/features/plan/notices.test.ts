import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { NoticeList } from '../../../shared/notifications.ts';
import type { PlanAnswer } from '../../../shared/plan-api.ts';
import { checkNotices } from '../../lib/notices.ts';
import { addAccount, addCategory, createTestDb, requester, testApp } from '../../lib/testing.ts';

// A day in the middle of a month, whenever this runs.
const goTo = (day: string) => vi.setSystemTime(new Date(`${day}T12:00:00`));
beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'] }));
afterAll(() => void vi.useRealTimers());

let db: ReturnType<typeof createTestDb>;
let call: ReturnType<typeof requester>;
let chequing = '';
let dollars = '';
let food = '';
beforeEach(() => {
  goTo('2026-05-17');
  db = createTestDb();
  call = requester(testApp({ db }).app, '/api');
  chequing = addAccount(db).id;
  dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
  food = addCategory(db, 'Food').id;
  // The first look of a kind only learns how things are.
  checkNotices(db);
});

async function ok(method: string, path: string, json?: object) {
  const { status, body } = await call(method, path, json);
  expect([200, 201, 204], JSON.stringify(body)).toContain(status);
  return body;
}
const told = async () => {
  const { items }: NoticeList = await ok('GET', '/notifications');
  return items.filter(({ kind }) => kind === 'plan_low');
};
const titles = async () => (await told()).map(({ title }) => title);
const plansOf = async (month: string) =>
  ((await ok('GET', `/plan?month=${month}`)) as PlanAnswer).currencies;
async function expectIncome(customIncome: number | null, month = '2026-05', currency = 'CAD') {
  const plan = (await plansOf(month)).find((each) => each.currency === currency);
  const values = { currency, customIncome, version: plan?.version };
  await ok('PATCH', `/plan/months/${month}`, values);
}
const spend = (
  amount: number,
  date = '2026-05-10',
  accountId = chequing,
): Promise<{ id: string }> =>
  ok('POST', '/transactions', { accountId, date, amount: -amount, categoryId: food });

it('comes when little of the income is left, and again when more goes out than comes in', async () => {
  await expectIncome(100_000);
  await spend(89_999);
  expect(await told()).toEqual([]);
  await spend(1);
  expect(await told()).toMatchObject([
    {
      ...{ title: 'Plan running low', link: '/plan?month=2026-05&currency=CAD' },
      text: [
        { amount: 10_000, currency: 'CAD' },
        ' left up to ',
        { date: '2026-05-31' },
        ', of an income of ',
        { amount: 100_000, currency: 'CAD' },
      ],
    },
  ]);
  // Nothing left is not yet over.
  await spend(10_000);
  expect(await titles()).toEqual(['Plan running low']);
  await spend(2_500);
  expect(await titles()).toEqual(['Plan over your income', 'Plan running low']);
  expect((await told())[0]?.text[0]).toEqual({ amount: 2_500, currency: 'CAD' });
});

it('tells only the larger news when one bill passes both, and each once a month', async () => {
  await expectIncome(100_000);
  const { id } = await spend(120_000);
  expect(await titles()).toEqual(['Plan over your income']);
  await ok('DELETE', `/transactions/${id}`);
  await spend(130_000);
  checkNotices(db, { isDaily: true });
  expect(await titles()).toEqual(['Plan over your income']);
});

it('looks after a change to the plan itself', async () => {
  await expectIncome(100_000);
  const item = { categoryId: food, target: 95_000, currency: 'CAD', startMonth: '2026-05' };
  await ok('POST', '/plan/items', item);
  expect(await titles()).toEqual(['Plan running low']);
  await expectIncome(90_000);
  expect(await titles()).toEqual(['Plan over your income', 'Plan running low']);
});

it('starts afresh each month, and is told a day late when nobody looked on the first', async () => {
  await expectIncome(100_000);
  await spend(95_000);
  await expectIncome(100_000, '2026-06');
  goTo('2026-06-03');
  await spend(95_000, '2026-06-02');
  checkNotices(db, { isDaily: true });
  expect((await told()).map(({ link }) => link)).toEqual([
    '/plan?month=2026-06&currency=CAD',
    '/plan?month=2026-05&currency=CAD',
  ]);
});

it('says nothing to someone who has no income in the plan', async () => {
  await spend(50_000);
  checkNotices(db, { isDaily: true });
  await expectIncome(0);
  expect(await told()).toEqual([]);
});

it('does not tell what became so while it was switched off', async () => {
  const turn = (isOn: boolean) => ok('PATCH', '/notifications/settings/plan_low', { isOn });
  await turn(false);
  await expectIncome(100_000);
  await spend(95_000);
  await turn(true);
  checkNotices(db, { isDaily: true });
  await spend(100);
  expect(await told()).toEqual([]);
  await spend(10_000);
  expect(await titles()).toEqual(['Plan over your income']);
});

it('keeps each currency to itself, and names it when there are two', async () => {
  await expectIncome(100_000);
  await spend(1_000);
  await spend(1_000, '2026-05-10', dollars);
  await expectIncome(50_000, '2026-05', 'USD');
  await spend(48_000, '2026-05-10', dollars);
  expect(await told()).toMatchObject([
    {
      title: 'Plan running low in USD',
      link: '/plan?month=2026-05&currency=USD',
    },
  ]);
});

it('fails without failing the change to the plan', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  db.$client.exec('drop table notification_marks');
  await expectIncome(100_000);
  expect((await plansOf('2026-05'))[0]?.income.total).toBe(100_000);
  expect(logged).toHaveBeenCalledWith(
    ...['The notices of kind "plan_low" could not be checked:', expect.anything()],
  );
  logged.mockRestore();
});
