import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, expect, it, vi } from 'vitest';
import type { TransferSuggestion } from '@/shared/transfers';
import { App } from '@/web/app';
import { testId, testReference } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';
import { refusal, stubServer } from '../transactions/testing';

afterEach(() => {
  toast.dismiss();
  cleanup();
  vi.unstubAllGlobals();
});

const [everyday, savings] = [testId(1), testId(2)];
/** A move from Everyday to Old savings. */
const pair = (number: number, date: string): TransferSuggestion => {
  const side = (id: number, accountId: string, amount: number) => ({
    id: testId(id),
    transactionId: testId(id),
    accountId,
    date,
    amount,
    name: 'Online Transfer',
    categoryId: null,
  });
  return { out: side(number, everyday, -5000), in: side(number + 1, savings, 5000) };
};

/** Opens the page on a server that remembers what was linked and turned down. */
async function show(pairs: TransferSuggestion[], refuse = false) {
  let open = pairs;
  const has = (ids: string[]) => (one: TransferSuggestion) => ids.includes(one.out.id);
  const sent = stubServer(({ method, path, body }) => {
    if (path === 'reference') return testReference;
    if (path === 'transfers/suggestions') return { count: open.length, items: open };
    if (method !== 'POST') return { items: [], nextCursor: null, count: 0, currencies: [] };
    if (refuse) return refusal(409, 'conflict', 'One of them is linked already');
    const { lineIds, outLineId } = body as { lineIds?: string[]; outLineId?: string };
    const changed = has(lineIds ?? [outLineId ?? '']);
    open = path.endsWith('undo')
      ? pairs.filter((one) => open.includes(one) || changed(one))
      : open.filter((one) => !changed(one));
    return { id: testId(900) };
  });
  const history = createMemoryHistory({ initialEntries: ['/transactions/transfers'] });
  render(<App router={createAppRouter(history)} />);
  await screen.findByRole('heading', { name: 'Suggested transfers' });
  return { changes: () => sent.filter(({ method }) => method === 'POST') };
}
const rows = () => within(screen.getByRole('list', { name: 'Suggested transfers' }));
const waitForRows = (count: number) =>
  waitFor(() => expect(rows().getAllByRole('listitem')).toHaveLength(count));

it('links a pair, and moves on to the next one', async () => {
  const { changes } = await show([pair(300, '2026-03-05'), pair(310, '2026-02-05')]);
  await waitForRows(2);
  const button = await screen.findByRole('button', {
    name: /^Link Everyday to Old savings, Mar 5, 2026/,
  });
  button.focus();
  fireEvent.click(button);
  await waitForRows(1);
  expect(changes()).toMatchObject([
    { path: 'transfers', body: { lineIds: [testId(300), testId(301)] } },
  ]);
  await waitFor(() =>
    expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^Link .*Feb 5, 2026/),
  );
});

it('turns a pair down, and can take that back', async () => {
  const { changes } = await show([pair(300, '2026-03-05')]);
  fireEvent.click(await screen.findByRole('button', { name: /^Not a transfer: / }));
  expect(await screen.findByText('No pairs left to check')).toBeTruthy();
  // There is no next row, so the way back to the list has the focus.
  expect(document.activeElement?.textContent).toBe('All transactions');
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitForRows(1);
  const body = { outLineId: testId(300), inLineId: testId(301) };
  expect(changes()).toMatchObject([
    { path: 'transfers/rejections', body },
    { path: 'transfers/rejections/undo', body },
  ]);
});

it('keeps a pair the server refuses, and says why', async () => {
  await show([pair(300, '2026-03-05')], true);
  fireEvent.click(await screen.findByRole('button', { name: /^Link / }));
  expect(await screen.findByText('One of them is linked already')).toBeTruthy();
  await waitForRows(1);
});
