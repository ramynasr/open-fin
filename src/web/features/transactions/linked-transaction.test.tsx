import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testId } from '@/web/lib/testing';
import { openPage, press, refusal } from '../records/testing';
import { testRow } from './testing';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const path = `/transactions?open=${testId(100)}`;
const totals = { count: 0, partly: 0, currencies: [] };

/** A register without rows, on which one transaction is asked for by itself. */
function open(answer: () => unknown, address = path) {
  let asked = 0;
  openPage(address, ({ path }) => {
    if (path === `/api/transactions/${testId(100)}`) {
      asked += 1;
      return answer();
    }
    if (path === '/api/transactions') return { items: [], nextCursor: null };
    if (path === '/api/transactions/totals') return totals;
    if (path === '/api/transactions/saved') return [];
    if (path === '/api/notifications/unread') return { count: 0 };
    return null;
  });
  return () => asked;
}
const dialog = () => screen.findByRole('dialog', { name: 'Edit transaction' });

describe('a link to one transaction', () => {
  it('opens it once, although no list has it', async () => {
    const asked = open(() => testRow(100, { payeeName: 'Harbour Bakery' }));
    await dialog();
    const payee = screen.getByRole<HTMLInputElement>('combobox', { name: /^Payee/ });
    expect(payee.value).toBe('Harbour Bakery');
    press('Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(asked()).toBe(1);
    expect(screen.queryByText('Opening the transaction…')).toBeNull();
  });

  it('says so when it was deleted, until that is dismissed', async () => {
    open(() => refusal(404, 'not_found', 'No such transaction'));
    const message = await screen.findByText(/is no longer there/);
    expect(message.getAttribute('role')).toBe('alert');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    press('Dismiss');
    await waitFor(() => expect(screen.queryByText(/is no longer there/)).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('can be tried again when the server could not be asked', async () => {
    let isDown = true;
    open(() => (isDown ? refusal(400, 'invalid', 'Not now') : testRow(100)));
    expect(await screen.findByText(/could not be opened. Not now/)).toBeTruthy();
    isDown = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await dialog()).toBeTruthy();
  });

  it('leaves out what is not the id of a transaction', async () => {
    const asked = open(() => testRow(100), '/transactions?open=everything');
    await screen.findByRole('heading', { level: 1, name: 'Transactions' });
    expect(asked()).toBe(0);
    expect(screen.queryByText('Opening the transaction…')).toBeNull();
  });
});
