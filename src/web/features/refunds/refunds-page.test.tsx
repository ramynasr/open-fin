import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Refund, RefundCredit, RefundList } from '@/shared/refunds';
import { App } from '@/web/app';
import { PrivacyProvider } from '@/web/components/money';
import { browserAhead, letMessagesGo, testId } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';
import { act, choose, openPage, press, refusal } from '../records/testing';
import { testRow } from '../transactions/testing';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-09T12:00:00') });
});
afterEach(() => {
  toast.dismiss();
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
letMessagesGo();

const credit = (number: number, rest: Partial<RefundCredit> = {}): RefundCredit => ({
  ...{ id: testId(number), date: '2026-03-04', amount: 7500, accountId: testId(1) },
  ...{ payeeName: 'Left Radish Shoes', originalDescription: null, categoryId: null },
  ...{ isSplit: false, ...rest },
});
const refund = (number: number, rest: Partial<Refund> = {}): Refund => ({
  ...{ id: testId(number), payeeName: 'Left Radish Shoes', accountId: testId(1), currency: 'CAD' },
  ...{ categoryId: testId(11), amount: 8000, expectedDate: '2026-03-06', notes: null },
  ...{ status: rest.credit ? 'received' : 'expected', overdue: false, credit: null },
  isLeftOut: false,
  ...{ version: `version ${number}`, ...rest },
});
const everyRefund = () => [
  refund(500, { overdue: true, notes: 'Too small' }),
  refund(501, { payeeName: null, expectedDate: '2026-03-12' }),
  refund(502, {
    ...{ payeeName: 'Tin Mitten', accountId: testId(3), currency: 'USD', amount: 2000 },
    expectedDate: '2026-03-20',
  }),
  refund(503, { payeeName: 'Quiet Otter', credit: credit(600, { date: '2026-02-20' }) }),
];

type Answer = Parameters<typeof openPage>[1];
function open(refunds = everyRefund(), answer: Answer = () => null) {
  const list: RefundList = { today: '2026-03-09', refunds };
  return openPage('/calendar/refunds', (request) =>
    request.method === 'GET' && request.path === '/api/refunds' ? list : answer(request),
  );
}
const rows = async () =>
  within(await screen.findByRole('grid'))
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.textContent);
const linkOf = 'Link the transaction of Left Radish Shoes, Mar 6, 2026';

it('has what is expected with its sum in each currency, and then what came', async () => {
  open();
  expect(await rows()).toEqual([
    expect.stringMatching(/^Expected\$160\.00US\$20\.00$/),
    expect.stringMatching(/^Mar 6, 2026.*3 days lateLeft Radish ShoesToo smallEveryday\$80\.00/),
    expect.stringMatching(/^Mar 12, 2026in 3 daysNo payeeEveryday\$80\.00/),
    expect.stringMatching(/^Mar 20, 2026in 11 daysTin MittenTravel cardUS\$20\.00/),
    'Received',
    expect.stringMatching(/came Feb 20, 2026Quiet OtterEveryday\$75\.00expected \$80\.00/),
  ]);
});

it('says when spending leaves out what came', async () => {
  const came = { credit: credit(600), payeeName: 'Quiet Otter' };
  open([refund(503, came), refund(504, { ...came, isLeftOut: true })]);
  const hint = /filed as a transfer, so spending leaves it out/;
  expect(await rows()).toEqual([
    'Received',
    expect.not.stringMatching(hint),
    expect.stringMatching(hint),
  ]);
});

it('hides every amount when amounts are hidden', async () => {
  open();
  await rows();
  cleanup();
  const history = createMemoryHistory({ initialEntries: ['/calendar/refunds'] });
  render(
    <PrivacyProvider hidden>
      <App router={createAppRouter(history)} />
    </PrivacyProvider>,
  );
  expect(await rows()).toHaveLength(6);
  press(linkOf);
  await screen.findByRole('dialog');
  expect(document.body.innerHTML).not.toMatch(/\$\d/);
});

describe('adding one', () => {
  const type = (label: string, value: string) => {
    const field = screen.getByLabelText(label);
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  };

  it('sends what was entered, with the usual category of the payee', async () => {
    const changes = open([], () => refund(510));
    await screen.findByText('You are not waiting for any refund');
    press('Add refund');
    await screen.findByRole('dialog', { name: 'Add a refund' });
    type('From', 'Harbour Bakery');
    await choose(/^Into/, /Everyday/);
    type('Amount', '12.50');
    type('Expected on', '2026-03-20');
    press('Add');
    await waitFor(() => expect(changes).toHaveLength(1));
    expect(changes[0]).toMatchObject({
      ...{ method: 'POST', path: '/api/refunds' },
      body: {
        ...{ payeeName: 'Harbour Bakery', accountId: testId(1), amount: 1250 },
        ...{ expectedDate: '2026-03-20', categoryId: testId(11), notes: null },
      },
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('is expected today by the server at first, whatever day it is in the browser', async () => {
    browserAhead();
    open([]);
    await screen.findByText('You are not waiting for any refund');
    press('Add refund');
    await screen.findByRole('dialog', { name: 'Add a refund' });
    expect(screen.getByLabelText<HTMLInputElement>('Expected on').value).toBe('2026-04-30');
  });

  it('says what is missing', async () => {
    const changes = open([]);
    await screen.findByText('You are not waiting for any refund');
    press('Add refund');
    await screen.findByRole('dialog');
    press('Add');
    await screen.findByText('Enter who it comes from');
    expect(screen.getByText('Enter an amount')).toBeTruthy();
    expect(changes).toEqual([]);
  });
});

describe('changing one', () => {
  it('asks for the amount again in another currency, and sends only what changed', async () => {
    const changes = open(everyRefund(), () => refund(500));
    await rows();
    await act('Left Radish Shoes, Mar 6, 2026', 'Edit…');
    await screen.findByRole('dialog', { name: 'Edit the refund from Left Radish Shoes' });
    const amount = () => screen.getByLabelText<HTMLInputElement>('Amount');
    expect(amount().value).toBe('80.00');
    await choose(/^Into/, /Travel card/);
    await waitFor(() => expect(amount().value).toBe(''));
    press('Save');
    await waitFor(() => expect(amount().getAttribute('aria-invalid')).toBe('true'));
    expect(changes).toEqual([]);
    // The same number is another amount now, so it is sent.
    fireEvent.change(amount(), { target: { value: '80.00' } });
    fireEvent.blur(amount());
    press('Save');
    await waitFor(() => expect(changes).toHaveLength(1));
    expect(changes[0]).toMatchObject({ method: 'PATCH' });
    expect(changes[0]?.body).toEqual({
      ...{ accountId: testId(3), amount: 8000, version: 'version 500' },
    });
  });

  it('says what to do when it was changed elsewhere, and then goes on', async () => {
    let list = everyRefund();
    const sent = openPage('/calendar/refunds', ({ method, path }) => {
      if (method === 'GET')
        return path === '/api/refunds' ? { today: '2026-03-09', refunds: list } : null;
      if (list[0]?.version !== 'version 500') return refund(500);
      list = [refund(500, { overdue: true, notes: 'Too tight', version: 'version after' })];
      return refusal(409, 'refund_changed', 'This refund was changed');
    });
    await rows();
    await act('Left Radish Shoes, Mar 6, 2026', 'Edit…');
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Too big' } });
    press('Save');
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'This refund was changed. Close this and open it again to see how it is now.',
    );
    press('Cancel');
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await act('Left Radish Shoes, Mar 6, 2026', 'Edit…');
    const notes = await screen.findByLabelText<HTMLTextAreaElement>('Notes');
    expect(notes.value).toBe('Too tight');
    fireEvent.change(notes, { target: { value: 'Too big' } });
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent.at(-1)?.body).toEqual({ notes: 'Too big', version: 'version after' });
  });

  it('deletes the one that was shown', async () => {
    const changes = open();
    await rows();
    await act('Quiet Otter, Mar 6, 2026', 'Delete…');
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('The transaction it came with stays.');
    press('Delete refund');
    await waitFor(() => expect(changes).toHaveLength(1));
    expect(changes[0]).toMatchObject({ method: 'DELETE', body: { version: 'version 503' } });
  });
});

describe('linking its transaction', () => {
  const suggested = [credit(601), credit(602, { categoryId: testId(10), amount: 8000 })];
  const received = refund(500, { credit: credit(601), version: 'version after' });
  const answer: Answer = ({ method, path, query }) => {
    if (path.endsWith('/suggestions')) return suggested;
    if (path.endsWith('/credits')) {
      return query.get('text') === 'otter' ? [credit(603, { payeeName: 'Quiet Otter' })] : [];
    }
    return method === 'POST' ? received : null;
  };
  const start = async (respond = answer) => {
    const changes = open(everyRefund(), respond);
    await rows();
    press(linkOf);
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findAllByRole('radio');
    return { changes, dialog };
  };
  const pick = (name: RegExp) => fireEvent.click(screen.getByRole('radio', { name }));

  it('chooses nothing by itself, and files the credit unless the owner says no', async () => {
    const { changes, dialog } = await start();
    expect(dialog.textContent).toContain('settles the whole refund, also when the amounts differ');
    const radios = within(dialog).getAllByRole<HTMLInputElement>('radio');
    expect(radios.some((radio) => radio.checked || radio.ariaChecked === 'true')).toBe(false);
    const submit = within(dialog).getByRole('button', { name: 'Link' });
    expect(submit.hasAttribute('disabled') || submit.ariaDisabled === 'true').toBe(true);
    fireEvent.click(radios[0] as HTMLElement);
    const box = await within(dialog).findByRole('checkbox', {
      name: 'Also file this credit under Groceries',
    });
    expect(box.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(submit);
    await waitFor(() => expect(changes).toHaveLength(1));
    expect(changes[0]).toMatchObject({
      path: `/api/refunds/${testId(500)}/link`,
      body: { transactionId: testId(601), fileCredit: true, version: 'version 500' },
    });

    // Undoing it names the refund as the link left it.
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]).toMatchObject({
      path: `/api/refunds/${testId(500)}/unlink`,
      body: { version: 'version after', isUndo: true },
    });
  });

  it('leaves the category when the owner says so, and offers none where there is one', async () => {
    const { changes, dialog } = await start();
    fireEvent.click(within(dialog).getAllByRole('radio')[1] as HTMLElement);
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    fireEvent.click(within(dialog).getAllByRole('radio')[0] as HTMLElement);
    fireEvent.click(await within(dialog).findByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(changes).toHaveLength(1));
    expect(changes[0]?.body).toMatchObject({ transactionId: testId(601), fileCredit: false });
  });

  it('searches for one that is not suggested', async () => {
    const { changes, dialog } = await start();
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: ' otter ' } });
    await within(dialog).findByRole('radio', { name: /Quiet Otter/ });
    pick(/Quiet Otter/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(changes[0]?.body).toMatchObject({ transactionId: testId(603) }));
  });

  it('takes the choice back once the search changes, before there is an answer to it', async () => {
    let find = (_: RefundCredit[]) => {};
    const found = new Promise<RefundCredit[]>((resolve) => {
      find = resolve;
    });
    const { changes, dialog } = await start((request) =>
      request.path.endsWith('/credits') ? found : answer(request),
    );
    fireEvent.click(within(dialog).getAllByRole('radio')[0] as HTMLElement);
    const submit = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Link' });
    expect(submit.disabled).toBe(false);

    const field = within(dialog).getByRole<HTMLInputElement>('searchbox');
    fireEvent.change(field, { target: { value: 'otter' } });
    expect(submit.disabled).toBe(true);
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    fireEvent.submit(field.form as HTMLFormElement);
    // Also when the new search finds it again.
    find([credit(601), credit(603, { payeeName: 'Quiet Otter' })]);
    await within(dialog).findByRole('radio', { name: /Quiet Otter/ });
    expect(within(dialog).queryByRole('radio', { checked: true })).toBeNull();
    expect(changes).toEqual([]);
  });

  it('names each choice by its account and amount too', async () => {
    const { dialog } = await start();
    const same = 'Left Radish Shoes, Mar 4, 2026 Everyday';
    expect(within(dialog).getByRole('radio', { name: `${same} $75.00` })).toBeTruthy();
    expect(within(dialog).getByRole('radio', { name: `${same} $80.00` })).toBeTruthy();
  });

  it('says why it was refused, and keeps the choice', async () => {
    const { dialog } = await start((request) =>
      request.method === 'POST'
        ? refusal(409, 'already_linked', 'That transaction is another refund already')
        : answer(request),
    );
    fireEvent.click(within(dialog).getAllByRole('radio')[0] as HTMLElement);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Link' }));
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/another refund/);
  });

  it('offers nothing any more once the refund is gone', async () => {
    let isGone = false;
    const { dialog } = await start((request) =>
      isGone && request.path.endsWith('/suggestions')
        ? refusal(404, 'not_found', 'No such refund')
        : answer(request),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    isGone = true;
    press(linkOf);
    await screen.findByText('No such refund');
    expect(screen.queryAllByRole('radio')).toEqual([]);
  });

  it('unlinks one that came, which can be undone', async () => {
    const changes = open(everyRefund(), () => refund(503, { version: 'version after' }));
    await rows();
    await act('Quiet Otter, Mar 6, 2026', 'Unlink the transaction');
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(changes).toHaveLength(2));
    expect(changes.map(({ path, body }) => [path.split('/').at(-1), body])).toEqual([
      ['unlink', { version: 'version 503', isUndo: false }],
      ['link', { transactionId: testId(600), version: 'version after', fileCredit: false }],
    ]);
  });
});

it('opens the transaction that came, but over no dialog that is open by then', async () => {
  open(everyRefund(), ({ path }) =>
    path === `/api/transactions/${testId(600)}` ? testRow(600) : null,
  );
  await rows();
  const { rerender } = render(<div role="dialog" data-open="" />);
  const openIt = () => act('Quiet Otter, Mar 6, 2026', 'Open the transaction…');
  await openIt();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByRole('dialog', { name: 'Edit transaction' })).toBeNull();
  // One that fades out is as good as gone.
  rerender(<div role="dialog" data-closed="" />);
  await openIt();
  expect(await screen.findByRole('dialog', { name: 'Edit transaction' })).toBeTruthy();
});
