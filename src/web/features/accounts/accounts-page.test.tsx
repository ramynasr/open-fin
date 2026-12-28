import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Account,
  AccountDetail,
  AccountGroup,
  AccountList,
  BalanceCorrection,
} from '@/shared/accounts';
import { today, todayHeader } from '@/shared/dates';
import { App } from '@/web/app';
import { browserAhead, testId, testReference } from '@/web/lib/testing';
import { learnToday } from '@/web/lib/today';
import { createAppRouter } from '@/web/router';
import { refusal, type SentRequest, stubServer, testAccount } from './testing';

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

/** `answer` is for the requests of this feature. The register gets what an empty one gets. */
function open(answer: Parameters<typeof stubServer>[0], path = '/accounts') {
  const sent = stubServer((request) => {
    if (request.path.startsWith('/api/reference')) return testReference;
    if (request.path.startsWith('/api/transactions/totals')) return noTotals;
    if (request.path.startsWith('/api/transactions')) return { items: [], nextCursor: null };
    return answer(request);
  });
  router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<App router={router} />);
  return sent;
}
let router: ReturnType<typeof createAppRouter>;
const noTotals = { count: 0, partly: 0, currencies: [] };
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
  expect(everyday.getByText('Chequing · Copper Loon Bank')).toBeTruthy();
  expect(everyday.getByText('$1,200.00')).toBeTruthy();
  expect(everyday.getByRole('img', { name: 'Balance over the last 90 days' })).toBeTruthy();
});

it('shows what is left of a limit, where one is set', async () => {
  open(() => list);
  expect((await row('Card')).textContent).toContain('$700.00 of $1,000.00');
  expect((await row('Store card')).textContent).not.toContain(' of ');
});

