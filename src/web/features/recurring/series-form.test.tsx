import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Series } from '@/shared/recurring';
import { createQueryClient } from '@/web/lib/api';
import { referenceQueryOptions } from '@/web/lib/reference';
import { browserAhead, renderWithReference, testId, testReference } from '@/web/lib/testing';
import { refusal, type SentRequest, stubServer } from '../accounts/testing';
import { SeriesForm } from './series-form';
import { testSeries } from './testing';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-31T12:00:00') });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const [everyday] = testReference.accounts;
/** With a second account in the same currency, for a transfer. */
const reference = {
  ...testReference,
  accounts: [
    ...testReference.accounts,
    ...(everyday ? [{ ...everyday, id: testId(4), name: 'Savings' }] : []),
  ],
};

function open(
  series?: Series,
  answer: (request: SentRequest) => object | Promise<object> = () => testSeries(200),
) {
  const sent = stubServer((request) =>
    request.path.startsWith('/api/reference') ? reference : answer(request),
  );
  const saved = () => sent.filter(({ method }) => method !== 'GET');
  const onOpenChange = vi.fn();
  const client = createQueryClient();
  renderWithReference(<SeriesForm open onOpenChange={onOpenChange} series={series} />, client);
  act(() => void client.setQueryData(referenceQueryOptions.queryKey, reference));
  return { saved, onOpenChange, client };
}
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name, { exact: true });
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
/** Key by key, as every text on the way is read too. It begins with an empty field. */
function typeKeys(name: string, text: string) {
  fireEvent.focus(field(name));
  type(name, '');
  // Each key adds to what the field has by then, which it may have changed itself.
  for (const key of text) type(name, field(name).value + key);
  expect(field(name).value).toBe(text);
  fireEvent.blur(field(name));
}
const preview = () => screen.getByRole('status').textContent;
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
async function choose(picker: RegExp | string, option: string | RegExp) {
  fireEvent.click(screen.getByRole('combobox', { name: picker }));
  const item = await screen.findByRole('option', { name: option });
  // Without it, the select takes the click for the end of a drag.
  fireEvent.pointerDown(item);
  fireEvent.click(item);
  await waitFor(() => expect(screen.queryByRole('option')).toBeNull());
}

describe('the schedule', () => {
  it('is said in words with its next three dates while it changes', async () => {
    open();
    expect(preview()).toBe(
      'Every month on the 31st, or the last day of a shorter monthNext: Jan 31, 2027 · Feb 28, 2027 · Mar 31, 2027',
    );
    type('Days of the month', '1, 15');
    expect(preview()).toBe(
      'Every month on the 1st and 15thNext: Feb 1, 2027 · Feb 15, 2027 · Mar 1, 2027',
    );
    type('Every how many months', '3');
    type('First date', '2026-12-10');
    expect(preview()).toBe(
      'Every 3 months on the 1st and 15thNext: Mar 1, 2027 · Mar 15, 2027 · Jun 1, 2027',
    );
    type('Ends', '2027-03-05');
    expect(preview()).toMatch(/Next: Mar 1, 2027$/);
  });

  it('goes by weekday, by the week, on fixed days and once', async () => {
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Weekday' }));
    expect(preview()).toMatch(/^Every month on the last SundayNext: Jan 31, 2027 · Feb 28, 2027/);
    fireEvent.click(screen.getByRole('checkbox', { name: '1st' }));
    expect(preview()).toMatch(/^Every month on the 1st and last SundayNext: Jan 31, 2027 · Feb 7/);

    await choose('Repeats', 'By the week');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Friday' }));
    type('Every how many weeks', '2');
    expect(preview()).toMatch(/^Every 2 weeks on Friday and SundayNext: Jan 31, 2027 · Feb 12/);

    await choose('Repeats', 'On fixed days of the year');
    type('Days of the year', 'jan 15, 15 jul');
    expect(preview()).toMatch(/^Every year on January 15 and July 15Next: Jul 15, 2027/);

    await choose('Repeats', 'Once');
    expect(preview()).toBe('Once, on Jan 31, 2027Next: Jan 31, 2027');
    expect(screen.queryByLabelText('Ends')).toBeNull();
  });

  it('asks for what is missing instead of guessing', () => {
    open();
    type('Days of the month', '45');
    expect(preview()).toMatch(/^Fill in/);
    expect(field('Days of the month').validationMessage).toMatch(/1 to 31/);
    type('Every how many months', '121');
    expect(field('Every how many months').validationMessage).toMatch(/1 to 120/);
  });
});

