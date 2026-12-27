import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Choices } from './choices';
import { Money, PrivacyProvider } from './money';

afterEach(cleanup);

const rent = (value: string, amount: number, account?: string) => ({
  ...{ value, label: 'Rent, due Apr 5, 2026', title: 'Rent', detail: 'Due Apr 5, 2026', account },
  amount: <Money amount={amount} currency="CAD" />,
});
const list = (
  <Choices
    label="Series"
    source={{ isPending: false, error: null, refetch: () => {} }}
    choices={[rent('a', -120_000), rent('b', -4500), rent('c', -4500, 'Everyday')]}
    empty="None"
    value={null}
    onChange={() => {}}
  />
);

it('names each choice by its amount, and by its account when it has one', () => {
  render(list);
  for (const rest of ['-$1,200.00', '-$45.00', 'Everyday -$45.00']) {
    expect(screen.getByRole('radio', { name: `Rent, due Apr 5, 2026 ${rest}` })).toBeTruthy();
  }
});

it('says no amount in a name while amounts are hidden', () => {
  render(<PrivacyProvider hidden>{list}</PrivacyProvider>);
  const name = 'Rent, due Apr 5, 2026 Amount hidden';
  expect(screen.getAllByRole('radio', { name })).toHaveLength(2);
  expect(screen.queryByRole('radio', { name: /\d\.\d\d/ })).toBeNull();
});