it('shows what goals leave of a balance, where they set some aside', async () => {
  const saving = testAccount(1, 'Everyday', {
    ...{ balance: 120_000, setAside: 45_000, available: 75_000, goals: ['Bike', 'Canoe'] },
  });
  const [cash] = list.groups;
  const answer = { ...list, groups: [{ ...cash, accounts: [saving, testAccount(2, 'Dollars')] }] };
  open(() => answer as AccountList);
  expect((await row('Everyday')).textContent).toContain('$750.00 available');
  expect((await row('Dollars')).textContent).not.toContain('available');
  fireEvent.click(screen.getByRole('button', { name: 'Actions for Everyday' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
  expect((await screen.findByRole('alertdialog')).textContent).toContain(
    'These goals lose what they saved and spent here: Bike and Canoe.',
  );
});

it('asks for closed and hidden accounts only when told to', async () => {
  const sent = open(() => list);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show closed and hidden (1)' }));
  await waitFor(() =>
    expect(sent.map(({ path }) => path)).toEqual(['/api/accounts', '/api/accounts?include=hidden']),
  );
});

it('takes the accounts out of use until the closed and hidden ones are here too', async () => {
  let answer: (all: AccountList) => void = () => {};
  open(({ path }) =>
    path.includes('include=hidden')
      ? new Promise((resolve) => (answer = resolve as typeof answer))
      : list,
  );
  const toggle = await screen.findByRole('switch', { name: 'Show closed and hidden (1)' });
  fireEvent.click(toggle);
  const everyday = await row('Everyday');
  await waitFor(() => expect(everyday.closest('[inert]')?.className).toContain('opacity-60'));
  expect(toggle.closest('[inert]')).toBeNull();
  answer(list);
  await waitFor(() => expect(everyday.closest('[inert]')).toBeNull());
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

/** Lets a list answer wait until the test says so. */
function gate() {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { opened: promise, open: () => act(async () => resolve()) };
}
/** The server as it is once the changes sent to it are made. */
function serverWith(...accounts: Account[]) {
  const stored = new Map(accounts.map((account) => [account.id, account]));
  return ({ method, path, body }: SentRequest) => {
    const id = path.split('/')[3] ?? '';
    const current = stored.get(id);
    if (method === 'PATCH' && current) stored.set(id, { ...current, ...(body as object) });
    if (method === 'DELETE') stored.delete(id);
    if (method !== 'GET') return stored.get(id) ?? null;
    const shown = [...stored.values()].filter(({ hidden, closed }) => !hidden && !closed);
    const cash = { kind: 'cash', accounts: shown, subtotals: [] };
    return { groups: shown.length > 0 ? [cash] : [], hiddenCount: stored.size - shown.length };
  };
}
async function openMenu(name: string) {
  fireEvent.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
  return screen.findByRole('menu');
}
async function choose(name: string, action: string) {
  await openMenu(name);
  fireEvent.click(screen.getByRole('menuitem', { name: action }));
}
const puts = (sent: SentRequest[]) => sent.filter(({ method }) => method === 'PUT');

it('saves a move that the browser reports together with the release', async () => {
  const sent = open((request) => (request.method === 'GET' ? list : null));
  const handle = await screen.findByRole('button', { name: 'Move Dollars' });
  document.elementFromPoint = () => screen.getByRole('link', { name: 'Everyday' });
  fireEvent.pointerDown(handle, { button: 0 });
  act(() => {
    window.dispatchEvent(new PointerEvent('pointermove'));
    window.dispatchEvent(new PointerEvent('pointerup'));
  });
  await waitFor(() => expect(puts(sent)).toHaveLength(1));
  expect(puts(sent)[0]?.body).toEqual({ kind: 'cash', accountIds: [testId(2), testId(1)] });
});

it('keeps the place of a dragged account when the list loads again', async () => {
  let balance = 120_000;
  const [cash, ...others] = list.groups;
  const sent = open((request) => {
    if (request.method === 'PATCH') return testAccount(3, 'Card', card);
    if (request.method !== 'GET') return null;
    const [everyday, dollars] = cash?.accounts ?? [];
    return {
      ...list,
      groups: [{ ...cash, accounts: [{ ...everyday, balance }, dollars] }, ...others],
    };
  });
  await openMenu('Card');
  const handle = screen.getByRole('button', { name: 'Move Dollars', hidden: true });
  document.elementFromPoint = () => screen.getByRole('link', { name: 'Everyday', hidden: true });
  fireEvent.pointerDown(handle, { button: 0 });
  fireEvent.pointerMove(window);
  balance = 99_900;
  fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Plan' }));
  expect(await screen.findByText('$999.00')).toBeTruthy();
  const shown = screen.getAllByRole('link', { name: /^(Everyday|Dollars)$/, hidden: true });
  expect(shown.map((link) => link.textContent)).toEqual(['Dollars', 'Everyday']);
  fireEvent.pointerUp(window);
  await waitFor(() => expect(puts(sent)).toHaveLength(1));
  expect(puts(sent)[0]?.body).toEqual({ kind: 'cash', accountIds: [testId(2), testId(1)] });
});

it('puts a dragged account back when the browser takes the pointer away', async () => {
  const sent = open((request) => (request.method === 'GET' ? list : null));
  const handle = await screen.findByRole('button', { name: 'Move Dollars' });
  document.elementFromPoint = () => screen.getByRole('link', { name: 'Everyday' });
  fireEvent.pointerDown(handle, { button: 0 });
  fireEvent.pointerMove(window);
  expect(names()[0]).toBe('Dollars');
  fireEvent.pointerCancel(window);
  expect(names()[0]).toBe('Everyday');
  expect(screen.getByText('Dollars is back in its place')).toBeTruthy();
  expect(puts(sent)).toEqual([]);
});

it('does not send an order again that was refused during a drag that is cancelled', async () => {
  let refuse = () => {};
  const sent = open((request) => {
    if (request.method === 'GET') return list;
    return new Promise((resolve) => {
      refuse = () => resolve(refusal(500, 'unexpected', 'Not today'));
    });
  });
  fireEvent.keyDown(await screen.findByRole('button', { name: 'Move Dollars' }), {
    key: 'ArrowUp',
  });
  await waitFor(() => expect(puts(sent)).toHaveLength(1));
  expect(names()[0]).toBe('Dollars');
  document.elementFromPoint = () => screen.getByRole('link', { name: 'Everyday' });
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Move Dollars' }), { button: 0 });
  document.elementFromPoint = () => screen.getByRole('link', { name: 'Everyday' });
  fireEvent.pointerMove(window);
  refuse();
  expect(await screen.findByText('Not today')).toBeTruthy();
  fireEvent.keyDown(document.body, { key: 'Escape' });
  await waitFor(() => expect(names()[0]).toBe('Everyday'));
  fireEvent.pointerUp(window);
  expect(puts(sent)).toHaveLength(1);
});

it('saves the order of the accounts that are left when one was deleted during the drag', async () => {
  let { groups } = list;
  const sent = open(({ method }) => {
    if (method === 'PATCH') return testAccount(3, 'Card', card);
    return method === 'GET' ? { ...list, groups } : null;
  });
  const [cash, ...others] = list.groups as [AccountGroup, AccountGroup];
  const third = testAccount(5, 'Bills');
  groups = [{ ...cash, accounts: [...cash.accounts, third] }, ...others];
  await screen.findByRole('link', { name: 'Bills' });
  await openMenu('Card');
  document.elementFromPoint = () => screen.getByRole('link', { name: 'Everyday', hidden: true });
  const handle = screen.getByRole('button', { name: 'Move Dollars', hidden: true });
  fireEvent.pointerDown(handle, { button: 0 });
  fireEvent.pointerMove(window);
  groups = list.groups;
  fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Plan' }));
  await waitFor(() =>
    expect(screen.queryByRole('link', { name: 'Bills', hidden: true })).toBeNull(),
  );
  fireEvent.pointerUp(window);
  await waitFor(() => expect(puts(sent)).toHaveLength(1));
  expect(puts(sent)[0]?.body).toEqual({ kind: 'cash', accountIds: [testId(2), testId(1)] });
});

it('keeps a saved order even when the list cannot load again', async () => {
  let isSaved = false;
  const sent = open(({ method }) => {
    if (method === 'PUT') isSaved = true;
    if (method !== 'GET') return null;
    return isSaved ? refusal(422, 'broken', 'Not today') : list;
  });
  const handle = await screen.findByRole('button', { name: 'Move Dollars' });
  fireEvent.keyDown(handle, { key: 'ArrowUp' });
  await waitFor(() => expect(sent.at(-1)?.method).toBe('GET'));
  await waitFor(() => expect(sent.length).toBe(3));
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(names()).toEqual(['Dollars', 'Everyday', 'Card', 'Store card']);
});

it.each([
  [false, true],
  [true, false],
])('says that closing changes net worth, left out of it: %s', async (excludeFromNetWorth, says) => {
  open(serverWith(testAccount(1, 'Everyday', { balance: 120_000, excludeFromNetWorth })));
  await choose('Everyday', 'Close…');
  const question = await screen.findByRole('alertdialog');
  expect(question.textContent).toContain('It still has a balance of $1,200.00. Closing keeps');
  expect(/your net worth leaves it out/.test(question.textContent)).toBe(says);
});

it.each([
  ['Hide', { hidden: true }, 'Everyday is hidden', { hidden: false }],
  ['Close', { closed: true }, 'Everyday is closed', { closed: false }],
])('%s can be undone, and the focus stays on the page', async (action, change, message, undo) => {
  const sent = open(serverWith(testAccount(1, 'Everyday'), testAccount(2, 'Bills')));
  await choose('Everyday', action);
  const toast = (await screen.findByText(message)).closest('li') as HTMLElement;
  await waitFor(() => expect(screen.queryByRole('link', { name: 'Everyday' })).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('grid', { name: 'Accounts' })),
  );
  fireEvent.click(within(toast).getByRole('button', { name: 'Undo' }));
  expect(await row('Everyday')).toBeTruthy();
  const changes = sent.filter(({ method }) => method === 'PATCH');
  expect(changes.map(({ body }) => body)).toEqual([change, undo]);
});

it('says what deleting removes, and gives the focus to the page when no account is left', async () => {
  const recurring = ['Rent', 'Weekly saving'];
  const refunds = { expected: 2, received: 1 };
  open(serverWith(testAccount(1, 'Everyday', { transactionCount: 12, recurring, refunds })));
  await choose('Everyday', 'Delete…');
  const question = await screen.findByRole('alertdialog', { name: 'Delete Everyday?' });
  expect(question.textContent).toContain('with all 12 of its transactions.');
  expect(question.textContent).toContain('What repeats goes too: Rent and Weekly saving.');
  expect(question.textContent).toContain('Its refunds go too: 2 expected and 1 received.');
  expect(question.textContent).toContain('Payments from other accounts stay as transfers');
  fireEvent.change(within(question).getByRole('textbox'), { target: { value: 'Everyday' } });
  fireEvent.click(within(question).getByRole('button', { name: 'Delete account' }));
  expect(await screen.findByRole('heading', { name: 'No accounts yet' })).toBeTruthy();
  expect(await screen.findByText('Everyday is deleted')).toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add account' })),
  );
});

it('leaves an account out of one thing at a time', async () => {
  const answer = serverWith(testAccount(1, 'Everyday'));
  const saved = gate();
  const sent = open(async (request) => {
    if (request.method === 'PATCH') await saved.opened;
    return answer(request);
  });
  await openMenu('Everyday');
  const option = (name: string) => screen.getByRole('menuitemcheckbox', { name });
  const isTicked = (name: string) => option(name).getAttribute('aria-checked');
  fireEvent.click(option('Plan'));
  await waitFor(() => expect(option('Plan').getAttribute('aria-disabled')).toBe('true'));
  await saved.open();
  for (const [name, isOn] of [
    ['Plan', true],
    ['Reports', true],
    ['Net worth', true],
    ['Reports', false],
  ] as const) {
    if (name !== 'Plan') fireEvent.click(option(name));
    await waitFor(() => expect(isTicked(name)).toBe(String(isOn)));
    await waitFor(() => expect(option(name).getAttribute('aria-disabled')).not.toBe('true'));
  }
  const changes = sent.filter(({ method }) => method === 'PATCH');
  expect(changes.map(({ body }) => body)).toEqual([
    { excludeFromPlan: true },
    { excludeFromReports: true },
    { excludeFromNetWorth: true },
    { excludeFromReports: false },
  ]);
});

it('starts each edit from the account as it is then', async () => {
  const answer = serverWith(testAccount(1, 'Everyday'), testAccount(2, 'Bills'));
  const loaded = gate();
  let isSaved = false;
  open(async (request) => {
    if (request.method === 'PATCH') isSaved = true;
    else if (isSaved) await loaded.opened;
    return answer(request);
  });
  const nameField = async () =>
    within(await screen.findByRole('dialog', { name: 'Edit account' })).getByRole<HTMLInputElement>(
      'textbox',
      { name: 'Name' },
    );
  await choose('Everyday', 'Edit…');
  fireEvent.change(await nameField(), { target: { value: 'Never saved' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  await choose('Bills', 'Edit…');
  expect((await nameField()).value).toBe('Bills');
  fireEvent.change(await nameField(), { target: { value: 'Household' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(isSaved).toBe(true));
  // The list has not loaded again yet, but the answer to the save is enough.
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  await choose('Household', 'Edit…');
  expect((await nameField()).value).toBe('Household');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await loaded.open();
  await choose('Everyday', 'Edit…');
  expect((await nameField()).value).toBe('Everyday');
});

it('corrects a balance from the first key typed', async () => {
  const sent = open(serverWith(testAccount(1, 'Everyday')));
  await choose('Everyday', 'Correct the balance…');
  const amount = await screen.findByRole('textbox', { name: 'Right balance' });
  await waitFor(() => expect(document.activeElement).toBe(amount));
  fireEvent.change(amount, { target: { value: '55' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(sent.find(({ method }) => method === 'POST')).toEqual({
    method: 'POST',
    path: `/api/accounts/${testId(1)}/corrections`,
    body: { balance: 5_500, date: today() },
  });
});

it('corrects a balance on the day of the server, and on no later one', async () => {
  browserAhead();
  open(serverWith(testAccount(1, 'Everyday')));
  await choose('Everyday', 'Correct the balance…');
  const day = await screen.findByLabelText<HTMLInputElement>('At the end of');
  expect(day.value).toBe('2026-04-30');
  fireEvent.change(day, { target: { value: '2026-05-01' } });
  expect(day.validationMessage).toBe('Enter a date on or before Apr 30, 2026');
});

it('says which days a correction can have, and forgets a refusal once the day is another', async () => {
  browserAhead();
  const refused = refusal(422, 'before_opening', 'This account opens on Mar 2, 2026.');
  const answer = Promise.withResolvers<Response>();
  const list = serverWith(testAccount(1, 'Everyday'));
  open((request) => (request.method === 'POST' ? answer.promise : list(request)));
  await choose('Everyday', 'Correct the balance…');
  const day = await screen.findByLabelText<HTMLInputElement>('At the end of');
  fireEvent.change(screen.getByRole('textbox', { name: 'Right balance' }), {
    target: { value: '55' },
  });
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
  const enter = (value: string) => {
    fireEvent.change(day, { target: { value } });
    fireEvent.blur(day);
  };
  enter('2026-05-01');
  expect(screen.getByRole('alert').textContent).toBe('Enter a date on or before Apr 30, 2026');
  enter('1850-01-01');
  save();
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toBe('Choose a day after 1899'),
  );
  enter('2026-02-15');
  save();
  await screen.findByRole('button', { name: 'Saving…' });
  answer.resolve(refused);
  expect((await screen.findByRole('alert')).textContent).toBe('This account opens on Mar 2, 2026.');
  enter('2026-03-15');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('invites to add the first account', async () => {
  open(() => ({ groups: [], hiddenCount: 0 }));
  expect(await screen.findByRole('heading', { name: 'No accounts yet' })).toBeTruthy();
  fireEvent.click(screen.getAllByRole('button', { name: 'Add account' })[0] as HTMLElement);
  expect(await screen.findByRole('dialog', { name: 'Add an account' })).toBeTruthy();
});

it('shows a saved account in its new group at once', async () => {
  const everyday = testAccount(1, 'Everyday', { balance: 5_000 });
  const answer = serverWith(everyday, testAccount(2, 'Bills', { balance: 700 }));
  let isSaved = false;
  open((request) => {
    if (request.method === 'GET') return isSaved ? new Promise(() => {}) : answer(request);
    isSaved = true;
    return { ...everyday, ...card, name: 'Card', balance: -5_000 };
  });
  await choose('Everyday', 'Edit…');
  const name = await screen.findByRole('textbox', { name: 'Name' });
  fireEvent.change(name, { target: { value: 'Card' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('link', { name: 'Card' })).toBeTruthy();
  expect(screen.getByText('Cash').closest('td')?.textContent).toBe('Cash$7.00');
  expect(screen.getByText('Credit').closest('td')?.textContent).toBe('Credit-$50.00');
});

it('leaves the focus on the page after the first account is added', async () => {
  const answer = serverWith(testAccount(1, 'First'));
  let isAdded = false;
  open((request) => {
    if (request.method === 'POST') {
      isAdded = true;
      return testAccount(1, 'First');
    }
    return isAdded ? answer(request) : { groups: [], hiddenCount: 0 };
  });
  const button = await screen.findByRole('button', { name: 'Add account' });
  button.focus();
  fireEvent.click(button);
  const dialog = await screen.findByRole('dialog', { name: 'Add an account' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), {
    target: { value: 'First' },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add account' }));
  await row('First');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add account' })),
  );
});

it('says so when the list cannot load, and tries again', async () => {
  let isBroken = true;
  open(() => (isBroken ? refusal(400, 'broken', 'Not today') : list));
  expect((await screen.findByRole('alert')).textContent).toContain('Not today');
  isBroken = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await row('Everyday')).toBeTruthy();
});

describe('the page of an account', () => {
  const account = testAccount(1, 'Everyday', { balance: 120_000 });
  const detail: AccountDetail = {
    account,
    range: { from: '2026-01-01', to: '2026-01-02' },
    series: [
      { date: '2026-01-01', balance: 0 },
      { date: '2026-01-02', balance: 120_000 },
    ],
    corrections: [{ id: testId(50), date: '2026-01-02', balance: 120_000, source: 'manual' }],
  };
  const path = `/accounts/${account.id}`;
  async function choosePeriod(name: string) {
    fireEvent.click(await screen.findByRole('button', { name: /^Period:/ }));
    fireEvent.click(await screen.findByRole('button', { name }));
  }

  it('asks for the period up to the day of the server, once that is known', async () => {
    browserAhead();
    learnToday(null);
    const asked = (): string[] =>
      sent.flatMap(({ path: each }) => (each.startsWith('/api/accounts/') ? [each] : []));
    const sent = open(
      () => Response.json(detail, { headers: { [todayHeader]: '2026-04-30' } }),
      path,
    );
    await screen.findByRole('region', { name: 'Balance' });
    await waitFor(() => expect(asked().at(-1)).toBe(`/api${path}?to=2026-04-30&from=2026-02-01`));
    const period = screen.getByRole('button', { name: 'Period: Recent 3 months' });
    expect(period.title).toBe('Feb 1, 2026 to Apr 30, 2026');
  });

  it('keeps the period in the address, and drops one that cannot be read', async () => {
    const sent = open(() => detail, path);
    await choosePeriod('All time');
    await waitFor(() => expect(router.state.location.search).toEqual({ range: 'all' }));
    expect(await screen.findByRole('button', { name: 'Period: All time' })).toBeTruthy();
    act(() => router.history.back());
    expect(await screen.findByRole('button', { name: 'Period: Recent 3 months' })).toBeTruthy();
    cleanup();

    open(() => detail, `${path}?range=last-1-year`);
    expect(await screen.findByRole('button', { name: 'Period: Last year' })).toBeTruthy();
    cleanup();
    open(() => detail, `${path}?range=soon`);
    expect(await screen.findByRole('button', { name: 'Period: Recent 3 months' })).toBeTruthy();
    cleanup();
    // It would begin after it ends, which is today.
    open(() => detail, `${path}?range=2099-01-01..`);
    expect(await screen.findByRole('button', { name: 'Period: Recent 3 months' })).toBeTruthy();
    expect(sent.length).toBeGreaterThan(0);
  });

  it('says so when it does not exist', async () => {
    open(() => refusal(404, 'not_found', 'No such account'), path);
    expect(await screen.findByRole('heading', { name: 'No such account' })).toBeTruthy();
  });

  it('lists the transactions of the account, and adds one to it', async () => {
    const sent = open(() => detail, path);
    const register = within(await screen.findByRole('region', { name: 'Transactions' }));
    await register.findByText('No transactions yet');
    fireEvent.click(register.getAllByRole('button', { name: 'Add transaction' })[0] as HTMLElement);
    const dialog = await screen.findByRole('dialog', { name: 'Add a transaction' });
    expect(within(dialog).getByLabelText(/^Account: /).textContent).toContain('Everyday');
    const requests = sent.filter((request) => request.path.startsWith('/api/transactions'));
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) expect(request.path).toContain(`account=${account.id}`);
  });

  it('keeps everything but the chart when a period cannot load', async () => {
    let isBroken = false;
    open(() => (isBroken ? refusal(422, 'broken', 'Not today') : detail), path);
    const register = await screen.findByRole('region', { name: 'Transactions' });
    isBroken = true;
    await choosePeriod('All time');
    const balance = screen.getByRole('region', { name: 'Balance' });
    expect((await within(balance).findByRole('alert')).textContent).toContain('Not today');
    expect(balance.textContent).toContain('$1,200.00');
    expect(screen.getByRole('region', { name: 'Transactions' })).toBe(register);
    isBroken = false;
    fireEvent.click(within(balance).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(within(balance).queryByRole('alert')).toBeNull());
    expect(screen.getByRole('region', { name: 'Transactions' })).toBe(register);
  });

  it('shows a change at once, even while a period cannot load', async () => {
    let isBroken = false;
    open(({ method }) => {
      if (method === 'PATCH') return { ...account, hidden: true };
      return isBroken ? refusal(422, 'broken', 'Not today') : detail;
    }, path);
    await screen.findByRole('region', { name: 'Transactions' });
    isBroken = true;
    await choosePeriod('All time');
    await screen.findByRole('alert');
    await choose('Everyday', 'Hide');
    const details = screen.getByRole('region', { name: 'Details' });
    expect(await within(details).findByText('Hidden')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Not today');
  });

  it('is gone when the account was deleted elsewhere', async () => {
    let isDeleted = false;
    open(({ method }) => {
      if (method === 'PATCH') isDeleted = true;
      if (method === 'PATCH') return account;
      return isDeleted ? refusal(404, 'not_found', 'No such account') : detail;
    }, path);
    await openMenu('Everyday');
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Plan' }));
    expect(await screen.findByRole('heading', { name: 'No such account' })).toBeTruthy();
  });

  it('removes a correction, says so and keeps the focus in its section', async () => {
    let { corrections } = detail;
    open(({ method }) => {
      if (method === 'GET') return { ...detail, corrections };
      corrections = [];
      return null;
    }, path);
    const section = await screen.findByRole('region', { name: 'Balance corrections' });
    const button = within(section).getByRole('button', { name: /^Remove the correction of/ });
    button.focus();
    fireEvent.click(button);
    expect(await screen.findByText(/^The correction of .+ is removed$/)).toBeTruthy();
    await waitFor(() => expect(within(section).queryByRole('button')).toBeNull());
    expect(document.activeElement).toBe(within(section).getByRole('heading'));
  });

  it('lists the balance of an import, which cannot be removed there', async () => {
    const [own] = detail.corrections as [BalanceCorrection];
    const imported = {
      ...{ id: testId(51), date: '2026-01-01', balance: 283_348 },
      source: 'import' as const,
    };
    open(() => ({ ...detail, corrections: [own, imported] }), path);
    const section = await screen.findByRole('region', { name: 'Balance corrections' });
    const items = within(section).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'Jan 2, 2026$1,200.00',
      'Jan 1, 2026From an import$2,833.48',
    ]);
    expect(items.map((item) => within(item).queryAllByRole('button').length)).toEqual([1, 0]);
  });

  it('lets the keyboard reach the list, which can scroll without a button in it', async () => {
    const corrections: BalanceCorrection[] = [
      { id: testId(51), date: '2026-01-01', balance: 283_348, source: 'import' },
    ];
    open(() => ({ ...detail, corrections }), path);
    const list = await screen.findByRole('list', { name: 'Balance corrections' });
    expect(within(list).queryByRole('button')).toBeNull();
    expect(list.tabIndex).toBe(0);
  });
});

describe('how far an account is imported', () => {
  const importedAs = (state: 'fine' | 'soon' | 'late') => ({
    imported: { through: '2026-03-31', until: '2026-06-29', daysBack: 90, state },
  });
  const listWith = (account: Partial<Account>): AccountList => ({
    groups: [{ kind: 'cash', accounts: [testAccount(1, 'Everyday', account)], subtotals: [] }],
    hiddenCount: 0,
  });

  it('is only in the list when it is time for another file', async () => {
    open(() => listWith(importedAs('fine')));
    expect((await row('Everyday')).textContent).not.toMatch(/import/i);
    cleanup();
    open(() => listWith(importedAs('soon')));
    expect((await row('Everyday')).textContent).toContain('Import a file by Jun 29, 2026');
    cleanup();
    open(() => listWith(importedAs('late')));
    expect((await row('Everyday')).textContent).toContain('Not imported since Mar 31, 2026');
  });

  it('is always on the page of the account, with what to do and why', async () => {
    const detail = (account: Partial<Account>): AccountDetail => ({
      ...{ account: testAccount(1, 'Everyday', account), series: [], corrections: [] },
      range: { from: '2026-01-01', to: today() },
    });
    const path = `/accounts/${testId(1)}`;
    const details = async () => within(await screen.findByRole('region', { name: 'Details' }));
    open(() => detail({}), path);
    expect((await details()).queryByText('Imported through')).toBeNull();
    cleanup();
    open(() => detail(importedAs('fine')), path);
    expect((await details()).getByText('Imported through').parentElement?.textContent).toBe(
      'Imported throughMar 31, 2026',
    );
    expect((await details()).queryByRole('note')).toBeNull();
    cleanup();
    open(() => detail(importedAs('soon')), path);
    expect((await details()).getByRole('note').textContent).toBe(
      'Import a file by Jun 29, 2026. Your bank may only let you download the last 90 days.',
    );
    cleanup();
    open(() => detail(importedAs('late')), path);
    expect((await details()).getByRole('note').textContent).toBe(
      'Your bank may only let you download the last 90 days, so the days after Mar 31, 2026 may not all be there any more. Import what you can get, and correct the balance if it is off.',
    );
  });

  it('has a reminder that can be dismissed, in the list and on the page', async () => {
    for (const path of ['/accounts', `/accounts/${testId(1)}`]) {
      let state: 'late' | 'fine' = 'late';
      const sent = open((request) => {
        if (request.method === 'PUT') {
          state = 'fine';
          return null;
        }
        const account = importedAs(state);
        return path === '/accounts'
          ? listWith(account)
          : {
              ...{ account: testAccount(1, 'Everyday', account), series: [], corrections: [] },
              range: { from: '2026-01-01', to: today() },
            };
      }, path);
      const name = 'Dismiss the import reminder of Everyday';
      const button = await screen.findByRole('button', { name });
      button.focus();
      fireEvent.click(button);
      await waitFor(() => expect(screen.queryByRole('button', { name })).toBeNull());
      expect(sent.filter(({ method }) => method === 'PUT')).toMatchObject([
        { path: `/api/imports/reminders/${testId(1)}`, body: { through: '2026-03-31' } },
      ]);
      expect(document.activeElement).toBe(document.querySelector('main'));
      cleanup();
    }
  });
});
