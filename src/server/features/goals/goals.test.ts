import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, AccountDetail, AccountList } from '../../../shared/accounts.ts';
import { today } from '../../../shared/dates.ts';
import type { EntryCreate, Goal, GoalCreate, GoalDetail, GoalList } from '../../../shared/goals.ts';
import { newId } from '../../../shared/ids.ts';
import { setOpeningBalance } from '../../lib/anchors.ts';
import { goalsInPlan } from '../../lib/goals.ts';
import { accountBalance } from '../../lib/ledger.ts';
import {
  addAccount,
  addPayee,
  addTransaction,
  createTestDb,
  requester,
  testApp,
} from '../../lib/testing.ts';

// A day in the middle of a month, whenever this runs.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-05-17T12:00:00') });
  expect(today()).toBe('2026-05-17');
});
afterAll(() => void vi.useRealTimers());

let db = createTestDb();
let { app } = testApp({ db });
let call = requester(app, '/api/goals');
let savings = '';
let chequing = '';
let dollars = '';
beforeEach(() => {
  db = createTestDb();
  ({ app } = testApp({ db }));
  call = requester(app, '/api/goals');
  savings = addAccount(db, { name: 'Savings', type: 'savings' }).id;
  chequing = addAccount(db, { name: 'Chequing' }).id;
  dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
  for (const id of [savings, chequing, dollars]) setOpeningBalance(db, id, '2026-01-01', 100_000);
});

const bike = (): GoalCreate => ({
  ...{ name: 'Bike', targetAmount: 60_000, startDate: '2026-05-01', targetDate: '2026-07-20' },
  ...{ accountId: savings, contributionMode: 'auto', monthlyAmount: null },
  ...{ includeInPlan: true, notes: null, opening: [] },
});
async function make(values: Partial<GoalCreate> = {}): Promise<Goal> {
  const { status, body } = await call('POST', '', { ...bike(), ...values });
  expect(status, JSON.stringify(body)).toBe(201);
  return body;
}
const enter = (goalId: string, values: Partial<EntryCreate> = {}) =>
  call('POST', `/${goalId}/entries`, {
    ...{ kind: 'contribute', accountId: savings, date: today(), amount: 10_000, ...values },
  });
async function added(goalId: string, values: Partial<EntryCreate> = {}): Promise<GoalDetail> {
  const { status, body } = await enter(goalId, values);
  expect(status, JSON.stringify(body)).toBe(201);
  return body;
}
const read = async (id: string) => (await call('GET', `/${id}`)).body as GoalDetail;
const refusal = ({ status, body }: Awaited<ReturnType<typeof call>>) => [status, body?.error?.code];

/** What is free in an account, by SQL of its own next to the balance. */
function freeIn(id: string) {
  const { held } = db.$client
    .prepare(
      `select coalesce(sum(case when kind in ('opening', 'contribute') then amount else -amount end), 0)
       as held from goal_entries where account_id = ?`,
    )
    .get(id) as { held: number };
  return (accountBalance(db, id, today()) ?? 0) - held;
}
async function readAccount(id: string): Promise<Account> {
  const response = await app.request(`/api/accounts/${id}`);
  return ((await response.json()) as AccountDetail).account;
}

