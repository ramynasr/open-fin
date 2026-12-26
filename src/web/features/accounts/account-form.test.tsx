import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Account, CurrencyUse } from '@/shared/accounts';
import { today } from '@/shared/dates';
import { browserAhead, testId } from '@/web/lib/testing';
import { AccountFormDialog } from './account-form';
import { refusal, stubServer, testAccount } from './testing';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(account?: ReturnType<typeof testAccount>) {
  const onOpenChange = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AccountFormDialog open account={account} onOpenChange={onOpenChange} />
    </QueryClientProvider>,
  );
  return onOpenChange;
}

const field = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name });
const fill = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
async function choose(name: string, option: string) {
  fireEvent.click(screen.getByRole('combobox', { name }));
  const item = await screen.findByRole('option', { name: option });
  // The list ignores a click that did not begin on it.
  fireEvent.pointerDown(item);
  fireEvent.click(item);
  await waitFor(() => expect(screen.queryByRole('option')).toBeNull());
}

const blank = {
  institution: null,
  creditLimit: null,
  interestRateBps: null,
  openingBalance: null,
  openingDate: today(),
};

it('creates an account in the chosen currency', async () => {
  const sent = stubServer(() => testAccount(1, 'Dollars'));
  const onOpenChange = open();
  fill('Name', 'Dollars');
  await choose('Currency', 'US dollar (USD)');
  fill('Opening balance', 'US$1,250.5');
  fill('Opening day', '2026-03-01');
  press('Add account');
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(sent).toEqual([
    {
      method: 'POST',
      path: '/api/accounts',
      body: {
        ...blank,
        name: 'Dollars',
        type: 'chequing',
        currency: 'USD',
        openingBalance: 125_050,
        openingDate: '2026-03-01',
      },
    },
  ]);
});

it('asks for a limit only where there is one, and forgets it with the type', async () => {
  const sent = stubServer(() => testAccount(1, 'Card'));
  open();
  fill('Name', 'Card');
  expect(screen.queryByRole('textbox', { name: 'Credit limit' })).toBeNull();
  expect(screen.queryByRole('textbox', { name: 'Interest rate, % a year' })).toBeNull();
  await choose('Type', 'Credit card');
  fill('Credit limit', '5000');
  fill('Interest rate, % a year', '19.99');
  await choose('Type', 'Mortgage');
  expect(screen.queryByRole('textbox', { name: 'Credit limit' })).toBeNull();
  press('Add account');
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toMatchObject({
    type: 'mortgage',
    creditLimit: null,
    interestRateBps: 1999,
  });
});

it('takes the opening balance of a debt as money owed', async () => {
  const sent = stubServer(() => testAccount(1, 'Card'));
  open();
  fill('Name', 'Card');
  fill('Opening balance', '40');
  await choose('Type', 'Credit card');
  expect(screen.getByRole('button', { name: 'Money out, change to in' })).toBeTruthy();
  press('Add account');
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toMatchObject({ openingBalance: -4_000 });
});

it('locks its fields while saving', async () => {
  const isLocked = () => field('Name').closest('fieldset')?.disabled;
  let finish = (_: Response) => {};
  stubServer(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  open();
  fill('Name', 'Dollars');
  press('Add account');
  await waitFor(() => expect(isLocked()).toBe(true));
  finish(refusal(422, 'broken', 'Not today'));
  await screen.findByText('Not today');
  expect(isLocked()).toBe(false);
  expect(field('Name').value).toBe('Dollars');
});

it('keeps the direction of an opening balance that the owner chose', async () => {
  const sent = stubServer(() => testAccount(1, 'Line'));
  open();
  fill('Name', 'Line');
  fill('Opening balance', '40');
  press('Money in, change to out');
  await choose('Type', 'Line of credit');
  expect(screen.getByRole('button', { name: 'Money out, change to in' })).toBeTruthy();
  press('Add account');
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toMatchObject({ openingBalance: -4_000 });
});

it('starts again after saving one of several', async () => {
  const sent = stubServer(() => testAccount(1, 'First'));
  const onOpenChange = open();
  fill('Name', 'First');
  fill('Institution', 'Copper Loon Bank');
  await choose('Type', 'Credit card');
  fill('Opening balance', '40');
  press('Save and add another');
  await waitFor(() => expect(field('Name').value).toBe(''));
  expect(field('Opening balance').value).toBe('');
  expect(field('Opening day').value).toBe(today());
  expect(field('Institution').value).toBe('');
  expect(screen.getByRole('button', { name: 'Money in, change to out' })).toBeTruthy();
  expect(document.activeElement).toBe(field('Name'));
  expect(onOpenChange).not.toHaveBeenCalled();

  fill('Name', 'Second');
  press('Add account');
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]?.body).toMatchObject({ ...blank, name: 'Second', type: 'chequing' });
});

