import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountList } from '@/shared/accounts';
import type { Goal, GoalDetail, GoalEntry, LinkedTransaction } from '@/shared/goals';
import { App } from '@/web/app';
import { PrivacyProvider } from '@/web/components/money';
import { browserAhead, renderWithReference, testId, testReference } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';
import { refusal, stubServer, testAccount } from '../accounts/testing';
import { testRow } from '../transactions/testing';
import { GoalBadge, Outlook } from './goal-text';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-05-17T12:00:00') });
});
beforeEach(() => {
  // happy-dom does no layout, and the table draws nothing in a box without height.
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(2000);
  vi.stubGlobal('scrollTo', () => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const bike = (changes: Partial<Goal> = {}): Goal => ({
  ...{ id: testId(200), name: 'Bike', currency: 'CAD', accountId: testId(1), status: 'active' },
  ...{ targetAmount: 60_000, startDate: '2026-04-01', targetDate: '2026-07-20', endedOn: null },
  ...{ contributionMode: 'auto', monthlyAmount: null, includeInPlan: true, notes: null },
  ...{ saved: 20_000, spent: 5_000, setAside: 15_000, left: 40_000, finish: '2026-07' },
  thisMonth: { due: 15_000, contributed: 5_000, released: 0, counted: 15_000 },
  pace: { state: 'behind', months: 2 },
  accounts: [{ accountId: testId(1), setAside: 15_000, balance: 100_000, available: 70_000 }],
  ...changes,
});
const entry = (number: number, changes: Partial<GoalEntry> = {}): GoalEntry => ({
  ...{ id: testId(number), accountId: testId(1), date: '2026-05-02', amount: 5_000 },
  ...{ kind: 'contribute', notes: null, transactionId: null, transaction: null },
  ...changes,
});
const everyday = testAccount(1, 'Everyday', {
  ...{ balance: 100_000, setAside: 30_000, available: 70_000 },
});
const accounts = {
  groups: [{ kind: 'cash', accounts: [everyday], subtotals: [] }],
  hiddenCount: 0,
} as AccountList;

/** `answer` is for the changes; what the pages read is there already. */
function open(
  path: string,
  { goals = [bike()], entries = [entry(210)] }: { goals?: Goal[]; entries?: GoalEntry[] } = {},
  answer: (path: string) => object | null = () => ({ goal: goals[0], entries }),
) {
  const sent = stubServer(({ method, path: asked }) => {
    if (method !== 'GET') return answer(asked);
    if (asked.startsWith('/api/reference')) return testReference;
    if (asked.startsWith('/api/accounts')) return accounts;
    if (asked.startsWith('/api/transactions')) {
      const foreign = testRow(102, { accountId: testId(3), payeeName: 'Dollar Diner' });
      return { items: [testRow(101, { date: '2026-05-01' }), foreign], nextCursor: null };
    }
    if (asked === '/api/goals') return { goals };
    const goal = goals.find(({ id }) => asked.endsWith(id));
    return goal
      ? ({ goal, entries } satisfies GoalDetail)
      : refusal(404, 'not_found', 'No such goal');
  });
  render(<App router={createAppRouter(createMemoryHistory({ initialEntries: [path] }))} />);
  return Object.assign(() => sent.filter(({ method }) => method !== 'GET'), { all: sent });
}
const change = (box: HTMLElement, name: string | RegExp, value: string) => {
  const field = within(box).getByLabelText(name);
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
};
const press = (name: string | RegExp, box: HTMLElement = document.body) =>
  fireEvent.click(within(box).getByRole('button', { name }));
async function choose(label: string, option: string | RegExp) {
  fireEvent.click(screen.getByRole('combobox', { name: new RegExp(`^${label}: `) }));
  fireEvent.click(await screen.findByRole('option', { name: option }));
}
async function act(name: string, item: string) {
  press(`Actions for ${name}`);
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}

it('shows how far each goal is, and keeps archived ones out of the way', async () => {
  const done = bike({ id: testId(201), name: 'Tires', status: 'completed', endedOn: '2026-05-02' });
  open('/goals', {
    goals: [bike(), done, { ...done, id: testId(202), name: 'Tent', status: 'archived' }],
  });
  const tile = await screen.findByRole('listitem', { name: 'Bike' });
  expect(within(tile).getByRole('progressbar').getAttribute('aria-valuetext')).toBe(
    '$200.00 of $600.00',
  );
  expect(tile.textContent).toContain('2 months behind');
  expect(tile.textContent).toContain(
    '$150.00 a month from now on still gets there in July 2026. Wanted by Jul 20, 2026.',
  );
  expect(tile.textContent).toContain('$150.00 set aside, $50.00 spent');
  const completed = screen.getByRole('listitem', { name: 'Tires' });
  expect(completed.textContent).toContain('Completed on May 2, 2026.');
  expect(within(completed).queryByRole('button', { name: /Contribute/ })).toBeNull();
  expect(screen.queryByRole('listitem', { name: 'Tent' })).toBeNull();
  fireEvent.click(screen.getByRole('switch', { name: 'Show archived (1)' }));
  expect(screen.getByRole('listitem', { name: 'Tent' })).toBeTruthy();
});

it.each<[string, Partial<Goal>, string, string]>([
  [
    'reached',
    { pace: { state: 'reached', months: 0 }, finish: null },
    'Target reached',
    'Everything it needs is saved.',
  ],
  [
    'ahead',
    { pace: { state: 'ahead', months: 1 } },
    '1 month ahead',
    '$150.00 a month from now on is enough for July 2026.',
  ],
  [
    'behind with an amount of the owner’s own',
    { finish: '2026-09', contributionMode: 'manual', monthlyAmount: 10_000 },
    '2 months behind',
    '$100.00 a month gets there in September 2026.',
  ],
  [
    'behind after its date',
    { finish: '2026-09', targetDate: '2026-04-20' },
    '2 months behind',
    '$150.00 a month gets there in September 2026.',
  ],
  ['on track', { pace: { state: 'on-track', months: 0 } }, 'On track', 'in July 2026.'],
  [
    'without a date',
    { pace: null, targetDate: null, contributionMode: 'manual', monthlyAmount: 2_500 },
    '',
    '$25.00 a month gets there in July 2026.',
  ],
  ['far away', { pace: null, finish: '2126-05' }, '', '$150.00 a month takes more than 100 years.'],
])('says how it stands: %s', (_, changes, badge, outlook) => {
  const goal = bike(changes);
  const { container } = renderWithReference(
    <>
      <p>
        <GoalBadge goal={goal} />
      </p>
      <p>
        <Outlook goal={goal} />
      </p>
    </>,
  );
  const [first, second] = [...container.querySelectorAll('p')].map((part) => part.textContent);
  expect(first).toBe(badge);
  expect(second).toContain(outlook);
});

it('hides amounts, also those in the bar', async () => {
  const { container } = renderWithReference(
    <PrivacyProvider hidden>
      <Outlook goal={bike()} />
    </PrivacyProvider>,
  );
  expect(container.textContent).not.toMatch(/\$/);
});

it('adds a goal, and says what it takes a month', async () => {
  const sent = open('/goals', { goals: [] });
  await screen.findByText('No goals yet');
  press('Add goal');
  const form = await screen.findByRole('dialog', { name: 'Add a goal' });
  fireEvent.submit(form.querySelector('form') as HTMLFormElement);
  expect(await within(form).findByText('Enter a name')).toBeTruthy();
  for (const text of ['Choose an account', 'Enter an amount']) {
    expect(within(form).getByText(text)).toBeTruthy();
  }
  change(form, 'What for', 'Canoe');
  change(form, 'Target', '1200');
  change(form, 'Already saved', '300');
  change(form, 'Wanted by', '2026-07-31');
  // Without an account there is no currency to say an amount in.
  expect(form.textContent).not.toContain('a month until');
  expect(form.textContent).not.toContain('CAD');
  await choose('Usual account', /Everyday/);
  // 900.00 over May, June and July.
  await waitFor(() =>
    expect(form.textContent).toContain('$300.00 a month until July 2026, this month included.'),
  );
  press('Add goal', form);
  await waitFor(() => expect(sent()).toHaveLength(1));
  expect(sent()[0]).toEqual({
    ...{ method: 'POST', path: '/api/goals' },
    body: {
      ...{ name: 'Canoe', targetAmount: 120_000, accountId: testId(1), notes: null },
      ...{ startDate: '2026-05-17', targetDate: '2026-07-31', includeInPlan: true },
      ...{ contributionMode: 'auto', monthlyAmount: null },
      opening: [{ accountId: testId(1), amount: 30_000 }],
    },
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('sends only what changed, and needs an amount of the owner’s own', async () => {
  const sent = open('/goals');
  await screen.findByRole('listitem', { name: 'Bike' });
  await act('Bike', 'Edit…');
  const form = await screen.findByRole('dialog', { name: 'Edit goal' });
  expect(within(form).queryByLabelText('Already saved')).toBeNull();
  fireEvent.click(within(form).getByRole('radio', { name: 'My own amount' }));
  press('Save', form);
  expect(await within(form).findByText('Enter an amount a month')).toBeTruthy();
  change(form, 'Amount a month', '75');
  press('Save', form);
  await waitFor(() => expect(sent()).toHaveLength(1));
  expect(sent()[0]).toMatchObject({
    ...{ method: 'PATCH', path: `/api/goals/${testId(200)}` },
    body: { contributionMode: 'manual', monthlyAmount: 7_500 },
  });
});

it('contributes what is still due this month, with a transaction to remember it by', async () => {
  const sent = open('/goals');
  press('Contribute to Bike', await screen.findByRole('listitem', { name: 'Bike' }));
  const form = await screen.findByRole('dialog', { name: 'Contribute to Bike' });
  expect((within(form).getByLabelText('Amount') as HTMLInputElement).value).toBe('100.00');
  expect(await within(form).findByText('$700.00', { exact: false })).toBeTruthy();
  fireEvent.click(await within(form).findByRole('combobox', { name: /^Transaction: / }));
  // Those in another currency are left out.
  expect(await screen.findByRole('option', { name: /Harbour Bakery, -\$12\.50/ })).toBeTruthy();
  expect(screen.queryByRole('option', { name: /Dollar Diner/ })).toBeNull();
  fireEvent.click(screen.getByRole('option', { name: /Harbour Bakery/ }));
  press('Set aside', form);
  await waitFor(() => expect(sent()).toHaveLength(1));
  expect(sent()[0]).toMatchObject({
    path: `/api/goals/${testId(200)}/entries`,
    body: {
      ...{ kind: 'contribute', amount: 10_000, accountId: testId(1), date: '2026-05-17' },
      transactionId: testId(101),
    },
  });
});

it('withdraws for the goal or for something else, and shows what the server refuses', async () => {
  const sent = open('/goals', {}, () => refusal(422, 'not_set_aside', 'Not that much'));
  await screen.findByRole('listitem', { name: 'Bike' });
  await act('Bike', 'Withdraw…');
  const form = await screen.findByRole('dialog', { name: 'Withdraw from Bike' });
  expect(form.textContent).toContain('so it still counts as saved');
  expect(form.textContent).toContain('$150.00 is set aside there for this goal');
  fireEvent.click(within(form).getByRole('radio', { name: 'Something else' }));
  expect(form.textContent).toContain('It no longer counts as saved.');
  change(form, 'Amount', '900');
  press('Withdraw', form);
  expect(await within(form).findByText('Not that much')).toBeTruthy();
  expect(sent()[0]?.body).toMatchObject({ kind: 'withdraw_released', amount: 90_000 });
});

it('says an amount a month that makes up for what was taken back this month', () => {
  // 600.00 of 1,200.00 was saved as May began, and 500.00 of it went back: 1,100.00 over three months.
  const goal = bike({
    ...{ targetAmount: 120_000, saved: 10_000, spent: 0, setAside: 10_000, left: 110_000 },
    thisMonth: { due: 20_000, contributed: 0, released: 50_000, counted: 0 },
  });
  const { container } = render(<Outlook goal={goal} />);
  expect(container.textContent).toContain('$366.67 a month from now on still gets there in July');
});

it('keeps the focus on a goal that is reopened and moves to another list', async () => {
  const goals = [bike({ status: 'completed', endedOn: '2026-05-10', pace: null, finish: null })];
  open('/goals', { goals }, () => {
    goals[0] = bike();
    return goals[0];
  });
  await screen.findByRole('listitem', { name: 'Bike' });
  screen.getByRole('button', { name: 'Actions for Bike' }).focus();
  await act('Bike', 'Reopen');
  await screen.findByRole('button', { name: 'Contribute to Bike' });
  await waitFor(() =>
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Actions for Bike'),
  );
});

it('completes a goal, after saying what is missing and what stays set aside', async () => {
  const sent = open('/goals', {}, () => bike({ status: 'completed' }));
  await screen.findByRole('listitem', { name: 'Bike' });
  await act('Bike', 'Complete…');
  const question = await screen.findByRole('alertdialog', { name: 'Complete Bike?' });
  expect(question.textContent).toContain(
    '$200.00 is saved, $400.00 short of its target. $150.00 stays set aside until you withdraw it.',
  );
  press('Complete goal', question);
  await waitFor(() => expect(sent()[0]?.body).toEqual({ status: 'completed' }));
  expect(await screen.findByText('Bike is completed')).toBeTruthy();
});

const linkTo = (number: number, changes: Partial<LinkedTransaction> = {}) => ({
  transactionId: testId(number),
  transaction: {
    ...{ id: testId(number), date: '2026-05-01', amount: -1250, payee: 'Tin Bell' },
    ...{ currency: 'CAD' as const, deleted: false },
    ...changes,
  },
});

it('names a link that is deleted or in another currency without its amount, and keeps it', async () => {
  const sent = open(`/goals/${testId(200)}`, {
    entries: [
      entry(211, { kind: 'withdraw_spent', ...linkTo(120, { deleted: true }) }),
      entry(212, linkTo(121, { currency: 'USD' })),
    ],
  });
  const table = await screen.findByRole('grid', { name: 'Contributions and withdrawals' });
  fireEvent.click(await within(table).findByText('With Tin Bell (in USD), May 1, 2026'));
  const foreign = await screen.findByRole('dialog', { name: 'Set aside: Bike' });
  expect(
    (await within(foreign).findByRole('combobox', { name: /^Transaction: / })).textContent,
  ).toContain('Tin Bell, in USD');
  press('Cancel', foreign);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  fireEvent.click(within(table).getByText('With Tin Bell (deleted), May 1, 2026'));
  const form = await screen.findByRole('dialog', { name: 'Spent on the goal: Bike' });
  expect(
    (await within(form).findByRole('combobox', { name: /^Transaction: / })).textContent,
  ).toContain('Tin Bell, deleted');
  // It was not spent on the goal after all. Nothing else is sent, so the link stays.
  fireEvent.click(within(form).getByRole('radio', { name: 'Something else' }));
  press('Save', form);
  await waitFor(() => expect(sent()).toHaveLength(1));
  expect(sent()[0]?.body).toEqual({ kind: 'withdraw_released' });
});

it('gives no day for what was already saved, which moves with the start of the goal', async () => {
  open(`/goals/${testId(200)}`, { entries: [entry(213, { kind: 'opening' })] });
  const table = await screen.findByRole('grid', { name: 'Contributions and withdrawals' });
  fireEvent.click(await within(table).findByText('Already saved'));
  const form = await screen.findByRole('dialog', { name: 'Already saved: Bike' });
  expect(within(form).queryByLabelText('Date')).toBeNull();
  expect(form.textContent).toContain('It moves with its start.');
});

it('can do without a usual account', async () => {
  const sent = open('/goals');
  await screen.findByRole('listitem', { name: 'Bike' });
  await act('Bike', 'Edit…');
  const form = await screen.findByRole('dialog', { name: 'Edit goal' });
  press('Use no usual account', form);
  expect(form.textContent).toContain('You choose an account each time you contribute.');
  press('Save', form);
  await waitFor(() => expect(sent()[0]?.body).toEqual({ accountId: null }));
});

it('lists every entry of a goal, and changes or deletes one', async () => {
  const spent = entry(211, { kind: 'withdraw_spent', date: '2026-05-10', ...linkTo(101) });
  const sent = open(`/goals/${testId(200)}`, {
    entries: [spent, entry(210, { notes: 'First one' })],
  });
  const table = await screen.findByRole('grid', { name: 'Contributions and withdrawals' });
  await within(table).findAllByText('Everyday');
  const rows = [...table.querySelectorAll('[data-row]')].map((row) => row.textContent);
  expect(rows[0]).toContain('Spent on the goalWith Tin Bell, May 1, 2026');
  expect(rows[0]).toContain('-$50.00');
  expect(rows[1]).toContain('Set asideFirst one');
  expect(rows[1]).toContain('+$50.00');
  const held = screen.getByRole('region', { name: 'Where the money is' });
  expect(held.textContent).toContain(
    'Set aside for this goal$150.00Balance$1,000.00Available$700.00',
  );
  expect(screen.getByText(/^This month/).textContent).toBe(
    'This month: $50.00 of $150.00 set aside.',
  );

  fireEvent.click(within(table).getByText('First one'));
  const form = await screen.findByRole('dialog', { name: 'Set aside: Bike' });
  change(form, 'Amount', '60');
  press('Save', form);
  await waitFor(() => expect(sent()).toHaveLength(1));
  const path = `/api/goals/${testId(200)}/entries`;
  expect(sent()[0]).toMatchObject({ path: `${path}/${testId(210)}`, body: { amount: 6_000 } });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  fireEvent.click(within(table).getByText('Spent on the goal'));
  press('Delete', await screen.findByRole('dialog', { name: 'Spent on the goal: Bike' }));
  press('Delete entry', await screen.findByRole('alertdialog'));
  await waitFor(() => expect(sent()).toHaveLength(2));
  expect(sent()[1]).toMatchObject({ method: 'DELETE', path: `${path}/${testId(211)}` });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('says why a withdrawal cannot be undone, and leaves it as it was', async () => {
  const reason = 'This goal is completed. Reopen the goal to set more aside.';
  const sent = open(
    `/goals/${testId(200)}`,
    {
      goals: [bike({ status: 'completed', endedOn: '2026-05-12' })],
      entries: [entry(211, { kind: 'withdraw_spent' })],
    },
    () => refusal(422, 'not_active', reason),
  );
  const table = await screen.findByRole('grid', { name: 'Contributions and withdrawals' });
  await within(table).findByText('Everyday');
  const list = table.textContent;
  fireEvent.click(await within(table).findByText('Spent on the goal'));
  const form = await screen.findByRole('dialog', { name: 'Spent on the goal: Bike' });
  change(form, 'Amount', '10');
  press('Save', form);
  expect((await within(form).findByRole('alert')).textContent).toBe(reason);
  press('Delete', form);
  press('Delete entry', await screen.findByRole('alertdialog'));
  await waitFor(() => expect(sent()).toHaveLength(2));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  // Once, though both were refused, and the form is still open.
  expect((await within(form).findByRole('alert')).textContent).toBe(reason);
  expect(table.textContent).toBe(list);
  expect(sent().map(({ method }) => method)).toEqual(['PATCH', 'DELETE']);
});

it('forgets what the server refused once the form itself finds something wrong', async () => {
  open(`/goals/${testId(200)}`, {}, () => refusal(422, 'not_enough', 'Not that much'));
  await screen.findByRole('heading', { level: 1, name: 'Bike' });
  press('Contribute');
  const form = await screen.findByRole('dialog', { name: 'Contribute to Bike' });
  press('Set aside', form);
  expect((await within(form).findByRole('alert')).textContent).toBe('Not that much');
  change(form, 'Amount', '');
  press('Set aside', form);
  expect(await within(form).findByText('Enter an amount')).toBeTruthy();
  expect(within(form).queryByText('Not that much')).toBeNull();
});

it('no longer lists an entry that turns out to be deleted elsewhere, and says so', async () => {
  const entries = [entry(210, { notes: 'From the bonus' }), entry(211, { notes: 'Birthday' })];
  open(`/goals/${testId(200)}`, { entries }, () => {
    entries.shift();
    return refusal(404, 'not_found', 'No such entry');
  });
  const table = await screen.findByRole('grid', { name: 'Contributions and withdrawals' });
  fireEvent.click(await within(table).findByText('From the bonus'));
  const form = await screen.findByRole('dialog', { name: 'Set aside: Bike' });
  change(form, 'Amount', '10');
  press('Save', form);
  expect((await within(form).findByRole('alert')).textContent).toBe('No such entry');
  await waitFor(() => expect(within(table).queryByText('From the bonus')).toBeNull());
  expect(within(table).getByText('Birthday')).toBeTruthy();
});

it('says when an account no longer has what was set aside in it', async () => {
  const [account] = bike().accounts;
  const short = { ...account, balance: 5_000, available: -10_000 } as Goal['accounts'][number];
  open(`/goals/${testId(200)}`, { goals: [bike({ accounts: [short] })] });
  expect((await screen.findByRole('note')).textContent).toBe(
    'The money is no longer all there: its account holds $100.00 less than is set aside.',
  );
});

it('deletes a goal once its name is typed, and goes back to the list', async () => {
  const sent = open(`/goals/${testId(200)}`, {}, () => null);
  await screen.findByRole('heading', { level: 1, name: 'Bike' });
  await act('Bike', 'Delete…');
  const question = await screen.findByRole('alertdialog', { name: 'Delete Bike?' });
  expect(question.textContent).toContain('$150.00 is no longer set aside.');
  change(question, /Type Bike/, 'Bike');
  press('Delete goal', question);
  expect(await screen.findByRole('heading', { level: 1, name: 'Goals' })).toBeTruthy();
  expect(sent()[0]).toMatchObject({ method: 'DELETE', path: `/api/goals/${testId(200)}` });
});

it('says so when a goal is gone, or when the server fails', async () => {
  open(`/goals/${testId(299)}`);
  expect(await screen.findByText('No such goal')).toBeTruthy();
  cleanup();
  stubServer(() => refusal(422, 'broken', 'No luck'));
  render(<App router={createAppRouter(createMemoryHistory({ initialEntries: ['/goals'] }))} />);
  expect(await screen.findByText('Your goals could not load')).toBeTruthy();
});

describe('when the browser is a day and a month ahead of the server', () => {
  it('spreads what is left over this month too', () => {
    browserAhead();
    const { container } = render(<Outlook goal={bike()} />);
    // 450.00 over April, May, June and July.
    expect(container.textContent).toContain('$112.50 a month from now on still gets there in July');
  });

  it('says the same amount in the form of a new goal, which can begin on no later day', async () => {
    browserAhead();
    open('/goals', { goals: [] });
    await screen.findByText('No goals yet');
    press('Add goal');
    const form = await screen.findByRole('dialog', { name: 'Add a goal' });
    const start = within(form).getByLabelText<HTMLInputElement>('Start');
    expect(start.value).toBe('2026-04-30');
    change(form, 'Target', '1200');
    change(form, 'Wanted by', '2026-07-31');
    await choose('Usual account', /Everyday/);
    await waitFor(() => expect(form.textContent).toContain('$300.00 a month until July 2026'));
    change(form, 'Start', '2026-05-01');
    expect(start.validationMessage).toBe('Enter a date on or before Apr 30, 2026');
  });

  it('contributes on the day of the server, with the transactions up to it', async () => {
    browserAhead();
    const sent = open('/goals');
    press('Contribute to Bike', await screen.findByRole('listitem', { name: 'Bike' }));
    const form = await screen.findByRole('dialog', { name: 'Contribute to Bike' });
    const day = within(form).getByLabelText<HTMLInputElement>('Date');
    expect(day.value).toBe('2026-04-30');
    await waitFor(() =>
      expect(sent.all.map(({ path }) => path)).toContain(
        '/api/transactions?date=2026-01-30..2026-04-30&limit=500',
      ),
    );
    change(form, 'Date', '2026-05-01');
    expect(day.validationMessage).toMatch(/to Apr 30, 2026$/);
  });
});