describe('from start to finish', () => {
  it('sets money aside, takes it out again, and is completed', async () => {
    const goal = await make({ opening: [{ accountId: savings, amount: 15_000 }] });
    expect(goal).toMatchObject({
      ...{ name: 'Bike', currency: 'CAD', status: 'active', saved: 15_000, left: 45_000 },
      // 450.00 over May, June and July.
      thisMonth: { due: 15_000, contributed: 0, released: 0, counted: 15_000 },
      ...{ pace: { state: 'on-track', months: 0 }, finish: '2026-07' },
      accounts: [
        { accountId: savings, setAside: 15_000, balance: 100_000, available: freeIn(savings) },
      ],
    });

    const more = await added(goal.id, { amount: 45_000, notes: ' From the bonus ' });
    expect(more.goal).toMatchObject({ saved: 60_000, left: 0, pace: { state: 'reached' } });
    expect(more.entries.map(({ kind, amount, notes }) => [kind, amount, notes])).toEqual([
      ['contribute', 45_000, 'From the bonus'],
      ['opening', 15_000, null],
    ]);
    expect(await readAccount(savings)).toMatchObject({
      ...{ balance: 100_000, setAside: 60_000, available: 40_000, goals: ['Bike'] },
    });
    expect(freeIn(savings)).toBe(40_000);

    const spent = await added(goal.id, { kind: 'withdraw_spent', amount: 50_000 });
    expect(spent.goal).toMatchObject({ saved: 60_000, spent: 50_000, setAside: 10_000 });
    const released = await added(goal.id, { kind: 'withdraw_released', amount: 4_000 });
    expect(released.goal).toMatchObject({ saved: 56_000, spent: 50_000, setAside: 6_000 });
    expect(released.goal.accounts[0]?.available).toBe(freeIn(savings));

    const done = await call('PATCH', `/${goal.id}`, { status: 'completed' });
    expect(done.body).toMatchObject({ status: 'completed', endedOn: '2026-05-17', pace: null });
    // Its money is still there, so it stays set aside until it is taken out.
    expect(freeIn(savings)).toBe(94_000);
    expect(refusal(await enter(goal.id))).toEqual([422, 'not_active']);
    const early = await call('PATCH', `/${goal.id}`, { status: 'archived' });
    expect([...refusal(early), early.body.error.message]).toEqual([
      ...[422, 'set_aside', '$60.00 is still set aside for this goal. Withdraw it first.'],
    ]);
    await added(goal.id, { kind: 'withdraw_released', amount: 6_000 });
    expect((await call('PATCH', `/${goal.id}`, { status: 'archived' })).body).toMatchObject({
      ...{ status: 'archived', endedOn: '2026-05-17' },
    });
    expect(refusal(await enter(goal.id, { kind: 'withdraw_spent' }))).toEqual([422, 'not_active']);
    const reopened = await call('PATCH', `/${goal.id}`, { status: 'active' });
    expect(reopened.body).toMatchObject({ status: 'active', endedOn: null });
  });

  it('moves no money: there are no transactions, and balances stay', async () => {
    const { id } = await make({ opening: [{ accountId: chequing, amount: 1 }] });
    await added(id);
    await added(id, { kind: 'withdraw_spent', amount: 500 });
    expect(db.$client.prepare('select count(*) as n from transactions').get()).toEqual({ n: 0 });
    expect(accountBalance(db, savings, today())).toBe(100_000);
  });
});