describe('typed key by key', () => {
  /** What is saved after filling in the fields of one kind of schedule. */
  async function scheduleOf(fill: () => unknown) {
    const { saved } = open();
    type('Payee', 'Harbour Bakery');
    type('Amount', '12.50');
    await choose(/^Account: /, 'Everyday');
    await fill();
    press('Add');
    await waitFor(() => expect(saved()).toHaveLength(1));
    return saved()[0]?.body as object;
  }

  it.each([
    ['1, 15', [1, 15]],
    ['15, 1', [1, 15]],
    ['1 and last', [1, 31]],
  ])('the days %s are all saved', async (text, days) => {
    const body = await scheduleOf(() => typeKeys('Days of the month', text));
    expect(body).toMatchObject({ schedule: { every: 'month', interval: 1, days } });
  });

  it.each([
    ['By the day', { every: 'day', interval: 12 }, 'Every how many days', '12'],
    ['By the week', { every: 'week', interval: 12, weekdays: [0] }, 'Every how many weeks', '12'],
    ['By the month', { every: 'month', interval: 12, days: [31] }, 'Every how many months', '12'],
    ['By the year', { every: 'year', interval: 12 }, 'Every how many years', '12'],
    [
      'On fixed days of the year',
      { every: 'dates', dates: ['01-15', '03-01', '12-24'] },
      ...(['Days of the year', 'mar 1, jan 15, 24 dec'] as const),
    ],
  ])('a schedule %s is saved as it is written', async (kind, schedule, name, text) => {
    const body = await scheduleOf(async () => {
      if (kind !== 'By the month') await choose('Repeats', kind);
      typeKeys(name, text);
    });
    expect(body).toMatchObject({ schedule });
  });

  it('a date that happens once is saved', async () => {
    const body = await scheduleOf(async () => {
      await choose('Repeats', 'Once');
      typeKeys('Date', '2027-03-15');
    });
    expect(body).toMatchObject({ schedule: { every: 'once' }, startDate: '2027-03-15' });
  });

  it.each([
    ['keeps the days that were chosen', 1, 1],
    ['moves the days that follow it', 15, 12],
  ])('a first date %s', async (_, before, after) => {
    const schedule = { every: 'month', interval: 1, days: [before] } as const;
    const series = testSeries(200, {
      startDate: '2027-01-15',
      schedule: { ...schedule, days: [before] },
    });
    const { saved } = open(series);
    typeKeys('First date', '2027-03-12');
    expect(field('Days of the month').value).toBe(String(after));
    press('Save');
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0]?.body).toEqual({
      startDate: '2027-03-12',
      ...(after !== before && { schedule: { ...schedule, days: [after] } }),
    });
  });
});

it('takes the category of the payee that was typed, not of one on the way', async () => {
  const [bakery] = testReference.payees;
  if (!bakery) throw new Error('The test data has no payee');
  const { saved, client } = open();
  const names = [
    { ...bakery, id: testId(48), name: 'Lantern', defaultCategoryId: testId(10) },
    { ...bakery, id: testId(49), name: 'Lantern Loft', defaultCategoryId: testId(11) },
  ];
  act(
    () => void client.setQueryData(referenceQueryOptions.queryKey, { ...reference, payees: names }),
  );
  type('Amount', '5');
  await choose(/^Account: /, 'Everyday');
  typeKeys('Payee', 'Lantern Lof');
  expect(screen.getByRole('combobox', { name: /^Category: Uncategorised/ })).toBeTruthy();
  typeKeys('Payee', 'Lantern Loft');
  press('Add');
  await waitFor(() => expect(saved()).toHaveLength(1));
  expect(saved()[0]?.body).toMatchObject({ categoryId: testId(11) });
});

it('does not take the category of a transfer from the payee', async () => {
  const [bakery] = testReference.payees;
  if (!bakery) throw new Error('The test data has no payee');
  const { saved, client } = open();
  const payees = [{ ...bakery, name: 'Lantern Loft', defaultCategoryId: testId(17) }];
  act(() => void client.setQueryData(referenceQueryOptions.queryKey, { ...reference, payees }));
  type('Amount', '5');
  await choose(/^Account: /, 'Everyday');
  typeKeys('Payee', 'Lantern Loft');
  press('Add');
  await waitFor(() => expect(saved()).toHaveLength(1));
  expect(saved()[0]?.body).toMatchObject({ categoryId: null });
});

