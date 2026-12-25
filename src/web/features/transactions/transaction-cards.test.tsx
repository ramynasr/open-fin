import { cleanup, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecentTransactions, TransactionTotals } from '@/shared/transactions';
import { stubServer } from '@/web/features/accounts/testing';
import { anyAmount, loadCard } from '@/web/features/overview/testing';
import { testReference } from '@/web/lib/testing';
import { testRow } from './testing';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('recent transactions', () => {
  const { accounts, categories } = testReference;
  const serve = (items: RecentTransactions['items']) =>
    stubServer(() => ({ items, accounts, categories }));

  it('has the rows as the register draws them, each in its own currency', async () => {
    const sent = serve([
      testRow(200),
      testRow(201, { currency: 'USD', status: 'pending' }),
      testRow(202, { amount: 5000, categoryId: null }),
    ]);
    const rows = within(await loadCard('recent')).getAllByRole('listitem');
    expect(rows.map(({ textContent }) => textContent)).toEqual([
      expect.stringMatching(/^Harbour Bakery.*Groceries-\$12\.50$/),
      expect.stringMatching(/^Harbour Bakery.*Groceries-US\$12\.50$/),
      expect.stringMatching(/^Harbour Bakery.*Uncategorised\$50\.00$/),
    ]);
    expect(within(rows[1] as HTMLElement).getByRole('img', { name: 'Pending' })).toBeTruthy();
    expect(
      sent.map(({ path }) => path),
      'everything comes with the rows',
    ).toEqual(['/api/transactions/recent']);
  });

  it('says what will be there without any', async () => {
    serve([]);
    expect((await loadCard('recent')).textContent).toMatch(/No transactions yet/);
  });

  it('hides every amount', async () => {
    serve([testRow(200)]);
    expect((await loadCard('recent', { isHidden: true })).textContent).not.toMatch(anyAmount);
  });
});

describe('to review', () => {
  const serve = (totals: Partial<TransactionTotals>) =>
    stubServer(() => ({ count: 0, partly: 0, currencies: [], ...totals }));
  const waiting = {
    count: 1234,
    currencies: [{ currency: 'CAD', count: 1234, in: 700, out: -9900, net: -9200 }],
  } satisfies Partial<TransactionTotals>;

  it('has the count, and leads to the view with them', async () => {
    serve(waiting);
    const card = await loadCard('to-review');
    expect(card.textContent).toMatch(/1,234 transactions.*CAD: in \$7\.00, out -\$99\.00/);
    const link = within(card).getByRole('link', { name: 'Go through them' });
    expect(link.getAttribute('href')).toBe('/transactions?view=review');
  });

  it('says so when nothing waits', async () => {
    serve({});
    expect((await loadCard('to-review')).textContent).toMatch(/Nothing to review/);
  });

  it('hides every amount', async () => {
    serve(waiting);
    expect((await loadCard('to-review', { isHidden: true })).textContent).not.toMatch(anyAmount);
  });
});
