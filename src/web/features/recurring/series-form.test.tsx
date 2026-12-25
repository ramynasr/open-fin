import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Series } from '@/shared/recurring';
import { createQueryClient } from '@/web/lib/api';
import { referenceQueryOptions } from '@/web/lib/reference';
import { renderWithReference, testId, testReference } from '@/web/lib/testing';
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

function open(series?: Series, answer: (request: SentRequest) => object = () => testSeries(200)) {
  const sent = stubServer((request) =>
    request.path.startsWith('/api/reference') ? reference : answer(request),
  );
  const saved = () => sent.filter(({ method }) => method !== 'GET');
  const onOpenChange = vi.fn();
  const client = createQueryClient();
  renderWithReference(<SeriesForm open onOpenChange={onOpenChange} series={series} />, client);
  act(() => void client.setQueryData(referenceQueryOptions.queryKey, reference));
  return { saved, onOpenChange };
}
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name, { exact: true });
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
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
