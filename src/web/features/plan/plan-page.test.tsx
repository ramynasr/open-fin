import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { LedgerLine } from '@/shared/ledger';
import {
  buildPlan,
  defaultSettings,
  type PlanItem,
  type PlanOccurrence,
  type PlanSettings,
  type PlanSource,
} from '@/shared/plan';
import type { MonthPlan, PlanAnswer, PlanLine } from '@/shared/plan-api';
import {
  act,
  choose,
  openPage,
  press,
  refusal,
  scrollToEnd,
  serveLongList,
} from '@/web/features/records/testing';
import { testId } from '@/web/lib/testing';

const on = '2026-05-17';
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${on}T12:00:00`) });
});
afterAll(() => void vi.useRealTimers());
afterEach(() => {
  cleanup();
  toast.dismiss();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const [food, groceries, bakeries, car, pay] = [10, 11, 18, 13, 16].map(testId) as [
  ...[string, string, string, string, string],
];
const paths = new Map([
  [food, [food]],
  [groceries, [food, groceries]],
  [bakeries, [food, groceries, bakeries]],
  [car, [car]],
  [pay, [pay]],
]);

const line = (
  id: number,
  date: string,
  amount: number,
  categoryId: string | null,
  more: Partial<LedgerLine> = {},
): LedgerLine => {
  const categoryPath = [...(paths.get(categoryId ?? '') ?? [])];
  const kind = amount > 0 && (!categoryId || categoryId === pay) ? 'income' : 'expense';
  return {
    ...{ id: testId(id), transactionId: testId(id), parentId: null, accountId: testId(1) },
    ...{ currency: 'CAD', date, amount, payeeId: null, payeeName: `Payee ${id}`, categoryId },
    ...{ rootCategoryId: categoryPath[0] ?? null, categoryPath, kind, countsAs: kind },
    ...{ tagIds: [], notes: null, originalDescription: null, status: 'cleared', reviewed: true },
    ...{
      flag: null,
      recurringOccurrenceId: null,
      planSection: null,
      inPlan: true,
      inReports: true,
    },
    ...more,
  };
};
const occurrence = (id: number, more: Partial<PlanOccurrence>): PlanOccurrence => ({
  ...{ id: testId(id), seriesId: testId(id + 50), name: `Series ${id}`, kind: 'bill' },
  ...{ currency: 'CAD', status: 'open', dueDate: '2026-05-28', amount: -5_000 },
  ...{ isEstimate: false, isLeftOut: false, ...more },
});
const item = (id: number, more: Partial<PlanItem> = {}): PlanItem => ({
  ...{ id: testId(id), name: null, categoryId: groceries, currency: 'CAD', target: 20_000 },
  ...{ startMonth: '2026-05', endMonth: null, rollover: false, openingRollover: 0 },
  ...{ position: id, months: [], ...more },
});

const base: PlanSource = {
  movedToGoals: new Map(),
  lines: [
    line(101, '2026-05-02', -3_000, groceries),
    line(102, '2026-05-03', -1_250, car),
    line(103, '2026-05-04', 40_000, null, { payeeName: 'Garage sale' }),
    line(104, '2026-05-05', -9_000, null, { planSection: 'bill', payeeName: 'Roofer' }),
  ],
  occurrences: [
    occurrence(300, { name: 'Pay cheque', kind: 'income', amount: 300_000 }),
    occurrence(301, { name: 'Hydro', dueDate: '2026-05-10' }),
  ],
  items: [item(200)],
  goals: [
    {
      ...{ id: testId(400), name: 'Bike', currency: 'CAD' },
      ...{ due: 10_000, contributed: 4_000, released: 0, counted: 10_000 },
    },
  ],
  ...{ purchases: [], settings: [], customIncome: new Map(), since: '2026-01-01' },
  accounts: [{ id: testId(1), currency: 'CAD' }],
  categoryPaths: paths,
};

/** What the server answers for these records. */
function answerFor(source: Partial<PlanSource> = {}, month = '2026-05', more = {}): PlanAnswer {
  const all = { ...base, ...source };
  const plans = buildPlan(all, { month, on });
  const versioned = <T extends { id: string }>(row: T) => ({ ...row, version: `v-${row.id}` });
  return {
    ...{ month, today: on, first: '2025-05', last: '2027-05', missingAfter: null },
    state: month < '2026-05' ? 'past' : month > '2026-05' ? 'future' : 'current',
    range: { from: `${month}-01`, to: `${month}-28` },
    records: { since: '2026-01-01', covers: 'all' },
    currencies: plans.map(
      (plan): MonthPlan => ({
        ...plan,
        version: 'v-month',
        planned: {
          ...plan.planned,
          rows: plan.planned.rows.map(versioned),
          skipped: plan.planned.skipped.map(versioned),
        },
        settings: {
          ...(all.settings.find((each) => each.currency === plan.currency) ??
            defaultSettings(plan.currency)),
          version: 'v-settings',
        },
      }),
    ),
    ...more,
  };
}

type Answer = Parameters<typeof openPage>[1];
/** `respond` is for the changes. */
const open = (
  answer: PlanAnswer | (() => PlanAnswer | Response) = answerFor(),
  { path = '/plan', respond = () => null, lines = [] as PlanLine[] | Response | Answer } = {} as {
    path?: string;
    respond?: Answer;
    lines?: PlanLine[] | Response | Answer;
  },
) =>
  openPage(path, (request) => {
    if (request.method !== 'GET') return respond(request);
    if (request.path === '/api/plan') return typeof answer === 'function' ? answer() : answer;
    if (request.path === '/api/plan/lines') {
      if (lines instanceof Response) return lines;
      if (typeof lines === 'function') return lines(request);
      const amount = lines.reduce((sum, { counted }) => sum + counted, 0);
      return {
        ...{ items: lines, nextCursor: null },
        total: { currency: 'CAD', amount, count: lines.length },
      };
    }
    throw new Error(`Not expected: ${request.path}`);
  });
const region = (name: string) => screen.findByRole('region', { name });
const textOf = async (name: string) => (await region(name)).textContent ?? '';
const type = (label: string, value: string) => {
  const field = screen.getByRole('textbox', { name: label });
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
};

it('shows five sections that add up to what is left, and the pace of each day', async () => {
  open();
  const summary = await region('What is left');
  // 3,000.00 - 140.00 - 100.00 - 200.00 - 12.50, over the 15 days from the 17th on.
  expect(summary.textContent).toMatch(/Left to spend\$2,547\.50\$169\.83 a day for the 15 days/);
  expect(
    within(summary)
      .getAllByRole('row')
      .map(({ textContent }) => textContent),
  ).toEqual([
    'Income$3,000.00',
    'Bills-$140.00',
    'Goals-$100.00',
    'Planned spending-$200.00',
    'Other spending-$12.50',
    'Left$2,547.50',
  ]);
  expect(await textOf('Income')).toMatch(/\$3,000\.00 to come.*Pay cheque.*Not counted \(1\)/);
  expect(await textOf('Bills')).toMatch(/\$90\.00 paid, \$50\.00 overdue/);
  expect(await textOf('Bills')).toMatch(/HydroOverdue since May 10, 2026/);
  expect(await textOf('Goals')).toMatch(/Bike\$40\.00 set aside, \$60\.00 still to set aside/);
  expect(await textOf('Planned spending')).toMatch(/Groceries.*\$170\.00 left/);
  expect(await textOf('Other spending')).toMatch(/Car1 line\$12\.50/);
});

it('links what repeats and each goal to its own page', async () => {
  open();
  const hrefOf = async (name: string) =>
    (await screen.findByRole('link', { name })).getAttribute('href');
  expect(await hrefOf('Hydro')).toBe(`/recurring/${testId(351)}`);
  expect(await hrefOf('Bike')).toBe(`/goals/${testId(400)}`);
});

it('says so when more goes out than comes in, and when a month is over', async () => {
  open(answerFor({ occurrences: [] }));
  expect(await textOf('What is left')).toMatch(/Planned beyond your income-\$402\.50/);
  cleanup();
  open(answerFor({}, '2026-04'));
  expect(await textOf('What is left')).toMatch(/This month is over\./);
});

it('goes back to this month from one that has no plan', async () => {
  let isBack = false;
  const message = 'The plan goes from May 2025 to May 2027';
  open(() => (isBack ? answerFor() : refusal(422, 'out_of_reach', message)), {
    path: '/plan?month=2020-01',
  });
  expect(await screen.findByText('There is no plan for that month')).toBeTruthy();
  isBack = true;
  press('Go to this month');
  expect(await region('What is left')).toBeTruthy();
});

it('says what is still open from before, and what the figures cannot know', async () => {
  const late = occurrence(302, { name: 'Water', dueDate: '2026-04-10' });
  open(answerFor({ occurrences: [...base.occurrences, late] }));
  expect(
    await screen.findByText(/^1 bill from before May 2026/, { selector: 'span' }),
  ).toBeTruthy();
  cleanup();
  const paid = [303, 304].map((id) =>
    occurrence(id, { kind: 'income', amount: 9_000, dueDate: '2026-04-10' }),
  );
  open(answerFor({ occurrences: [...base.occurrences, ...paid] }));
  expect(
    await screen.findByText(/^2 payments to you from before May 2026/, { selector: 'span' }),
  ).toBeTruthy();
  cleanup();
  const partly = { records: { since: '2026-04-12', covers: 'partly' } };
  open(answerFor({}, '2026-04', partly));
  expect(await screen.findByText(/^Your records begin on Apr 12, 2026/)).toBeTruthy();
  cleanup();
  open(answerFor({}, '2026-04', { records: { since: '2026-05-02', covers: 'none' } }));
  expect(await screen.findByText(/^You have no records of this month/)).toBeTruthy();
  cleanup();
  open(answerFor({}, '2027-05', { missingAfter: '2027-05-16' }));
  expect(await screen.findByText(/^What repeats is worked out up to May 16, 2027/)).toBeTruthy();
});

it('keeps each currency to itself', async () => {
  const dollars = line(110, '2026-05-06', -7_700, car, { currency: 'USD', accountId: testId(3) });
  open(answerFor({ lines: [...base.lines, dollars] }));
  expect(await textOf('What is left')).toMatch(/\$2,547\.50/);
  fireEvent.click(await screen.findByRole('radio', { name: 'US dollars' }));
  await waitFor(async () => expect(await textOf('What is left')).toMatch(/77\.00/));
  expect(await textOf('Income')).toMatch(/No income is expected in May 2026/);
});

it('plans spending for a category', async () => {
  const changes = open();
  await region('What is left');
  press('Plan spending');
  await screen.findByRole('dialog', { name: 'Plan spending' });
  press('Add to plan');
  expect(await screen.findByText('Choose a category')).toBeTruthy();
  expect(changes).toEqual([]);
  await choose(/^Category/, /^Car/);
  type('Amount a month', '150');
  fireEvent.click(screen.getByRole('switch', { name: 'Roll over to the next month' }));
  press('Add to plan');
  await waitFor(() => expect(changes).toHaveLength(1));
  expect(changes).toMatchObject([
    {
      ...{ method: 'POST', path: '/api/plan/items' },
      body: {
        ...{ categoryId: car, target: 15_000, currency: 'CAD', startMonth: '2026-05' },
        ...{ rollover: true, once: false },
      },
    },
  ]);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('says at the category when that is planned already', async () => {
  const message = '“Groceries” is planned already and covers the same spending';
  open(answerFor(), { respond: () => refusal(409, 'category_planned', message) });
  await region('What is left');
  press('Plan spending');
  await choose(/^Category/, /^Food/);
  type('Amount a month', '150');
  press('Add to plan');
  expect(await screen.findAllByText(message)).toHaveLength(1);
  expect(screen.getByRole('dialog', { name: 'Plan spending' })).toBeTruthy();
});

it('sends only what was changed, with the version it was made from', async () => {
  const changes = open();
  await act('Groceries', 'Edit…');
  await screen.findByRole('dialog', { name: 'Edit Groceries' });
  type('Amount a month', '250');
  press('Save');
  await waitFor(() => expect(changes).toHaveLength(1));
  expect(changes[0]).toEqual({
    ...{ method: 'PATCH', path: `/api/plan/items/${testId(200)}` },
    body: { month: '2026-05', version: `v-${testId(200)}`, target: 25_000 },
  });
});

it('keeps the form open with the reason when the plan was changed elsewhere', async () => {
  const message = 'The plan was changed elsewhere meanwhile';
  open(answerFor(), { respond: () => refusal(409, 'plan_changed', message) });
  await act('Groceries', 'Edit…');
  await screen.findByRole('dialog', { name: 'Edit Groceries' });
  type('Amount a month', '250');
  press('Save');
  const form = await screen.findByRole('dialog', { name: 'Edit Groceries' });
  // Saving again would be refused again, so it says what does help.
  const why = `${message}. Close this and open it again to see how it is now.`;
  expect(await within(form).findByText(why)).toBeTruthy();
});

it('goes on after such a refusal once the form is opened again', async () => {
  let isElsewhere = false;
  const elsewhere = () => answerFor({ items: [item(200, { target: 30_000 })] });
  const changes = open(() => (isElsewhere ? elsewhere() : answerFor()), {
    respond: () => {
      if (isElsewhere) return null;
      isElsewhere = true;
      return refusal(409, 'plan_changed', 'The plan was changed elsewhere meanwhile');
    },
  });
  await act('Groceries', 'Edit…');
  await screen.findByRole('dialog', { name: 'Edit Groceries' });
  type('Amount a month', '250');
  press('Save');
  await screen.findByText(/Close this and open it again/);
  press('Cancel');
  fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await act('Groceries', 'Edit…');
  const amount = await screen.findByRole('textbox', { name: 'Amount a month' });
  expect((amount as HTMLInputElement).value).toBe('300.00');
  type('Amount a month', '250');
  press('Save');
  await waitFor(() => expect(changes).toHaveLength(2));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('says from when a new name holds', async () => {
  open(answerFor({ items: [item(200, { startMonth: '2026-03' })] }));
  await act('Groceries', 'Edit…');
  const form = await screen.findByRole('dialog', { name: 'Edit Groceries' });
  expect(form.textContent).toContain('The amounts of the months before stay as they are.');
  expect(form.textContent).toContain('A new name alone holds from March 2026 on.');
});

it('does not offer to count income in a split that money went out for', async () => {
  const split = { transactionId: testId(150), parentId: testId(150) };
  const parts = [
    line(151, '2026-05-06', -5_000, groceries, split),
    line(152, '2026-05-06', 2_000, null, { ...split, payeeName: 'Corner shop' }),
  ];
  open(answerFor({ lines: [...base.lines, ...parts] }));
  expect(await textOf('Income')).toMatch(/Corner shop.*\$20\.00/);
  expect(screen.queryByRole('button', { name: 'Count Corner shop as income' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Count Garage sale as income' })).toBeTruthy();
});

it('writes nothing after the changes are discarded', async () => {
  const changes = open();
  await act('Groceries', 'Edit…');
  await screen.findByRole('dialog', { name: 'Edit Groceries' });
  type('Amount a month', '250');
  press('Cancel');
  fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(changes).toEqual([]);
});

it('changes one month alone, releases what is left, and leaves a month out', async () => {
  const changes = open();
  const path = `/api/plan/items/${testId(200)}/months/2026-05`;
  const version = `v-${testId(200)}`;
  await act('Groceries', 'Change this month only…');
  await screen.findByRole('dialog', { name: 'Groceries in May 2026' });
  type('Amount for this month', '90');
  press('Save');
  await waitFor(() => expect(changes).toHaveLength(1));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await act('Groceries', 'Release what is left');
  await waitFor(() => expect(changes).toHaveLength(2));
  await act('Groceries', 'Leave out this month');
  await waitFor(() => expect(changes).toHaveLength(3));
  expect(changes.map(({ body }) => body)).toEqual([
    { version, target: 9_000 },
    { version, released: true },
    { version, skipped: true },
  ]);
  expect(new Set(changes.map((each) => each.path))).toEqual(new Set([path]));
});

it('puts back an item that was left out of the month', async () => {
  const month = { month: '2026-05', target: null, rolloverIn: null, released: false };
  const changes = open(
    answerFor({ items: [item(200, { months: [{ ...month, skipped: true }] })] }),
  );
  expect(await textOf('Planned spending')).toMatch(/Groceries is left out of this month/);
  press('Put Groceries back');
  await waitFor(() => expect(changes).toMatchObject([{ body: { skipped: false } }]));
});

it('keeps the focus on what was changed, wherever that is afterwards', async () => {
  const focused = () => document.activeElement?.getAttribute('aria-label');
  const month = { month: '2026-05', target: null, rolloverIn: null, released: false };
  const skipped = [item(200, { months: [{ ...month, skipped: true }] })];
  const counted = base.lines.map((each) =>
    each.id === testId(103) ? { ...each, planSection: 'income' as const } : each,
  );
  let source: Partial<PlanSource> = {};
  let next: Partial<PlanSource> = {};
  open(() => answerFor(source), {
    respond: () => {
      source = next;
      return null;
    },
  });
  await region('Income');

  next = { items: skipped };
  screen.getByRole('button', { name: 'Actions for Groceries' }).focus();
  await act('Groceries', 'Leave out this month');
  await waitFor(() => expect(focused()).toBe('Put Groceries back'));
  // A change from this month on makes another row of an item.
  next = { items: [item(201)] };
  press('Put Groceries back');
  await waitFor(() => expect(focused()).toBe('Actions for Groceries'));

  next = { ...next, lines: counted };
  screen.getByRole('button', { name: 'Count Garage sale as income' }).focus();
  press('Count Garage sale as income');
  await waitFor(() => expect(focused()).toBe('Stop counting Garage sale as income'));
  next = { ...next, lines: base.lines };
  press('Stop counting Garage sale as income');
  await waitFor(() => expect(document.activeElement?.textContent).toBe('Not counted (1)'));
});

it('says before an item goes what counts nowhere after that', async () => {
  const over = [item(200, { startMonth: '2026-04', target: 1_000, rollover: true })];
  const lines = [...base.lines, line(120, '2026-04-20', -8_000, groceries)];
  const changes = open(answerFor({ items: over, lines }));
  expect(await textOf('Planned spending')).toMatch(/\$70\.00 was already spent last month/);
  await act('Groceries', 'Edit…');
  await screen.findByRole('dialog', { name: 'Edit Groceries' });
  expect(screen.queryByRole('status')).toBeNull();
  fireEvent.click(screen.getByRole('switch', { name: 'Roll over to the next month' }));
  expect((await screen.findByText(/counts in no month/)).textContent).toMatch(/\$70\.00/);
  press('Cancel');
  fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  await act('Groceries', 'Take out of the plan…');
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog.textContent).toMatch(/It goes from May 2026 on\. The months before stay/);
  expect(dialog.textContent).toMatch(
    /The \$70\.00 that it was over before then counts in no month/,
  );
  press('Take out');
  await waitFor(() => expect(changes).toHaveLength(1));
  expect(changes[0]).toMatchObject({
    ...{ method: 'DELETE', path: `/api/plan/items/${testId(200)}` },
    body: { month: '2026-05', version: `v-${testId(200)}` },
  });
});

it('points at two items for the same spending', async () => {
  open(answerFor({ items: [item(200), item(201, { name: 'Weekly shop' })] }));
  const section = await textOf('Planned spending');
  expect(section).toMatch(/Weekly shop covers some of the same spending/);
  expect(section).toMatch(/Groceries covers some of the same spending/);
});

it('counts a one-off as income, and stops counting a bill, on the word of the owner', async () => {
  const changes = open();
  await region('Income');
  press('Count Garage sale as income');
  await waitFor(() => expect(changes).toHaveLength(1));
  await waitFor(() =>
    expect(
      screen
        .getByRole('button', { name: 'Stop counting Roofer as a bill' })
        .hasAttribute('disabled'),
    ).toBe(false),
  );
  press('Stop counting Roofer as a bill');
  await waitFor(() => expect(changes).toHaveLength(2));
  expect(changes).toEqual([
    {
      ...{ method: 'PUT', path: `/api/plan/transactions/${testId(103)}` },
      body: { section: 'income', before: null },
    },
    {
      ...{ method: 'PUT', path: `/api/plan/transactions/${testId(104)}` },
      body: { section: null, before: 'bill' },
    },
  ]);
});

it('plans with an income of the owner, and goes back to the records when it is emptied', async () => {
  const changes = open(answerFor({ customIncome: new Map([['CAD', 250_000]]) }));
  expect(await textOf('Income')).toMatch(
    /An amount of your own\. Your records add up to \$3,000\.00/,
  );
  press('Use another amount');
  await screen.findByRole('dialog', { name: 'Income of May 2026' });
  type('Income to plan with', '');
  press('Save');
  await waitFor(() => expect(changes).toHaveLength(1));
  expect(changes[0]).toEqual({
    ...{ method: 'PATCH', path: '/api/plan/months/2026-05' },
    body: { currency: 'CAD', customIncome: null, version: 'v-month' },
  });
});

const average: PlanSettings = {
  ...defaultSettings('CAD'),
  ...{ otherSpendingMode: 'average', averageMonths: 6, bufferPercent: 10 },
};
it('names the months of an average, and says when there are fewer or none', async () => {
  const lines = [
    line(130, '2026-03-05', -10_000, car),
    line(131, '2026-04-05', -20_000, car),
    line(132, '2026-04-06', -500, groceries),
  ];
  const source = { lines, settings: [average], since: '2026-03-01' };
  open(answerFor(source, '2026-06'));
  const text = await textOf('Other spending');
  expect(text).toMatch(/\$150\.00 on average, and \$15\.00 on top/);
  expect(text).toMatch(/You asked for 6 months\. Your records cover 2 finished months in full/);
  const months = screen.getByRole('list', { name: 'Months of the average' });
  expect(months.textContent).toBe('March 2026 $100.00April 2026 $200.00');
  cleanup();
  open(answerFor({ ...source, since: '2026-05-02' }, '2026-06'));
  expect(await textOf('Other spending')).toMatch(/There is no average yet/);
});

it('changes how other spending is estimated', async () => {
  const changes = open(answerFor({ settings: [average] }, '2026-06'));
  await region('Other spending');
  press('Change the estimate');
  await screen.findByRole('dialog', { name: 'Other spending to expect' });
  fireEvent.click(screen.getByRole('radio', { name: 'An amount' }));
  press('Save');
  expect(await screen.findByText('Enter an amount')).toBeTruthy();
  type('Amount a month', '400');
  press('Save');
  await waitFor(() => expect(changes).toHaveLength(1));
  expect(changes[0]).toEqual({
    ...{ method: 'PUT', path: '/api/plan/settings' },
    body: {
      ...{ currency: 'CAD', version: 'v-settings', otherSpendingMode: 'custom' },
      ...{ otherSpendingAmount: 40_000, averageMonths: 6, bufferPercent: 10 },
    },
  });
});

const planLine = (one: LedgerLine | undefined, fromGoals = 0): PlanLine => {
  if (!one) throw new Error('No line');
  return {
    ...one,
    counted: -one.amount - fromGoals,
    fromGoals,
    toGoals: 0,
    canBeBill: one.amount < 0,
  };
};
it('opens the lines of a figure, and counts one of them as a bill', async () => {
  const changes = open(answerFor(), {
    path: `/plan?open=other&key=${car}`,
    lines: [planLine(base.lines[1])],
  });
  const panel = await screen.findByRole('dialog', { name: 'Car' });
  expect((await within(panel).findByText(/went out, 1 line/)).textContent).toBeTruthy();
  expect(within(panel).getByText('That list shows splits whole.')).toBeTruthy();
  const link = within(panel).getByRole('link', { name: 'Open in Transactions' });
  const query = decodeURIComponent(link.getAttribute('href') ?? '');
  expect(query).toContain(car);
  expect(query).toContain('2026-05-01');
  fireEvent.click(await within(panel).findByRole('button', { name: 'Count Payee 102 as a bill' }));
  await waitFor(() => expect(changes).toHaveLength(1));
  expect(changes[0]).toEqual({
    ...{ method: 'PUT', path: `/api/plan/transactions/${testId(102)}` },
    body: { section: 'bill', before: null },
  });
});

it('says that the names could not load, and does not call everything uncategorised', async () => {
  open();
  const plain = globalThis.fetch;
  let isDown = true;
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) =>
    isDown && input.startsWith('/api/reference')
      ? refusal(400, 'down', 'The names could not be read')
      : plain(input, init),
  );
  expect((await screen.findByRole('alert')).textContent).toContain('The names could not be read');
  expect(document.body.textContent).not.toContain('Uncategorised');
  isDown = false;
  press('Try again');
  expect(await textOf('Other spending')).toMatch(/Car1 line/);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('calls only what has no category uncategorised', async () => {
  const unknown = testId(19);
  const lines = [line(101, '2026-05-02', -3_000, null), line(102, '2026-05-03', -1_250, unknown)];
  open(answerFor({ lines, items: [], categoryPaths: new Map([[unknown, [unknown]]]) }), {
    path: '/plan?open=other&key=none',
    lines: lines.map((one) => planLine(one)),
  });
  const panel = await screen.findByRole('dialog', { name: 'Uncategorised' });
  const rows = (await within(panel).findAllByRole('row')).map(({ textContent }) => textContent);
  expect(rows.filter((text) => text?.includes('Uncategorised'))).toHaveLength(1);
  const groups = screen.getByText('Other spending', { selector: 'h2' }).closest('section');
  expect(groups?.textContent?.match(/Uncategorised/g)).toHaveLength(1);
});

it('calls a category whose name is not known "A category", where a button needs a name', async () => {
  const unknown = testId(19);
  const path = { rootCategoryId: unknown, categoryPath: [unknown] };
  const lines = [line(101, '2026-05-02', -3_000, unknown, path)];
  open(answerFor({ lines, items: [], categoryPaths: new Map([[unknown, [unknown]]]) }));
  const other = await region('Other spending');
  expect(within(other).getByRole('button', { name: /^A category/ })).toBeTruthy();
  expect(other.textContent).not.toContain('Uncategorised');
});

it('asks for more lines only once the ones above are up to date', async () => {
  const list = serveLongList((id) => planLine(line(id, '2026-05-03', -100, car)), {
    total: { currency: 'CAD', amount: 20_100, count: 201 },
  });
  open(answerFor(), {
    path: `/plan?open=other&key=${car}`,
    lines: ({ query }) => list.answer(query),
  });
  const panel = await screen.findByRole('dialog', { name: 'Car' });
  await within(panel).findByText('Payee 1000');
  await list.startRefresh();
  scrollToEnd(within(panel).getByRole('grid'));
  await within(panel).findByText('Loading more rows…');
  expect(list.asked).toEqual([null, null]);
  list.finish();
  await within(panel).findByText('Payee 2000');
  expect(list.asked).toEqual([null, null, 'next']);
});

it('says that a link leads to nothing, without blaming the server', async () => {
  const lines = refusal(400, 'validation', 'Some of the values sent are not valid');
  open(answerFor(), { path: '/plan?open=other&key=bogus', lines });
  const panel = await screen.findByRole('dialog', { name: 'Other spending' });
  expect(await within(panel).findByText('Nothing is under this link')).toBeTruthy();
  expect(within(panel).queryByRole('alert')).toBeNull();
  expect(within(panel).queryByRole('button', { name: 'Try again' })).toBeNull();
});

it('says when the register would show something else', async () => {
  // Paid from a goal in part, so the register has another amount than the plan.
  const purchases = [{ transactionId: testId(102), amount: 250 }];
  open(answerFor({ purchases }), {
    path: `/plan?open=other&key=${car}`,
    lines: [planLine(base.lines[1], 250)],
  });
  const panel = await screen.findByRole('dialog', { name: 'Car' });
  expect(await within(panel).findByText(/also has lines or amounts that do not/)).toBeTruthy();
  expect(panel.textContent).toMatch(/\$2\.50 from a goal/);
});
