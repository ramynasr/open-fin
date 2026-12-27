import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

  /** Opens the link, whose answer comes with `arrive`. */
  async function openSlowly() {
    const answer = Promise.withResolvers<object>();
    open(() => answer.promise);
    await screen.findByText('Opening the transaction…');
    return () =>
      act(async () => {
        answer.resolve(testRow(100, { payeeName: 'Late' }));
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
  }
  const add = async () => {
    fireEvent.click(
      (await screen.findAllByRole('button', { name: 'Add transaction' }))[0] as Element,
    );
    await screen.findByRole('dialog', { name: 'Add a transaction' });
  };
  const notes = () => screen.getByLabelText<HTMLInputElement>('Notes');

  it('does not take the place of a form that was opened while it loads', async () => {
    const arrive = await openSlowly();
    await add();
    fireEvent.change(notes(), { target: { value: 'Typed' } });
    await waitFor(() => expect(screen.queryByText('Opening the transaction…')).toBeNull());
    await arrive();
    expect(screen.getByRole('dialog', { name: 'Add a transaction' })).toBeTruthy();
    expect(notes().value).toBe('Typed');
  });

  it('opens nothing any more once such a form is closed again', async () => {
    const arrive = await openSlowly();
    await add();
    press('Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await arrive();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not open over another dialog of the page', async () => {
    const arrive = await openSlowly();
    render(
      <div role="dialog" data-open="">
        Of the page itself
      </div>,
    );
    await arrive();
    await waitFor(() => expect(screen.queryByText('Opening the transaction…')).toBeNull());
    expect(screen.getByRole('dialog').textContent).toBe('Of the page itself');
  });

  it('opens beside a popover, which holds nothing that could be lost', async () => {
    const arrive = await openSlowly();
    render(<div role="dialog" data-open="" data-slot="popover-content" />);
    await arrive();
    expect(await dialog()).toBeTruthy();
  });

  it('keeps saying that it could not be opened after another was, until a new try waits', async () => {
    const answers = [refusal(400, 'invalid', 'Not now'), new Promise<object>(() => {})];
    open(() => answers.shift());
    const failed = await screen.findByText(/could not be opened. Not now/);
    await add();
    press('Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(failed.isConnected).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await add();
    await waitFor(() => expect(failed.isConnected).toBe(false));
  });

  it('leaves out what is not the id of a transaction', async () => {
    const asked = open(() => testRow(100), '/transactions?open=everything');
    await screen.findByRole('heading', { level: 1, name: 'Transactions' });
    expect(asked()).toBe(0);
    expect(screen.queryByText('Opening the transaction…')).toBeNull();
  });
});