it('sends nothing without a name, or without the day of an opening balance', async () => {
  const sent = stubServer(() => null);
  open();
  fill('Opening balance', '10');
  fill('Opening day', '');
  press('Add account');
  expect(await screen.findByText('Enter a name')).toBeTruthy();
  expect(screen.getByText('Choose the day this balance is from')).toBeTruthy();
  expect(field('Name').getAttribute('aria-invalid')).toBe('true');
  expect(sent).toEqual([]);
});

it('edits what is there, and says why the server refused', async () => {
  const sent = stubServer(() => refusal(422, 'balance_known', 'That balance is already known.'));
  const onOpenChange = open(
    testAccount(7, 'Card', {
      type: 'credit_card',
      kind: 'credit',
      creditLimit: 500_000,
      openingBalance: -2_500,
      openingDate: '2026-01-05',
    }),
  );
  expect(field('Credit limit').value).toBe('5,000.00');
  expect(field('Opening balance').value).toBe('25.00');
  expect(screen.queryByRole('button', { name: 'Save and add another' })).toBeNull();
  fill('Name', 'Travel card');
  press('Save');
  expect((await screen.findByRole('alert')).textContent).toBe('That balance is already known.');
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(sent).toMatchObject([
    {
      method: 'PATCH',
      path: `/api/accounts/${testId(7)}`,
      body: { name: 'Travel card' },
    },
  ]);
  // A second try sends the same again.
  press('Save');
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]?.body).toEqual({ name: 'Travel card' });
});

