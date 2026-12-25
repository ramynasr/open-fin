import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render } from '@testing-library/react';
import { type ReactNode, useState } from 'react';
import type { AccountRef, CategoryRef, Reference } from '@/shared/reference';
import { referenceQueryOptions } from './reference';

interface HeldProps<T> {
  initial: T;
  /** Told about every change, before the field gets it back. */
  onChange: (value: T) => void;
  children: (value: T, onChange: (value: T) => void) => ReactNode;
}

/** For tests: keeps the value of the field inside it, like a form does. */
export function Held<T>({ initial, onChange, children }: HeldProps<T>) {
  const [value, setValue] = useState(initial);
  return children(value, (next) => {
    onChange(next);
    setValue(next);
  });
}

/** An id that is easy to recognise when a test fails. */
export const testId = (number: number) =>
  `01890000-0000-7000-8000-${String(number).padStart(12, '0')}`;

const account = (id: number, name: string, rest: Partial<AccountRef> = {}): AccountRef => ({
  id: testId(id),
  name,
  kind: 'cash',
  type: 'chequing',
  currency: 'CAD',
  closed: false,
  hidden: false,
  sortOrder: id,
  ...rest,
});
const category = (
  id: number,
  name: string,
  parent: number | null,
  rest: Partial<CategoryRef> = {},
): CategoryRef => ({
  id: testId(id),
  name,
  parentId: parent === null ? null : testId(parent),
  kind: 'expense',
  colour: 'green',
  icon: null,
  hidden: false,
  systemKey: null,
  ...rest,
});

/** Accounts 1 to 9, categories 10 to 29, tags 30 to 39, payees from 40. */
export const testReference: Reference = {
  defaultCurrency: 'CAD',
  accounts: [
    account(1, 'Everyday'),
    account(2, 'Old savings', { type: 'savings', closed: true }),
    account(3, 'Travel card', { kind: 'credit', type: 'credit_card', currency: 'USD' }),
  ],
  categories: [
    category(10, 'Food', null),
    category(11, 'Groceries', 10),
    category(18, 'Bakeries', 11),
    category(12, 'Crêperies', 10),
    category(13, 'Car', null),
    category(14, 'Fuel', 13),
    category(15, 'Winter', 13, { hidden: true }),
    category(16, 'Pay', null, { kind: 'income' }),
    category(17, 'Transfers', null, { kind: 'transfer', systemKey: 'transfer' }),
  ],
  tags: [
    { id: testId(30), name: 'Cottage', colour: 'teal' },
    { id: testId(31), name: 'Work', colour: null },
  ],
  payees: [
    { id: testId(40), name: 'Harbour Bakery', usageCount: 12, defaultCategoryId: testId(11) },
    { id: testId(41), name: 'Northside Fuel', usageCount: 1, defaultCategoryId: null },
  ],
};

/** Renders with the reference data already there, so that nothing is requested. */
export function renderWithReference(children: ReactNode, client = new QueryClient()) {
  client.setQueryData(referenceQueryOptions.queryKey, testReference);
  return render(children, {
    wrapper: (props) => <QueryClientProvider client={client} {...props} />,
  });
}

/** Types into a field whose list opens on typing. `fireEvent.change` looks like browser autofill. */
export function typeInto(field: HTMLElement, text: string) {
  const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value') ?? {};
  set?.call(field, text);
  fireEvent(field, new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
}
