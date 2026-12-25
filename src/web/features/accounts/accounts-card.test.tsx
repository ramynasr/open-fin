import { cleanup, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { groupAccounts, type ListedAccount } from '@/shared/accounts';
import { anyAmount, loadCard } from '@/web/features/overview/testing';
import { testId } from '@/web/lib/testing';
import { stubServer, testAccount } from './testing';

const base = [
  testAccount(1, 'Everyday', { balance: 250000 }),
  testAccount(4, 'Savings', { balance: 1000000 }),
  testAccount(3, 'Travel card', {
    ...{ kind: 'credit', type: 'credit_card', currency: 'USD', balance: -4500 },
  }),
];
const serve = (accounts: ListedAccount[]) =>
  stubServer(() => ({ groups: groupAccounts(accounts), hiddenCount: 1 }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('has each kind with its subtotal, and its accounts, which lead to their pages', async () => {
  serve(base);
  const card = await loadCard('accounts');
  expect(card.textContent).toMatch(/Cash\$12,500\.00Everyday\$2,500\.00Savings\$10,000\.00/);
  expect(card.textContent).toMatch(/Credit-US\$45\.00Travel card-US\$45\.00/);
  const link = within(card).getByRole('link', { name: 'Everyday' });
  expect(link.getAttribute('href')).toBe(`/accounts/${testId(1)}`);
});

it('has four of a kind at most, and says how many more there are', async () => {
  serve([1, 2, 3, 4, 5, 6].map((number) => testAccount(number, `Account ${number}`)));
  const card = await loadCard('accounts');
  expect(within(card).getAllByRole('listitem')).toHaveLength(4);
  expect(card.textContent).toMatch(/and 2 more/);
});

it('says what will be there without accounts', async () => {
  serve([]);
  expect((await loadCard('accounts')).textContent).toMatch(/No accounts yet/);
});

it('hides every amount', async () => {
  serve(base);
  expect((await loadCard('accounts', { isHidden: true })).textContent).not.toMatch(anyAmount);
});