it.each([
  [testId(4), testSeries(200, { accountId: testId(4) })],
  [testId(4), testSeries(200, { kind: 'transfer', toAccountId: testId(4), categoryId: null })],
])('says that nothing is due while an account is closed', async (closedId, series) => {
  const { client } = open(series);
  expect(preview()).toMatch(/Next: /);
  const accounts = reference.accounts.map((each) => ({ ...each, closed: each.id === closedId }));
  act(() => void client.setQueryData(referenceQueryOptions.queryKey, { ...reference, accounts }));
  await waitFor(() => expect(preview()).toMatch(/Nothing is due while its account is closed$/));
  expect(preview()).not.toMatch(/Next: /);
  if (series.kind === 'transfer') return;
  await choose(/^Account: /, 'Everyday');
  expect(preview()).toMatch(/Next: /);
});

it('says to choose a new date too when a bill of a closed account moves to an open one', async () => {
  const hint = () => screen.queryByText(/saving dismisses it/);
  const once = { schedule: { every: 'once' }, accountId: testId(4) } as const;
  const { client } = open(testSeries(200, { ...once, startDate: '2027-01-20' }));
  const accounts = reference.accounts.map((each) => ({ ...each, closed: each.id === testId(4) }));
  act(() => void client.setQueryData(referenceQueryOptions.queryKey, { ...reference, accounts }));
  await waitFor(() => expect(preview()).toMatch(/Nothing is due while/));
  expect(hint()).toBeNull();
  await choose(/^Account: /, 'Everyday');
  expect(hint()).toBeTruthy();
  type('Date', '2027-02-20');
  expect(hint()).toBeNull();
});

describe('when the browser is a day ahead of the server', () => {
  it('starts on the day of the server, which is one of the next dates', () => {
    browserAhead();
    open();
    expect(field('First date').value).toBe('2026-04-30');
    expect(preview()).toMatch(/Next: Apr 30, 2026 · May 30, 2026 · Jun 30, 2026$/);
  });

  it('does not take what is due today for overdue', async () => {
    browserAhead();
    const once = { schedule: { every: 'once' }, accountId: testId(4) } as const;
    const { client } = open(testSeries(200, { ...once, startDate: '2026-04-30' }));
    const accounts = reference.accounts.map((each) => ({ ...each, closed: each.id === testId(4) }));
    act(() => void client.setQueryData(referenceQueryOptions.queryKey, { ...reference, accounts }));
    await waitFor(() => expect(preview()).toMatch(/Nothing is due while/));
    await choose(/^Account: /, 'Everyday');
    expect(preview()).toMatch(/Next: Apr 30, 2026$/);
    expect(screen.queryByText(/saving dismisses it/)).toBeNull();
  });
});

it('says that it is not added to an owner who has left the page', async () => {
  let answer = (_: object) => {};
  const { saved } = open(undefined, () => new Promise((resolve) => (answer = resolve)));
  type('Payee', 'Lantern Loft');
  type('Amount', '5');
  await choose(/^Account: /, 'Everyday');
  press('Add');
  await waitFor(() => expect(saved()).toHaveLength(1));
  cleanup();
  const told = vi.spyOn(toast, 'error');
  answer(refusal(422, 'x', 'Not like that'));
  await waitFor(() => expect(told).toHaveBeenCalled());
  expect(told.mock.calls[0]?.[0]).toBe('Lantern Loft is not added. Not like that');
});

it('cannot be changed while it is saved, and can be once that failed', async () => {
  let answer = (_: object) => {};
  const { saved } = open(testSeries(200), () => new Promise((resolve) => (answer = resolve)));
  type('Notes', 'New');
  press('Save');
  await waitFor(() => expect(saved()).toHaveLength(1));
  const isLocked = () => field('Notes').closest('fieldset')?.disabled;
  expect(isLocked()).toBe(true);
  answer(refusal(422, 'x', 'Not like that'));
  await screen.findByText('Not like that');
  expect(isLocked()).toBe(false);
  expect(field('Notes').value).toBe('New');
});

