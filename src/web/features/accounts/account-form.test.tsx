import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { today } from '@/shared/dates';
import { AccountFormDialog } from './account-form';
import { refusal, stubServer, testAccount, testId } from './testing';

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
      body: { name: 'Travel card', openingBalance: -2_500, openingDate: '2026-01-05' },
    },
  ]);
});