describe('several accounts', () => {
  it('keeps apart what is set aside in each, and adds up all goals in one', async () => {
    const first = await make({
      opening: [
        { accountId: savings, amount: 20_000 },
        { accountId: chequing, amount: 5_000 },
      ],
    });
    const second = await make({ name: 'Canoe' });
    await added(second.id, { amount: 30_000 });
    const { goal } = await read(first.id);
    expect(goal.accounts).toEqual([
      { accountId: savings, setAside: 20_000, balance: 100_000, available: 50_000 },
      { accountId: chequing, setAside: 5_000, balance: 100_000, available: 95_000 },
    ]);
    const response = await app.request('/api/accounts');
    const { groups } = (await response.json()) as AccountList;
    expect(
      groups[0]?.accounts.map(({ name, available, goals }) => [name, available, goals]),
    ).toEqual([
      ['Chequing', freeIn(chequing), ['Bike']],
      ['Dollars', freeIn(dollars), []],
      ['Savings', freeIn(savings), ['Bike', 'Canoe']],
    ]);
    // Taken from where it is not.
    const wrong = await enter(first.id, {
      ...{ kind: 'withdraw_spent', accountId: chequing, amount: 5_001 },
    });
    expect(refusal(wrong)).toEqual([422, 'not_set_aside']);
  });

  it('never sets aside more than an account holds, whatever the way', async () => {
    const goal = await make();
    const canoe = await make({ name: 'Canoe', opening: [{ accountId: savings, amount: 70_000 }] });
    const over = await enter(goal.id, { amount: 30_001 });
    expect([...refusal(over), over.body.error.message]).toEqual([
      ...[422, 'not_enough', 'Savings has $300.00 that is not set aside yet'],
    ]);
    const { entries } = await added(goal.id, { amount: 30_000 });
    const path = `/${goal.id}/entries/${entries[0]?.id}`;
    expect(refusal(await call('PATCH', path, { amount: 30_001 }))).toEqual([422, 'not_enough']);
    const out = await added(canoe.id, { kind: 'withdraw_released', amount: 1_000 });
    await call('PATCH', path, { amount: 31_000 });
    // Without that withdrawal, its thousand would be set aside once more.
    const undo = await call('DELETE', `/${canoe.id}/entries/${out.entries[0]?.id}`);
    expect(refusal(undo)).toEqual([422, 'not_enough']);
    const opening = [{ accountId: savings, amount: 1 }];
    const refused = await call('POST', '', { ...bike(), name: 'Tent', opening });
    expect(refusal(refused)).toEqual([422, 'not_enough']);
    const { goals } = (await call('GET', '')).body as GoalList;
    expect(goals.map(({ name }) => name)).toEqual(['Bike', 'Canoe']);
    expect(freeIn(savings)).toBe(0);
  });

  it('shows it when the balance falls below what is set aside, and changes no entry', async () => {
    const goal = await make({ opening: [{ accountId: savings, amount: 80_000 }] });
    addTransaction(db, { accountId: savings, amount: -50_000, date: '2026-05-16' });
    const { goal: short, entries } = await read(goal.id);
    expect(short).toMatchObject({ setAside: 80_000, saved: 80_000 });
    expect(short.accounts[0]).toMatchObject({ balance: 50_000, available: -30_000 });
    expect(await readAccount(savings)).toMatchObject({ setAside: 80_000, available: -30_000 });
    // Nothing more goes in, but taking out, also in part, and all other changes still work.
    const more = await enter(goal.id, { amount: 1 });
    expect(more.body.error.message).toBe('Savings has $0.00 that is not set aside yet');
    await added(goal.id, { kind: 'withdraw_released', amount: 10_000 });
    const path = `/${goal.id}/entries/${entries[0]?.id}`;
    expect((await call('PATCH', path, { notes: 'Checked' })).status).toBe(200);
    expect((await call('PATCH', `/${goal.id}`, { name: 'Bicycle' })).status).toBe(200);
  });
});

describe('one currency', () => {
  it('is that of the account, and no other account can fund the goal', async () => {
    const goal = await make({ accountId: dollars });
    expect(goal.currency).toBe('USD');
    expect(refusal(await enter(goal.id))).toEqual([422, 'other_currency']);
    const mixed = [
      { accountId: dollars, amount: 1 },
      { accountId: savings, amount: 1 },
    ];
    const answers = [
      await call('POST', '', { ...bike(), accountId: dollars, opening: mixed }),
      await call('PATCH', `/${goal.id}`, { accountId: savings }),
    ];
    expect(answers.map(refusal)).toEqual([
      [422, 'other_currency'],
      [422, 'other_currency'],
    ]);
  });

  it('holds for the account as well, which also stays one with money in it', async () => {
    await make();
    const accounts = requester(app, '/api/accounts');
    for (const change of [{ currency: 'USD' }, { type: 'loan' }]) {
      const answer = await accounts('PATCH', `/${savings}`, change);
      expect(refusal(answer)).toEqual([422, 'used_by_goals']);
      expect(answer.body.error.message).toContain('Savings is used by Bike');
    }
    const same = await accounts('PATCH', `/${savings}`, { currency: 'CAD', type: 'chequing' });
    expect(same.status).toBe(200);
    expect((await accounts('PATCH', `/${chequing}`, { currency: 'USD' })).status).toBe(200);
  });
});

