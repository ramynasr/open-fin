import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { renderWithReference, testId } from '@/web/lib/testing';
import { PrivacyProvider } from './money';
import { TransactionChoice, useTransactionSearch } from './transaction-choice';

afterEach(cleanup);

const bakery = {
  ...{ id: testId(310), date: '2026-04-05', amount: -4500, accountId: testId(1) },
  name: 'Harbour Bakery',
};
const answered = { isPending: false, error: null, refetch: () => {} };

function Choice({ found }: { found: (typeof bakery)[] }) {
  const search = useTransactionSearch();
  return (
    <>
      <TransactionChoice
        search={search}
        hint="Every account"
        label="Transactions"
        source={answered}
        found={found}
        currency="CAD"
        empty="None"
      />
      <output>{search.chosenOf(found)?.id ?? 'nothing'}</output>
    </>
  );
}

it('names two transactions of one payee on one day by their account and amount', () => {
  const found = [
    bakery,
    { ...bakery, id: testId(311), amount: -900 },
    { ...bakery, id: testId(312), accountId: testId(2) },
  ];
  renderWithReference(<Choice found={found} />);
  const day = 'Harbour Bakery, Apr 5, 2026';
  for (const rest of ['Everyday -$45.00', 'Everyday -$9.00', 'Old savings -$45.00']) {
    expect(screen.getByRole('radio', { name: `${day} ${rest}` })).toBeTruthy();
  }
});

it('says no amount in a name while amounts are hidden', () => {
  renderWithReference(
    <PrivacyProvider hidden>
      <Choice found={[bakery]} />
    </PrivacyProvider>,
  );
  const name = 'Harbour Bakery, Apr 5, 2026 Everyday Amount hidden';
  expect(screen.getByRole('radio', { name })).toBeTruthy();
});

it('takes the choice back when the search changes, and lets one choose again', () => {
  renderWithReference(<Choice found={[bakery]} />);
  const radio = screen.getByRole<HTMLInputElement>('radio');
  fireEvent.click(radio);
  expect(screen.getByRole('status').textContent).toBe(bakery.id);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'b' } });
  expect(radio.checked).toBe(false);
  expect(screen.getByRole('status').textContent).toBe('nothing');
  fireEvent.click(radio);
  expect(screen.getByRole('status').textContent).toBe(bakery.id);
});
