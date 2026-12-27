import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, expect, it, vi } from 'vitest';
import type { TransferSuggestion } from '@/shared/transfers';
import { App } from '@/web/app';
import { letMessagesGo, testId, testReference } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';
import { refusal, stubServer } from '../transactions/testing';

afterEach(() => {
  toast.dismiss();
  cleanup();
  vi.unstubAllGlobals();
});
letMessagesGo();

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

const undoOf = (ids: string[]) => ({
  transferId: testId(900),
  lines: ids.map((id) => ({ id, categoryId: null, chosenBy: null, givenId: null })),
  isRejected: false,
});

/** Opens the page on a server that remembers what was linked and turned down. */
async function show(pairs: TransferSuggestion[], refuse: boolean | 'undo' = false) {
  let open = pairs;
  const has = (ids: string[]) => (one: TransferSuggestion) => ids.includes(one.out.id);
  const sent = stubServer(({ method, path, body }) => {
    if (path === 'reference') return testReference;
    if (path === 'transfers/suggestions') return { count: open.length, items: open };
    if (method !== 'POST') return { items: [], nextCursor: null, count: 0, currencies: [] };
    if (refuse === true) return refusal(409, 'conflict', 'One of them is linked already');
    if (refuse && path.endsWith('undo')) return refusal(409, 'link_gone', 'That link is gone');
    const { lineIds, outLineId, lines } = body as {
      lineIds?: string[];
      outLineId?: string;
      lines?: { id: string }[];
    };
    const changed = has(lineIds ?? lines?.map(({ id }) => id) ?? [outLineId ?? '']);
    open = path.endsWith('undo')
      ? pairs.filter((one) => open.includes(one) || changed(one))
      : open.filter((one) => !changed(one));
    return lineIds ? undoOf(lineIds) : null;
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
    name: 'Link $50.00 from Everyday to Old savings, Mar 5, 2026',
  });
  button.focus();
  fireEvent.click(button);
  await waitForRows(1);
  expect(changes()).toMatchObject([
    { path: 'transfers', body: { lineIds: [testId(300), testId(301)] } },
  ]);
  // The row and not its button, which the same key would press again.
  await waitFor(() => expect(document.activeElement).toBe(rows().getByRole('listitem')));
  expect(document.activeElement?.getAttribute('aria-label')).toMatch(/Feb 5, 2026/);
});

it('names the pair it linked, and takes that back', async () => {
  const { changes } = await show([pair(300, '2026-03-05'), pair(310, '2026-02-05')]);
  await waitForRows(2);
  fireEvent.click(rows().getAllByRole('button', { name: /^Link / })[1] as HTMLElement);
  await screen.findByText('$50.00 from Everyday to Old savings, Feb 5, 2026');
  await waitForRows(1);
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await waitForRows(2);
  expect(changes()[1]).toMatchObject({
    path: 'transfers/undo',
    body: undoOf([testId(310), testId(311)]),
  });
  await waitFor(() => expect(document.activeElement).toBe(rows().getAllByRole('listitem')[1]));
});

it('says why a link cannot be taken back any more', async () => {
  const { changes } = await show([pair(300, '2026-03-05'), pair(310, '2026-02-05')], 'undo');
  await waitForRows(2);
  fireEvent.click(rows().getAllByRole('button', { name: /^Link / })[0] as HTMLElement);
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(await screen.findByText('That link is gone')).toBeTruthy();
  expect(changes()).toHaveLength(2);
  await waitForRows(1);
});

it.each(['Link', 'Not a transfer'])('acts on one pair when “%s” is pressed twice', async (text) => {
  const pairs = [pair(300, '2026-03-05'), pair(310, '2026-02-05'), pair(320, '2026-01-05')];
  const { changes } = await show(pairs);
  await waitForRows(3);
  const first = () => rows().getAllByRole('button', { name: new RegExp(`^${text}`) })[0];
  const press = () => fireEvent.click(first() as HTMLElement);
  // The second press of a double click can also come when the next pair is there already.
  const moved = new Promise<void>((resolve) => {
    const observer = new MutationObserver(() => {
      if (rows().getAllByRole('listitem').length === 3) return;
      observer.disconnect();
      press();
      resolve();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  press();
  press();
  await moved;
  await waitForRows(2);
  expect(changes()).toHaveLength(1);
  await waitFor(() => expect(first()?.getAttribute('aria-disabled')).not.toBe('true'));
  press();
  await waitForRows(1);
  expect(changes()).toHaveLength(2);
});

it('looks locked while a press would do nothing', async () => {
  await show([pair(300, '2026-03-05'), pair(310, '2026-02-05')]);
  await waitForRows(2);
  const buttons = rows().getAllByRole('button');
  fireEvent.click(buttons[0] as HTMLElement);
  for (const button of buttons) {
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.className).toContain('data-disabled:opacity-50');
  }
  // The answer comes with a message, which would otherwise appear in the next test.
  await waitForRows(1);
});

it.each([
  ['Link', 'transfers/undo'],
  ['Not a transfer', 'transfers/rejections/undo'],
])('takes “%s” back once when Undo is pressed twice', async (text, path) => {
  const { changes } = await show([pair(300, '2026-03-05')]);
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${text}`) }));
  const undo = await screen.findByRole('button', { name: 'Undo' });
  fireEvent.click(undo);
  fireEvent.click(undo);
  await waitForRows(1);
  expect(changes().filter((one) => one.path === path)).toHaveLength(1);
});

it('turns a pair down, and can take that back', async () => {
  const { changes } = await show([pair(300, '2026-03-05')]);
  fireEvent.click(await screen.findByRole('button', { name: /^Not a transfer: / }));
  expect(await screen.findByText('No pairs left to check')).toBeTruthy();
  // There is no next row, so what says so has the focus. It does nothing either.
  expect(document.activeElement?.textContent).toMatch(/^No pairs left to check/);
  expect(screen.getByText('$50.00 from Everyday to Old savings, Mar 5, 2026')).toBeTruthy();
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