describe('what an entry can be', () => {
  it('refuses debts, closed accounts, days to come and days before the goal', async () => {
    const goal = await make();
    const card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
    const closed = addAccount(db, { name: 'Old', closedAt: '2026-01-01T00:00:00Z' }).id;
    const answers = [
      await enter(goal.id, { accountId: card }),
      await enter(goal.id, { accountId: closed }),
      await enter(goal.id, { accountId: newId() }),
      await enter(goal.id, { date: '2026-05-18' }),
      await enter(goal.id, { date: '2026-04-30' }),
      await enter(newId()),
      await enter(goal.id, { amount: 0 }),
      await call('POST', '', { ...bike(), accountId: card }),
    ];
    expect(answers.map(refusal)).toEqual([
      ...[
        [422, 'not_cash'],
        [422, 'closed_account'],
        [422, 'no_account'],
        [422, 'future_date'],
      ],
      ...[
        [422, 'before_start'],
        [404, 'not_found'],
        [400, 'validation'],
        [422, 'not_cash'],
      ],
    ]);
  });

  it('changes and goes, unless less than nothing would have been set aside on some day', async () => {
    const goal = await make();
    await added(goal.id, { date: '2026-05-05' });
    const { entries } = await added(goal.id, { kind: 'withdraw_spent', date: '2026-05-06' });
    const [out, put] = entries.map(({ id }) => `/${goal.id}/entries/${id}`) as [string, string];
    const answers = [
      await call('PATCH', out, { date: '2026-05-04' }),
      await call('PATCH', put, { amount: 9_999 }),
      await call('PATCH', put, { accountId: chequing }),
      await call('DELETE', put),
      await call('PATCH', `/${goal.id}`, { startDate: '2026-05-06' }),
    ];
    expect(answers.map(refusal)).toEqual([
      ...Array(4).fill([422, 'not_set_aside']),
      [422, 'before_start'],
    ]);
    const moved = await call('PATCH', put, { amount: 25_000, date: '2026-05-06' });
    expect(moved.body.goal).toMatchObject({ saved: 25_000, spent: 10_000, setAside: 15_000 });
    expect((await call('DELETE', out)).status).toBe(200);
    expect((await call('DELETE', put)).body.goal).toMatchObject({ saved: 0, setAside: 0 });
    expect(refusal(await call('DELETE', put))).toEqual([404, 'not_found']);
  });
});

describe('changing a goal', () => {
  it('checks what fits together against what is stored', async () => {
    const goal = await make();
    const change = (json: object) => call('PATCH', `/${goal.id}`, json);
    const missing = await change({ targetDate: null });
    expect(refusal(missing)).toEqual([422, 'terms']);
    expect(missing.body.error.details).toEqual({ field: 'targetDate' });
    expect(refusal(await change({ contributionMode: 'manual' }))).toEqual([422, 'terms']);
    expect(refusal(await change({ startDate: '2026-05-18' }))).toEqual([422, 'future_date']);
    const manual = { contributionMode: 'manual', monthlyAmount: 6_000, targetDate: null };
    const { body } = await change(manual);
    // 600.00 at 60.00 a month: May to February.
    expect(body).toMatchObject({ ...manual, pace: null, finish: '2027-02' });
    expect(body.thisMonth.due).toBe(6_000);
  });

  it('deletes it with its entries, which frees the money', async () => {
    const goal = await make({ opening: [{ accountId: savings, amount: 40_000 }] });
    expect((await call('DELETE', `/${goal.id}`)).status).toBe(204);
    expect((await readAccount(savings)).available).toBe(100_000);
    expect(refusal(await call('GET', `/${goal.id}`))).toEqual([404, 'not_found']);
    expect(refusal(await call('DELETE', `/${goal.id}`))).toEqual([404, 'not_found']);
  });
});