describe('an edit sends only what changed, because the rest may be newer on the server', () => {
  const card: Partial<Account> = {
    ...({ type: 'credit_card', kind: 'credit' } as const),
    ...{ creditLimit: 200_000, interestRateBps: 1999 },
    ...{ openingBalance: -50_000, openingDate: '2026-01-05' },
  };
  async function bodyAfter(account: ReturnType<typeof testAccount>, change: () => unknown) {
    const sent = stubServer(() => account);
    const onOpenChange = open(account);
    await change();
    press('Save');
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    return sent.map(({ body }) => body);
  }

  it('leaves out an opening balance and a limit that were not touched', async () => {
    const change = () => fill('Name', 'Travel card');
    expect(await bodyAfter(testAccount(7, 'Card', card), change)).toEqual([
      { name: 'Travel card' },
    ]);
  });

  it('does not take away an opening balance added since', async () => {
    const change = () => fill('Name', 'Bills');
    expect(await bodyAfter(testAccount(7, 'Everyday'), change)).toEqual([{ name: 'Bills' }]);
  });

  it('keeps the opening balance and its day together', async () => {
    const change = () => fill('Opening day', '2026-02-01');
    expect(await bodyAfter(testAccount(7, 'Card', card), change)).toEqual([
      { openingBalance: -50_000, openingDate: '2026-02-01' },
    ]);
  });

  it('asks for the balance of a new opening day', async () => {
    const sent = stubServer(() => null);
    const onOpenChange = open(testAccount(7, 'Everyday'));
    fill('Opening day', '2026-02-01');
    press('Save');
    expect(await screen.findByText('Enter the balance of this day')).toBeTruthy();
    expect(field('Opening balance').getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(field('Opening balance'));
    expect(sent).toEqual([]);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('takes away what the new type does not have', async () => {
    const change = async () => {
      fill('Credit limit', '9000');
      await choose('Type', 'Chequing');
    };
    expect(await bodyAfter(testAccount(7, 'Card', card), change)).toEqual([
      { type: 'chequing', creditLimit: null, interestRateBps: null },
    ]);
  });

  it('sends nothing when nothing changed', async () => {
    expect(await bodyAfter(testAccount(7, 'Card', card), () => {})).toEqual([]);
  });
});

describe('another currency for an account with transactions', () => {
  const everyday = testAccount(7, 'Everyday', { transactionCount: 1_200 });
  /** A server that wants it confirmed. */
  const strict = (use: CurrencyUse = { transactions: 1_200, transfers: 2 }) =>
    stubServer(({ body }) =>
      (body as { currencyConfirmed?: boolean }).currencyConfirmed
        ? { ...everyday, currency: 'USD' }
        : refusal(409, 'currency_in_use', 'Confirm it first', use),
    );
  async function change() {
    const onOpenChange = open(everyday);
    fill('Name', 'Dollars');
    await choose('Currency', 'US dollar (USD)');
    press('Save');
    return { onOpenChange, question: await screen.findByRole('alertdialog') };
  }

  it('says what happens, and is saved once that is confirmed', async () => {
    const sent = strict();
    const { onOpenChange, question } = await change();
    expect(question.textContent).toContain('Change the currency of Everyday?');
    expect(question.textContent).toContain(
      'All 1,200 of its transactions keep their figures and are then in USD.',
    );
    expect(question.textContent).toContain('2 linked transfers are then between two currencies');
    expect(screen.queryByText('Confirm it first')).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();

    press('Change currency');
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(sent.map(({ body }) => body)).toEqual([
      { name: 'Dollars', currency: 'USD' },
      { name: 'Dollars', currency: 'USD', currencyConfirmed: true },
    ]);
  });

  it('names no transfers where there are none', async () => {
    strict({ transactions: 1, transfers: 0 });
    const { question } = await change();
    expect(question.textContent).toContain('Its only transaction keeps its figure');
    expect(question.textContent).not.toMatch(/transfer|bin|recurring/);
  });

  it.each([
    [
      { transactions: 1, inBin: 1 },
      'Its only transaction, which is in the bin, keeps its figure and is then in USD.',
    ],
    [
      { transactions: 3, inBin: 3 },
      'All 3 of its transactions, which are all in the bin, keep their figures and are then in USD.',
    ],
    [
      { transactions: 4, inBin: 1 },
      'All 4 of its transactions, 1 of them in the bin, keep their figures and are then in USD.',
    ],
    [
      { transactions: 4, unequalTransfers: 1 },
      '1 linked transfer is then in one currency, with two amounts that differ.',
    ],
    [
      { transactions: 4, reopened: 1 },
      '1 payment of a recurring item no longer counts, as the currencies then differ, so its date is open again.',
    ],
    [
      { transactions: 4, reopened: 3 },
      '3 payments of recurring items no longer count, as the currencies then differ, so their dates are open again.',
    ],
  ])('says what else it means: %o', async (use, text) => {
    strict({ transfers: 0, ...use });
    const { question } = await change();
    expect(question.textContent).toContain(text);
  });

  it('goes back to the form when the owner cancels, and asks again', async () => {
    const sent = strict();
    const { onOpenChange, question } = await change();
    fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(field('Name').value).toBe('Dollars');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    press('Save');
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
  });

  it('says in the form why the server refused it after all', async () => {
    stubServer(({ body }) =>
      (body as { currencyConfirmed?: boolean }).currencyConfirmed
        ? refusal(422, 'used_by_goals', 'Everyday is used by Bike')
        : refusal(409, 'currency_in_use', 'Confirm it first', { transactions: 1, transfers: 0 }),
    );
    await change();
    press('Change currency');
    expect(await screen.findByText('Everyday is used by Bike')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });
});

it('opens an account on the day of the server, and on no later one', () => {
  browserAhead();
  open();
  const day = field('Opening day');
  expect(day.value).toBe('2026-04-30');
  fill('Opening day', '2026-05-01');
  expect(day.validationMessage).toBe('Enter a date on or before Apr 30, 2026');
});
