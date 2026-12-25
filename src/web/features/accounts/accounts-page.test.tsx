import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AccountList } from '@/shared/accounts';
import { App } from '@/web/app';
import { createAppRouter } from '@/web/router';
import { refusal, type SentRequest, stubServer, testAccount, testId } from './testing';

beforeEach(() => {
  // happy-dom does no layout, and the table draws nothing in a box without height.
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(2000);
  vi.stubGlobal('scrollTo', () => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const card = { type: 'credit_card', kind: 'credit' } as const;
const list: AccountList = {
  groups: [
    {
      kind: 'cash',
      accounts: [
        testAccount(1, 'Everyday', { balance: 120_000, institution: 'Copper Loon Bank' }),
        testAccount(2, 'Dollars', { balance: 7_000, currency: 'USD' }),
      ],
      subtotals: [
        { currency: 'CAD', balance: 120_000 },
        { currency: 'USD', balance: 7_000 },
      ],
    },
    {
      kind: 'credit',
      accounts: [
        testAccount(3, 'Card', { ...card, balance: -30_000, creditLimit: 100_000 }),
        testAccount(4, 'Store card', { ...card, balance: -500 }),
      ],
      subtotals: [{ currency: 'CAD', balance: -30_500 }],
    },
  ],
  hiddenCount: 1,
};

function open(answer: Parameters<typeof stubServer>[0], path = '/accounts') {
  const sent = stubServer(answer);
  render(<App router={createAppRouter(createMemoryHistory({ initialEntries: [path] }))} />);
  return sent;
}
const names = () =>
  screen
    .getAllByRole('link', { name: /^(Everyday|Dollars|Card|Store card)$/ })
    .map((link) => link.textContent);
const row = async (name: string) =>
  (await screen.findByRole('link', { name })).closest('tr') as HTMLElement;

it('groups accounts, with a subtotal for each currency', async () => {
  open(() => list);
  const cash = (await screen.findByText('Cash')).closest('td');
  expect(cash?.textContent).toBe('Cash$1,200.00US$70.00');
  expect(screen.getByText('Credit').closest('td')?.textContent).toBe('Credit-$305.00');
  expect(names()).toEqual(['Everyday', 'Dollars', 'Card', 'Store card']);
  const everyday = within(await row('Everyday'));
  expect(everyday.getByText('Copper Loon Bank')).toBeTruthy();
  expect(everyday.getByText('$1,200.00')).toBeTruthy();
  expect(everyday.getByRole('img', { name: 'Balance over the last 90 days' })).toBeTruthy();
});

it('shows what is left of a limit, where one is set', async () => {
  open(() => list);
  expect((await row('Card')).textContent).toContain('$700.00 of $1,000.00');
  expect((await row('Store card')).textContent).not.toContain(' of ');
});

it('asks for closed and hidden accounts only when told to', async () => {
  const sent = open(() => list);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show closed and hidden (1)' }));
  await waitFor(() =>
    expect(sent.map(({ path }) => path)).toEqual(['/api/accounts', '/api/accounts?include=hidden']),
  );
});

it('moves an account with the arrow keys, inside its group only', async () => {
  let saved: SentRequest | undefined;
  open((request) => {
    if (request.method === 'GET') return list;
    saved = request;
    return null;
  });
  const handle = await screen.findByRole('button', { name: 'Move Dollars' });
  handle.focus();
  fireEvent.keyDown(handle, { key: 'ArrowDown' });
  fireEvent.keyDown(handle, { key: 'ArrowUp' });
  await waitFor(() => expect(names()).toEqual(['Dollars', 'Everyday', 'Card', 'Store card']));
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Move Dollars' }));
  await waitFor(() =>
    expect(saved).toEqual({
      method: 'PUT',
      path: '/api/accounts/order',
      body: { kind: 'cash', accountIds: [testId(2), testId(1)] },
    }),
  );
});

it('has nothing to move or save at the end of a group', async () => {
  const sent = open((request) => (request.method === 'GET' ? list : null));
  const last = await screen.findByRole('button', { name: 'Move Dollars' });
  fireEvent.keyDown(last, { key: 'ArrowDown' });
  const first = screen.getByRole('button', { name: 'Move Everyday' });
  first.focus();
  fireEvent.keyDown(first, { key: 'ArrowDown' });
  await waitFor(() => expect(sent.filter(({ method }) => method === 'PUT')).toHaveLength(1));
  expect(document.activeElement, 'the focus follows what moved').toBe(
    screen.getByRole('button', { name: 'Move Everyday' }),
  );
});

it('drags with the main mouse button only', async () => {
  const sent = open((request) => (request.method === 'GET' ? list : null));
  const handle = await screen.findByRole('button', { name: 'Move Dollars' });
  document.elementFromPoint = () => screen.getByRole('link', { name: 'Everyday' });
  const drag = (button: number) => {
    fireEvent.pointerDown(handle, { button });
    fireEvent.pointerMove(window);
    fireEvent.pointerUp(window);
  };
  drag(2);
  expect(names()[0]).toBe('Everyday');
  drag(0);
  expect(names()[0]).toBe('Dollars');
  await waitFor(() => expect(sent.filter(({ method }) => method === 'PUT')).toHaveLength(1));
});

it('invites to add the first account', async () => {
  open(() => ({ groups: [], hiddenCount: 0 }));
  expect(await screen.findByRole('heading', { name: 'No accounts yet' })).toBeTruthy();
  fireEvent.click(screen.getAllByRole('button', { name: 'Add account' })[0] as HTMLElement);
  expect(await screen.findByRole('dialog', { name: 'Add an account' })).toBeTruthy();
});

it('says so when the list cannot load, and tries again', async () => {
  let isBroken = true;
  open(() => (isBroken ? refusal(400, 'broken', 'Not today') : list));
  expect((await screen.findByRole('alert')).textContent).toContain('Not today');
  isBroken = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await row('Everyday')).toBeTruthy();
});

it('says so when an account does not exist', async () => {
  open(() => refusal(404, 'not_found', 'No such account'), `/accounts/${testId(9)}`);
  expect(await screen.findByRole('heading', { name: 'No such account' })).toBeTruthy();
});
