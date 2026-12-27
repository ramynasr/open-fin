import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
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

interface ChoiceProps {
  found: (typeof bakery)[];
  isPlaceholderData?: boolean;
}

function Choice({ found, isPlaceholderData = false }: ChoiceProps) {
  const search = useTransactionSearch();
  return (
    <>
      <TransactionChoice
        search={search}
        hint="Every account"
        label="Transactions"
        source={{ ...answered, isPlaceholderData }}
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

/** Out of reach of the mouse and the keyboard, and said to be loading. */
const isLocked = (element: Element) => element.closest('[inert][aria-busy=true]') !== null;

it('holds the rows of before until the new search is sent, and leaves the search field alone', async () => {
  renderWithReference(<Choice found={[bakery]} />);
  const radio = screen.getByRole('radio');
  const field = screen.getByRole<HTMLInputElement>('searchbox');
  field.focus();
  expect(isLocked(radio)).toBe(false);
  fireEvent.change(field, { target: { value: 'b' } });
  expect(isLocked(radio)).toBe(true);
  expect(field.closest('[inert]')).toBeNull();
  expect(document.activeElement).toBe(field);
  await waitFor(() => expect(isLocked(radio)).toBe(false));
  // The same search again, so these are its rows.
  fireEvent.change(field, { target: { value: 'b ' } });
  expect(isLocked(radio)).toBe(false);
});

it('holds the rows of before until those of the new search are here', () => {
  const { rerender } = renderWithReference(<Choice found={[bakery]} isPlaceholderData />);
  expect(isLocked(screen.getByRole('radio'))).toBe(true);
  expect(screen.getByRole('searchbox').closest('[inert]')).toBeNull();
  rerender(<Choice found={[bakery]} />);
  expect(isLocked(screen.getByRole('radio'))).toBe(false);
});

it('has nothing chosen once an answer lacks what was chosen', () => {
  const other = { ...bakery, id: testId(311), name: 'Quiet Otter' };
  const { rerender } = renderWithReference(<Choice found={[bakery, other]} />);
  fireEvent.click(screen.getByRole('radio', { name: /^Harbour/ }));
  expect(screen.getByRole('status').textContent).toBe(bakery.id);
  rerender(<Choice found={[other]} />);
  expect(screen.getByRole('status').textContent).toBe('nothing');
  expect(screen.queryByRole('radio', { checked: true })).toBeNull();
});

it('takes the choice back when the search changes, and lets one choose again', async () => {
  renderWithReference(<Choice found={[bakery]} />);
  const radio = screen.getByRole<HTMLInputElement>('radio');
  fireEvent.click(radio);
  expect(screen.getByRole('status').textContent).toBe(bakery.id);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'b' } });
  expect(radio.checked).toBe(false);
  expect(screen.getByRole('status').textContent).toBe('nothing');
  await waitFor(() => expect(isLocked(radio)).toBe(false));
  fireEvent.click(radio);
  expect(screen.getByRole('status').textContent).toBe(bakery.id);
});
