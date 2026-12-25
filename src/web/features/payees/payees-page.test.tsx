import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PayeeItem } from '@/shared/payees';
import type { Usage } from '@/shared/records';
import { testId } from '@/web/lib/testing';
import { act, choose, openPage, press, refusal, unused } from '../records/testing';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const [fuel, bakery, northside] = [14, 40, 41].map(testId);
const payee = (id: number, name: string, rest: Partial<PayeeItem> = {}): PayeeItem => ({
  ...{ id: testId(id), name, usageCount: 0, defaultCategoryId: null, lastUsed: null },
  ...rest,
});
const list = [
  payee(40, 'Harbour Bakery', {
    ...{ usageCount: 12, lastUsed: '2026-03-04' },
    defaultCategoryId: testId(11),
  }),
  payee(41, 'Northside Fuel', { usageCount: 1, lastUsed: '2026-05-06' }),
  payee(42, 'Quiet Kiosk'),
];

const open = (usage: Partial<Usage> = {}, payees: () => unknown = () => list) =>
  openPage('/settings/payees', ({ method, path }) => {
    if (method !== 'GET') return null;
    return path.endsWith('/usage') ? { ...unused, ...usage } : payees();
  });
/** The names in the order of the table. */
const names = () =>
  screen
    .getAllByRole('button', { name: /^Actions for / })
    .map((button) => button.getAttribute('aria-label')?.replace('Actions for ', ''));

it('lists payees with their category and last use, and sorts by them', async () => {
  open();
  const row = (await screen.findByText('Harbour Bakery')).closest('tr') as HTMLElement;
  expect(await within(row).findByText('Groceries')).toBeTruthy();
  expect(within(row).getByText(/Mar.*2026/)).toBeTruthy();
  const link = within(row).getByRole('link', { name: '12 transactions with Harbour Bakery' });
  expect(link.getAttribute('href')).toBe(`/transactions?payee=${bakery}`);
  expect(names()).toEqual(['Harbour Bakery', 'Northside Fuel', 'Quiet Kiosk']);
  press('Last used');
  expect(names()).toEqual(['Northside Fuel', 'Harbour Bakery', 'Quiet Kiosk']);
  press('Transactions');
  expect(names()).toEqual(['Harbour Bakery', 'Northside Fuel', 'Quiet Kiosk']);
});

it('draws only the rows in view of thousands', async () => {
  const many = Array.from({ length: 5000 }, (_, index) => payee(100 + index, `Shop ${index}`));
  open({}, () => many);
  await screen.findByText('Shop 0');
  expect(names().length).toBeLessThan(100);
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search payees' }), {
    target: { value: 'shop 4999' },
  });
  expect(names()).toEqual(['Shop 4999']);
});

it('renames a payee and gives it a default category', async () => {
  const changes = open();
  await act('Northside Fuel', 'Edit…');
  const name = await screen.findByRole('textbox', { name: 'Name' });
  fireEvent.change(name, { target: { value: 'Northside' } });
  await choose(/^Default category/, /^Fuel/);
  press('Save');
  await waitFor(() =>
    expect(changes).toMatchObject([
      {
        path: `/api/payees/${northside}`,
        body: { name: 'Northside', defaultCategoryId: fuel },
      },
    ]),
  );
});

it('takes the default category away', async () => {
  const changes = open();
  await act('Harbour Bakery', 'Edit…');
  await choose(/^Default category: Groceries/, /^Uncategorised/);
  press('Save');
  await waitFor(() => expect(changes).toMatchObject([{ body: { defaultCategoryId: null } }]));
});

it('merges several into one, and leaves out what a search hides', async () => {
  const changes = open();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Quiet Kiosk' }));
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search payees' }), {
    target: { value: 'r' },
  });
  for (const name of ['Harbour Bakery', 'Northside Fuel']) {
    fireEvent.click(screen.getByRole('checkbox', { name: `Select ${name}` }));
  }
  press('Merge into one…');
  await choose(/^Payee/, /^Northside Fuel/);
  press('Merge');
  await waitFor(() =>
    expect(changes).toMatchObject([
      { path: '/api/payees/merge', body: { fromIds: [bakery], toId: northside } },
    ]),
  );
});

it('says what happens to the transactions of a deleted payee', async () => {
  const changes = open({ transactions: 12, rules: 2 });
  await act('Harbour Bakery', 'Delete…');
  expect(await screen.findByText('Used by 12 transactions and 2 rules.')).toBeTruthy();
  expect(screen.getByText(/^Those transactions stay\. Without a payee/)).toBeTruthy();
  press('Delete payee');
  await waitFor(() =>
    expect(changes).toMatchObject([{ method: 'DELETE', path: `/api/payees/${bakery}` }]),
  );
});

it('can be tried again when it did not load', async () => {
  let isDown = true;
  open({}, () => (isDown ? refusal(400, 'broken', 'Broken') : list));
  await screen.findByText('Your payees could not load');
  isDown = false;
  press('Try again');
  expect(await screen.findByText('Quiet Kiosk')).toBeTruthy();
});