describe('what else is deleted', () => {
  it('names a linked transaction, and keeps the entry without it', async () => {
    const goal = await make();
    const transactions = requester(app, '/api/transactions');
    const payeeId = addPayee(db, 'Tin Bell Cycles').id;
    const purchase = { accountId: chequing, amount: -8_000, date: '2026-05-10', payeeId };
    const { id } = addTransaction(db, purchase);
    await added(goal.id);
    const linked = await added(goal.id, {
      ...{ kind: 'withdraw_spent', amount: 7_500, transactionId: id },
    });
    const transaction = { id, date: '2026-05-10', amount: -8_000, payee: 'Tin Bell Cycles' };
    expect(linked.entries.find(({ kind }) => kind !== 'contribute')).toMatchObject({
      ...{ amount: 7_500, transaction },
    });

    await transactions('DELETE', `/${id}`);
    const without = await read(goal.id);
    const entry = without.entries.find(({ kind }) => kind === 'withdraw_spent');
    expect(entry).toMatchObject({ amount: 7_500, transaction: null });
    expect(without.goal.spent).toBe(7_500);
    // Another change leaves the link in place, and the transaction can come back.
    await call('PATCH', `/${goal.id}/entries/${entry?.id}`, { notes: 'Bell too' });
    expect(refusal(await enter(goal.id, { transactionId: id }))).toEqual([422, 'no_transaction']);
    await transactions('POST', `/${id}/restore`);
    expect((await read(goal.id)).entries.some((row) => row.transaction?.id === id)).toBe(true);

    // Gone for good along with its account, which the goal has nothing in.
    await requester(app, '/api/accounts')('DELETE', `/${chequing}`, { name: 'Chequing' });
    const after = await read(goal.id);
    expect(after.goal).toMatchObject({ spent: 7_500, saved: 10_000 });
    expect(after.entries.every((row) => row.transaction === null)).toBe(true);
  });

  it('refuses a link to a transaction in another currency', async () => {
    const goal = await make();
    const { id } = addTransaction(db, { accountId: dollars, amount: 500 });
    expect(refusal(await enter(goal.id, { transactionId: id }))).toEqual([422, 'other_currency']);
  });

  it('loses what was set aside in an account that is deleted, and stays', async () => {
    const goal = await make({
      opening: [
        { accountId: savings, amount: 20_000 },
        { accountId: chequing, amount: 5_000 },
      ],
    });
    await requester(app, '/api/accounts')('DELETE', `/${savings}`, { name: 'Savings' });
    const { goal: left, entries } = await read(goal.id);
    expect(left).toMatchObject({ accountId: null, currency: 'CAD', saved: 5_000 });
    expect(entries.map(({ accountId }) => accountId)).toEqual([chequing]);
    expect((await call('PATCH', `/${goal.id}`, { name: 'Bicycle' })).status).toBe(200);
    expect((await call('PATCH', `/${goal.id}`, { accountId: chequing })).status).toBe(200);
  });
});

it('tells the plan what each included goal takes in a month', async () => {
  const goal = await make();
  await make({ name: 'Left out', includeInPlan: false });
  await make({ name: 'Dollars', accountId: dollars });
  await added(goal.id, { amount: 26_000 });
  const plan = (month: string) =>
    goalsInPlan(db, month, today()).map(({ name, currency, due, counted }) => [
      ...[name, currency, due, counted],
    ]);
  expect(plan('2026-04')).toEqual([]);
  expect(plan('2026-05')).toEqual([
    ['Bike', 'CAD', 20_000, 26_000],
    ['Dollars', 'USD', 20_000, 20_000],
  ]);
  expect(plan('2026-07')).toEqual([
    ['Bike', 'CAD', 17_000, 17_000],
    ['Dollars', 'USD', 20_000, 20_000],
  ]);
  expect(plan('2026-08')).toEqual([]);
});
