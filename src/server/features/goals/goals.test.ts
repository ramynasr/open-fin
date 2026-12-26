import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { transactions } from '../../../db/schema/index.ts';
import type { Account, AccountDetail, AccountList } from '../../../shared/accounts.ts';
import { today } from '../../../shared/dates.ts';
import type { EntryCreate, Goal, GoalCreate, GoalDetail, GoalList } from '../../../shared/goals.ts';
import { newId } from '../../../shared/ids.ts';
import type { NoticeList } from '../../../shared/notifications.ts';
import { setOpeningBalance } from '../../lib/anchors.ts';
import { goalsInPlan } from '../../lib/goals.ts';
import { accountBalance } from '../../lib/ledger.ts';
import { checkNotices } from '../../lib/notices.ts';
import {
  addAccount,
  addCategory,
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
    expect(wrong.body.error.message).toMatch(/^On [A-Z][a-z]{2} \d+, \d{4} this goal has less/);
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

  it('lets go of an account that is only the usual one, once another or none is chosen', async () => {
    const goal = await make();
    const accounts = requester(app, '/api/accounts');
    const without = await call('PATCH', `/${goal.id}`, { accountId: null });
    expect(without.body).toMatchObject({ accountId: null, currency: 'CAD', accounts: [] });
    expect((await accounts('PATCH', `/${savings}`, { currency: 'USD' })).status).toBe(200);
    expect(refusal(await enter(goal.id))).toEqual([422, 'other_currency']);
    await added(goal.id, { accountId: chequing });
    const create = { ...bike(), accountId: null };
    expect(refusal(await call('POST', '', create))).toEqual([400, 'validation']);
  });

  it('lets an archived goal block nothing, and puts nothing back into an account that changed', async () => {
    const goal = await make({ opening: [{ accountId: savings, amount: 10_000 }] });
    const { entries } = await added(goal.id, { kind: 'withdraw_spent' });
    await call('PATCH', `/${goal.id}`, { status: 'archived' });
    const accounts = requester(app, '/api/accounts');
    expect((await accounts('PATCH', `/${savings}`, { currency: 'USD' })).status).toBe(200);
    expect((await read(goal.id)).goal).toMatchObject({
      ...{ accountId: null, currency: 'CAD', saved: 10_000, accounts: [] },
    });
    expect((await call('PATCH', `/${goal.id}`, { status: 'active' })).status).toBe(200);
    const [out] = entries.map(({ id }) => `/${goal.id}/entries/${id}`) as [string];
    expect(refusal(await call('DELETE', out))).toEqual([422, 'other_currency']);
    expect(refusal(await call('PATCH', out, { amount: 1 }))).toEqual([422, 'other_currency']);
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

describe('what goes in and what comes out', () => {
  const close = (id: string) =>
    requester(app, '/api/accounts')('PATCH', `/${id}`, { closed: true });

  it('takes money out of a closed account, and puts none in', async () => {
    const goal = await make({ opening: [{ accountId: savings, amount: 10_000 }] });
    await close(savings);
    expect(refusal(await enter(goal.id, { amount: 1 }))).toEqual([422, 'closed_account']);
    await added(goal.id, { kind: 'withdraw_spent', amount: 4_000 });
    const { goal: empty } = await added(goal.id, { kind: 'withdraw_released', amount: 6_000 });
    expect(empty).toMatchObject({ saved: 4_000, setAside: 0 });
    expect((await call('PATCH', `/${goal.id}`, { status: 'archived' })).status).toBe(200);
  });

  it('takes nothing out of an account that is unknown or in another currency', async () => {
    const goal = await make({ opening: [{ accountId: savings, amount: 10_000 }] });
    const { entries } = await added(goal.id, { kind: 'withdraw_spent' });
    const out = `/${goal.id}/entries/${entries.find(({ kind }) => kind !== 'opening')?.id}`;
    for (const [accountId, code] of [
      [newId(), 'no_account'],
      [dollars, 'other_currency'],
    ]) {
      const added = await enter(goal.id, { kind: 'withdraw_spent', accountId });
      expect([added, await call('PATCH', out, { accountId })].map(refusal)).toEqual([
        ...[
          [422, code],
          [422, code],
        ],
      ]);
    }
  });

  it('holds an edit to what a new entry of the same amount could do', async () => {
    const goal = await make({ opening: [{ accountId: savings, amount: 10_000 }] });
    const { entries } = await added(goal.id, { amount: 10_000 });
    const [put, opening] = entries.map(({ id }) => `/${goal.id}/entries/${id}`) as [string, string];
    const old = addAccount(db, { name: 'Old', closedAt: '2026-01-01T00:00:00Z' }).id;
    setOpeningBalance(db, old, '2026-01-01', 100_000);
    expect(refusal(await call('PATCH', put, { accountId: old }))).toEqual([422, 'closed_account']);

    await close(savings);
    for (const path of [put, opening]) {
      expect(refusal(await call('PATCH', path, { amount: 30_000 }))).toEqual([
        ...[422, 'closed_account'],
      ]);
    }
    expect((await call('PATCH', put, { amount: 9_000, notes: 'Less' })).status).toBe(200);
    await requester(app, '/api/accounts')('PATCH', `/${savings}`, { closed: false });

    await call('PATCH', `/${goal.id}`, { status: 'completed' });
    for (const change of [{ amount: 40_000 }, { accountId: chequing }]) {
      expect(refusal(await call('PATCH', put, change))).toEqual([422, 'not_active']);
    }
    expect((await call('PATCH', put, { amount: 8_000, date: '2026-05-16' })).status).toBe(200);
    expect((await read(goal.id)).goal.saved).toBe(18_000);
  });

  describe.each(['closed account', 'completed goal'])('a withdrawal and a %s', (state) => {
    it.each(['withdraw_spent', 'withdraw_released'] as const)(
      'is not undone, not even in part, but can be more or of the other kind: %s',
      async (kind) => {
        const goal = await make({ opening: [{ accountId: savings, amount: 50_000 }] });
        // So that moving the withdrawal there would be fine for the other account.
        await added(goal.id, { accountId: chequing, amount: 45_000 });
        const { entries } = await added(goal.id, { kind, amount: 40_000 });
        const out = `/${goal.id}/entries/${entries.find((entry) => entry.kind === kind)?.id}`;
        const reopen = async (isOpen: boolean) => {
          const { status } =
            state === 'closed account'
              ? await requester(app, '/api/accounts')('PATCH', `/${savings}`, { closed: !isOpen })
              : await call('PATCH', `/${goal.id}`, { status: isOpen ? 'active' : 'completed' });
          expect(status).toBe(200);
        };
        await reopen(false);
        const stored = await read(goal.id);

        const refused =
          state === 'closed account'
            ? ['closed_account', 'Savings is closed. Reopen the account to set money aside in it.']
            : ['not_active', 'This goal is completed. Reopen the goal to set more aside.'];
        const undo = {
          lower: () => call('PATCH', out, { amount: 10_000 }),
          delete: () => call('DELETE', out),
          move: () => call('PATCH', out, { accountId: chequing }),
        };
        for (const [name, request] of Object.entries(undo)) {
          const { status, body } = await request();
          expect([status, body.error?.code, body.error?.message], name).toEqual([422, ...refused]);
          expect(await read(goal.id), name).toEqual(stored);
        }

        const setAside = async () => (await read(goal.id)).goal.setAside;
        expect((await call('PATCH', out, { amount: 45_000 })).status).toBe(200);
        expect(await setAside()).toBe(50_000);
        const other = kind === 'withdraw_spent' ? 'withdraw_released' : 'withdraw_spent';
        expect((await call('PATCH', out, { kind: other, notes: 'Other' })).status).toBe(200);
        expect(await setAside()).toBe(50_000);

        await reopen(true);
        expect((await call('PATCH', out, { amount: 10_000 })).status).toBe(200);
        expect(await setAside()).toBe(85_000);
        expect((await call('DELETE', out)).status).toBe(200);
      },
    );
  });

  it('can say later that a withdrawal was for the goal, or that it was not', async () => {
    const goal = await make({ targetAmount: 100_000 });
    await added(goal.id, { amount: 100_000 });
    const taken = await added(goal.id, { kind: 'withdraw_released', amount: 100_000 });
    expect(taken.goal).toMatchObject({ saved: 0, spent: 0, setAside: 0 });
    const [out, put] = taken.entries
      .toSorted((a, b) => b.kind.localeCompare(a.kind))
      .map(({ id }) => `/${goal.id}/entries/${id}`) as [string, string];
    // The money has left the account by now.
    addTransaction(db, { accountId: savings, amount: -100_000, date: today() });
    const spent = await call('PATCH', out, { kind: 'withdraw_spent' });
    expect(spent.body.goal).toMatchObject({ saved: 100_000, spent: 100_000, setAside: 0 });
    const back = await call('PATCH', out, { kind: 'withdraw_released' });
    expect(back.body.goal).toMatchObject({ saved: 0, spent: 0, setAside: 0 });
    // What went in stays what it is, and so does what came out.
    const answers = [
      await call('PATCH', put, { kind: 'withdraw_spent' }),
      await call('PATCH', out, { kind: 'contribute' }),
      await call('PATCH', put, { kind: 'opening' }),
    ];
    expect(answers.map(refusal)).toEqual(Array(3).fill([422, 'other_kind']));
    expect((await call('PATCH', put, { kind: 'contribute', notes: 'Same' })).status).toBe(200);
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

  it('moves what was there already along with the first day', async () => {
    const goal = await make({ opening: [{ accountId: savings, amount: 15_000 }] });
    const { entries } = await added(goal.id, { date: '2026-05-10' });
    const move = (startDate: string) => call('PATCH', `/${goal.id}`, { startDate });
    const opened = async () =>
      (await read(goal.id)).entries.find(({ kind }) => kind === 'opening')?.date;
    // 450.00 over March to July, as if it had been so from the start.
    expect((await move('2026-03-20')).body).toMatchObject({ saved: 25_000 });
    expect(await opened()).toBe('2026-03-20');
    expect((await move('2026-05-10')).body.thisMonth.due).toBe(15_000);
    expect(await opened()).toBe('2026-05-10');
    const late = await move('2026-05-11');
    expect([...refusal(late), late.body.error.message]).toEqual([
      ...[422, 'before_start'],
      'This goal has an entry on May 10, 2026. Choose that day or an earlier one.',
    ]);
    const path = `/${goal.id}/entries/${entries.find(({ kind }) => kind === 'opening')?.id}`;
    const apart = await call('PATCH', path, { date: '2026-05-12' });
    expect(refusal(apart)).toEqual([422, 'opening_date']);
    expect((await call('PATCH', path, { date: '2026-05-10', amount: 9_000 })).status).toBe(200);
  });

  it('leaves the months that are over as they were in the plan', async () => {
    const goal = await make({ startDate: '2026-03-01' });
    await added(goal.id, { date: '2026-03-10', amount: 12_000 });
    await added(goal.id, { date: '2026-03-20', amount: 2_000, kind: 'withdraw_released' });
    const past = () =>
      ['2026-03', '2026-04'].map((month) => goalsInPlan(db, month, today())[0]?.counted ?? 0);
    expect(past()).toEqual([10_000, 0]);
    for (const change of [
      { targetAmount: 900_000 },
      { targetDate: '2028-01-01' },
      { contributionMode: 'manual', monthlyAmount: 7_000 },
      { status: 'completed' },
      { status: 'active' },
      { startDate: '2026-01-01' },
    ]) {
      expect((await call('PATCH', `/${goal.id}`, change)).status).toBe(200);
      expect(past(), JSON.stringify(change)).toEqual([10_000, 0]);
    }
    // Out of the plan it is not shown, and nothing is lost by that.
    await call('PATCH', `/${goal.id}`, { includeInPlan: false });
    expect(past()).toEqual([0, 0]);
    await call('PATCH', `/${goal.id}`, { includeInPlan: true });
    expect(past()).toEqual([10_000, 0]);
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
    const send = requester(app, '/api/transactions');
    const payeeId = addPayee(db, 'Tin Bell Cycles').id;
    const purchase = { accountId: chequing, amount: -8_000, date: '2026-05-10', payeeId };
    const { id } = addTransaction(db, purchase);
    await added(goal.id);
    const linked = await added(goal.id, {
      ...{ kind: 'withdraw_spent', amount: 7_500, transactionId: id },
    });
    const transaction = {
      ...{ id, date: '2026-05-10', amount: -8_000, payee: 'Tin Bell Cycles' },
      ...{ currency: 'CAD', deleted: false },
    };
    expect(linked.entries.find(({ kind }) => kind !== 'contribute')).toMatchObject({
      ...{ amount: 7_500, transactionId: id, transaction },
    });

    await send('DELETE', `/${id}`);
    const without = await read(goal.id);
    const entry = without.entries.find(({ kind }) => kind === 'withdraw_spent');
    expect(entry).toMatchObject({
      ...{ amount: 7_500, transactionId: id, transaction: { ...transaction, deleted: true } },
    });
    expect(without.goal.spent).toBe(7_500);
    // Another change leaves the link in place, also when it is sent along, and the transaction can
    // come back.
    const back = { notes: 'Bell too', transactionId: entry?.transactionId };
    const kept = await call('PATCH', `/${goal.id}/entries/${entry?.id}`, back);
    expect(kept.status).toBe(200);
    expect(refusal(await enter(goal.id, { transactionId: id }))).toEqual([422, 'no_transaction']);
    await send('POST', `/${id}/restore`);
    const restored = (await read(goal.id)).entries.find((row) => row.transactionId === id);
    expect(restored).toMatchObject({ notes: 'Bell too', transaction: { deleted: false } });

    // Gone for good along with its account, which the goal has nothing in.
    await requester(app, '/api/accounts')('DELETE', `/${chequing}`, { name: 'Chequing' });
    const after = await read(goal.id);
    expect(after.goal).toMatchObject({ spent: 7_500, saved: 10_000 });
    expect(after.entries.every((row) => row.transaction === null)).toBe(true);
  });

  it('refuses a link to a transaction in another currency, and names the one it moves to', async () => {
    const goal = await make();
    const { id } = addTransaction(db, { accountId: dollars, amount: 500 });
    expect(refusal(await enter(goal.id, { transactionId: id }))).toEqual([422, 'other_currency']);
    const moved = addTransaction(db, { accountId: chequing, amount: -500 }).id;
    await added(goal.id, { transactionId: moved });
    db.update(transactions).set({ accountId: dollars }).where(eq(transactions.id, moved)).run();
    expect((await read(goal.id)).entries[0]).toMatchObject({
      ...{ transactionId: moved, transaction: { amount: -500, currency: 'USD' } },
    });
  });

  it('refuses a link to one part of a split', async () => {
    const goal = await make();
    const whole = addTransaction(db, { accountId: chequing, amount: -500 }).id;
    const part = addTransaction(db, { accountId: chequing, amount: -500 }).id;
    db.update(transactions).set({ parentId: whole }).where(eq(transactions.id, part)).run();
    expect(refusal(await enter(goal.id, { transactionId: part }))).toEqual([422, 'no_transaction']);
    await added(goal.id, { transactionId: whole });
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

it('tells the plan what was bought from a goal, in the month of the purchase', async () => {
  const goal = await make({
    ...{ startDate: '2026-03-01', opening: [{ accountId: savings, amount: 50_000 }] },
  });
  const other = await make({
    ...{ name: 'Left out', includeInPlan: false, opening: [{ accountId: savings, amount: 9_000 }] },
  });
  const buy = (date: string, accountId = chequing) =>
    addTransaction(db, { accountId, amount: -8_000, date }).id;
  const [april, may, gone, moved] = [
    ...[buy('2026-04-30'), buy('2026-05-02'), buy('2026-05-03'), buy('2026-05-04')],
  ] as [string, string, string, string];
  const spend = (transactionId: string | null, amount: number, goalId = goal.id) =>
    added(goalId, { kind: 'withdraw_spent', date: '2026-05-05', amount, transactionId });
  await spend(april, 8_000);
  await spend(may, 7_500);
  await spend(gone, 100);
  await spend(moved, 100);
  await spend(null, 100);
  await spend(may, 500, other.id);
  await added(goal.id, { kind: 'withdraw_released', amount: 100, transactionId: may });
  db.update(transactions).set({ deletedAt: today() }).where(eq(transactions.id, gone)).run();
  db.update(transactions).set({ accountId: dollars }).where(eq(transactions.id, moved)).run();
  const plan = (month: string) =>
    goalsInPlan(db, month, today()).map(({ name, purchases }) => [name, purchases]);
  expect(plan('2026-04')).toEqual([['Bike', [{ transactionId: april, amount: 8_000 }]]]);
  expect(plan('2026-05')).toEqual([['Bike', [{ transactionId: may, amount: 7_500 }]]]);
  expect(plan('2026-03')).toEqual([]);
});

it('leaves out no more of a purchase than it counts as spending', async () => {
  const openWith = (name: string, includeInPlan = true) =>
    make({ name, includeInPlan, opening: [{ accountId: savings, amount: 33_000 }] });
  const goal = await openWith('Bike');
  const other = await openWith('Trip');
  const apart = await openWith('Not in the plan', false);
  const food = addCategory(db, 'Food').id;
  const wages = addCategory(db, 'Wages', { kind: 'income' }).id;
  const moves = addCategory(db, 'Moves', { kind: 'transfer' }).id;
  const add = (amount: number, categoryId: string | null = food) =>
    addTransaction(db, { accountId: chequing, amount, categoryId, date: '2026-05-02' }).id;
  const spend = (transactionId: string, amount: number, goalId = goal.id) =>
    added(goalId, { kind: 'withdraw_spent', amount, transactionId });

  const small = add(-3_000);
  await spend(small, 10_000);
  const shared = add(-5_000);
  // What this goal set aside was never taken off the plan, so it uses up nothing.
  await spend(shared, 5_000, apart.id);
  await spend(shared, 4_000);
  await spend(shared, 5_000, other.id);
  await spend(shared, 100);
  for (const id of [add(-2_000, moves), add(2_000), add(2_000, null)]) await spend(id, 1_000);
  const hidden = add(-1_000);
  db.update(transactions).set({ excludeFromPlan: true }).where(eq(transactions.id, hidden)).run();
  await spend(hidden, 1_000);
  const addSplit = (...parts: [amount: number, categoryId: string][]) => {
    const parentId = add(parts.reduce((sum, [amount]) => sum + amount, 0));
    for (const [amount, categoryId] of parts) {
      db.insert(transactions)
        .values({
          ...{ accountId: chequing, amount, categoryId, date: '2026-05-02', parentId },
          excludeFromPlan: categoryId === moves,
        })
        .run();
    }
    return parentId;
  };
  // Of 60.00, 45.00 is spending: 50.00 less a refund of 5.00.
  const split = addSplit([-5_000, food], [500, food], [-1_500, moves]);
  await spend(split, 6_000);
  // Income in the same transaction takes nothing off what was spent.
  const mixed = addSplit([-5_000, food], [2_000, wages]);
  await spend(mixed, 5_000);
  // A transfer that the owner counts in the plan is spending there.
  const counted = add(-2_000, moves);
  db.update(transactions).set({ excludeFromPlan: false }).where(eq(transactions.id, counted)).run();
  await spend(counted, 2_500);

  expect(goalsInPlan(db, '2026-05', today()).map((row) => [row.name, row.purchases])).toEqual([
    [
      'Bike',
      [
        { transactionId: small, amount: 3_000 },
        { transactionId: shared, amount: 4_000 },
        { transactionId: split, amount: 4_500 },
        { transactionId: mixed, amount: 5_000 },
        { transactionId: counted, amount: 2_000 },
      ],
    ],
    ['Trip', [{ transactionId: shared, amount: 1_000 }]],
  ]);
});

describe('the notice of a goal that is reached', () => {
  const told = async () => {
    const response = await app.request('/api/notifications');
    return ((await response.json()) as NoticeList).items.filter(
      ({ kind }) => kind === 'goal_reached',
    );
  };
  const patch = (id: string, values: object) => call('PATCH', `/${id}`, values);
  // The first look of a kind only learns how things are.
  beforeEach(() => void checkNotices(db));

  it('comes once each time the target is reached, however often it is looked at', async () => {
    const { id } = await make();
    await added(id, { amount: 59_999 });
    expect(await told()).toEqual([]);
    const { entries } = await added(id, { amount: 101 });
    expect(await told()).toMatchObject([
      {
        ...{ title: 'Goal reached: Bike', link: `/goals/${id}` },
        text: [
          { amount: 60_100, currency: 'CAD' },
          ' saved, of a target of ',
          { amount: 60_000, currency: 'CAD' },
        ],
      },
    ]);
    checkNotices(db);
    checkNotices(db, { isDaily: true });
    // More goes in, and it is spent on the goal: it was reached before and still is.
    await added(id, { amount: 500 });
    await added(id, { kind: 'withdraw_spent', amount: 40_000 });
    expect(await told()).toHaveLength(1);

    await added(id, { kind: 'withdraw_released', amount: 5_000 });
    expect(await told()).toHaveLength(1);
    await added(id, { amount: 5_000 });
    expect(await told()).toHaveLength(2);

    const last = entries[0]?.id;
    await call('DELETE', `/${id}/entries/${last}`);
    await patch(id, { targetAmount: 70_000 });
    expect(await told()).toHaveLength(2);
    await patch(id, { targetAmount: 60_000 });
    expect(await told()).toHaveLength(3);
  });

  it('is in the currency of the goal, and also comes after a change to an entry', async () => {
    const { id } = await make({ accountId: dollars });
    const { entries } = await added(id, { accountId: dollars, amount: 100 });
    await call('PATCH', `/${id}/entries/${entries[0]?.id}`, { amount: 60_000 });
    expect((await told()).map(({ text }) => text[0])).toEqual([
      { amount: 60_000, currency: 'USD' },
    ]);
  });

  it('does not come for a goal that begins with all it needs, nor again when it is reopened', async () => {
    await make({ opening: [{ accountId: savings, amount: 60_000 }] });
    expect(await told()).toEqual([]);
    const { id } = await make({ accountId: chequing });
    await added(id, { accountId: chequing, amount: 60_000 });
    for (const status of ['completed', 'active']) await patch(id, { status });
    expect(await told()).toHaveLength(1);
  });

  it('fails without failing the change that it is about, which is saved and answered', async () => {
    const { id } = await make();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    db.$client.exec('drop table notification_marks');
    const { entries, goal } = await added(id, { amount: 60_000 });
    expect(goal.saved).toBe(60_000);
    const path = `/${id}/entries/${entries[0]?.id}`;
    const changed = await call('PATCH', path, { amount: 50_000 });
    expect([changed.status, changed.body.goal.saved]).toEqual([200, 50_000]);
    const renamed = await patch(id, { name: 'Tandem' });
    expect([renamed.status, renamed.body.name]).toEqual([200, 'Tandem']);
    const second = await make({ name: 'Second' });
    expect((await read(id)).goal).toMatchObject({ name: 'Tandem', saved: 50_000 });
    expect((await call('DELETE', path)).body.goal.saved).toBe(0);
    expect((await read(second.id)).goal.name).toBe('Second');
    // Every one of the five looked, and said in the log that it could not.
    expect(logged.mock.calls.map(([message]) => message)).toEqual(
      Array(5).fill('The notices of kind "goal_reached" could not be checked:'),
    );
    logged.mockRestore();
  });

  it('does not come for a goal that has ended, or has money in a closed account', async () => {
    const lower = { targetAmount: 10_000 };
    const completed = await make({ name: 'Completed' });
    await added(completed.id);
    await patch(completed.id, { status: 'completed' });
    const archived = await make({ name: 'Archived' });
    await added(archived.id, { amount: 10_000 });
    await added(archived.id, { kind: 'withdraw_spent', amount: 10_000 });
    await patch(archived.id, { status: 'archived' });
    const closed = await make({ name: 'Closed', accountId: chequing });
    await added(closed.id, { accountId: chequing });
    const account = requester(app, '/api/accounts');
    expect((await account('PATCH', `/${chequing}`, { closed: true })).status).toBe(200);
    for (const { id } of [completed, archived, closed]) {
      expect((await patch(id, lower)).status).toBe(200);
    }
    // Nor when it is open again.
    for (const { id } of [completed, archived]) await patch(id, { status: 'active' });
    await account('PATCH', `/${chequing}`, { closed: false });
    checkNotices(db, { isDaily: true });
    expect(await told()).toEqual([]);
  });
});