it('adds money going out below zero, and says what is missing first', async () => {
  const { saved, onOpenChange } = open();
  press('Add');
  await screen.findByText('Enter who it is with');
  expect(screen.getByText('Enter an amount')).toBeTruthy();
  expect(screen.getByText('Choose an account')).toBeTruthy();
  expect(saved()).toHaveLength(0);

  type('Payee', 'Harbour Bakery');
  type('Amount', '12.50');
  await choose(/^Account: /, 'Everyday');
  press('Add');
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(saved()).toEqual([
    {
      method: 'POST',
      path: '/api/recurring',
      body: {
        kind: 'bill',
        payeeName: 'Harbour Bakery',
        amount: -1250,
        accountId: testId(1),
        toAccountId: null,
        // From the payee.
        categoryId: testId(11),
        schedule: { every: 'month', interval: 1, days: [31] },
        startDate: '2027-01-31',
        endDate: null,
        matchMode: 'auto',
        name: null,
        notes: null,
        excludeFromPlan: false,
        excludeFromReports: false,
      },
    },
  ]);
});

it('needs both accounts for a transfer, and drops a category that is not for one', async () => {
  const { saved, onOpenChange } = open();
  type('Payee', 'Harbour Bakery');
  type('Amount', '20');
  fireEvent.click(screen.getByRole('radio', { name: 'Transfer' }));
  await choose(/^From account: /, 'Everyday');
  press('Add');
  await screen.findByText('Choose where the money goes');
  await choose(/^To account: /, 'Savings');
  press('Add');
  await waitFor(() => expect(onOpenChange).toHaveBeenCalled());
  expect(saved()[0]?.body).toMatchObject({
    ...{ kind: 'transfer', amount: -2000, categoryId: null },
    ...{ accountId: testId(1), toAccountId: testId(4) },
  });
});

it('keeps a transfer in one currency', async () => {
  open();
  fireEvent.click(screen.getByRole('radio', { name: 'Transfer' }));
  await choose(/^To account: /, /^Travel card/);
  // Another currency than what was chosen before, so that has to be chosen again.
  await choose(/^From account: /, 'Everyday');
  expect(screen.queryByRole('combobox', { name: /^To account: Travel card/ })).toBeNull();
  fireEvent.click(screen.getByRole('combobox', { name: /^To account: / }));
  expect(await screen.findByRole('option', { name: 'Savings' })).toBeTruthy();
  expect(screen.queryByRole('option', { name: /^Travel card/ })).toBeNull();
});

describe('editing', () => {
  it('asks for a schedule again that could not be read', async () => {
    const damaged = { schedule: null, startDate: '2026-02-31', problem: 'schedule_unreadable' };
    const { saved, onOpenChange } = open(testSeries(200, damaged as Partial<Series>));
    expect(preview()).toMatch(/^Fill in/);
    // The browser asks for the days, and the form for the date.
    expect(field('Days of the month').validity.valueMissing).toBe(true);
    press('Save');
    type('Days of the month', '5');
    press('Save');
    await screen.findByText('Enter a date');
    expect(saved()).toHaveLength(0);
    type('First date', '2026-02-05');
    press('Save');
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(saved()[0]?.body).toMatchObject({
      schedule: { every: 'month', interval: 1, days: [5] },
      startDate: '2026-02-05',
      amount: -120_000,
    });
  });

  it('sends only what changed', async () => {
    const { saved, onOpenChange } = open(testSeries(200));
    expect(field('Name').value).toBe('Rent');
    expect(field('Amount').value).toBe('1,200.00');
    // Money out stays money out.
    expect(screen.queryByRole('radio', { name: 'Income' })).toBeNull();
    type('Amount', '1300');
    press('Save');
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(saved()).toEqual([
      {
        method: 'PATCH',
        path: `/api/recurring/${testId(200)}`,
        body: { amount: -130_000 },
      },
    ]);
  });

  it('takes the end out of something that happens once, and only when asked', async () => {
    const series = testSeries(200, { schedule: { every: 'once' }, endDate: '2026-03-01' });
    const { saved } = open(series);
    type('Notes', 'New');
    press('Save');
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0]?.body).toEqual({ notes: 'New' });
    cleanup();
    const again = open(series);
    type('Ends', '');
    press('Save');
    await waitFor(() => expect(again.saved()).toHaveLength(1));
    expect(again.saved()[0]?.body).toEqual({ endDate: null });
  });

  it('sends nothing without a change, and says what the server refuses', async () => {
    const series = testSeries(200, { kind: 'income', amount: 500 });
    const { saved, onOpenChange } = open(series, () => refusal(422, 'x', 'Not like that') as never);
    expect(screen.queryByText('Kind')).toBeNull();
    await act(async () => press('Save'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(saved()).toHaveLength(0);
    type('Notes', 'New');
    press('Save');
    expect((await screen.findByRole('alert')).textContent).toBe('Not like that');
  });
});
