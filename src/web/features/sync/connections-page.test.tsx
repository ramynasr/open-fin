import { QueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SyncConnection, SyncLink, SyncRun, WaitingRows } from '@/shared/sync';
import { testId } from '@/web/lib/testing';
import { act, choose, openPage, press, refusal } from '../records/testing';

const HOST = 'demo-bank.example';
const TOKEN = 'very-secret-setup-token';

const link = (id: number, name: string, rest: Partial<SyncLink> = {}): SyncLink => ({
  ...{ id: testId(id), name, institution: 'Copper Loon Bank', currency: 'CAD', account: null },
  ...{
    problem: null,
    waiting: 0,
    waitingFromBefore: 0,
    needsCheck: false,
    vanished: [],
    invertAmounts: null,
    importedOtherwise: [],
    undoneImports: [],
    posted: [],
    otherCurrency: [],
    lastSyncedAt: null,
    ...rest,
  },
});
const run = (id: number, rest: Partial<SyncRun> = {}): SyncRun => ({
  ...{ id: testId(id), trigger: 'manual', status: 'succeeded', requests: 1, errors: [] },
  ...{ waiting: 3, added: 0, matched: 0, removed: 0 },
  ...{ startedAt: '2026-03-10T15:00:00.000Z', finishedAt: '2026-03-10T15:00:01.000Z', ...rest },
});
const everyday = { id: testId(1), name: 'Everyday' };
const connection = (rest: Partial<SyncConnection> = {}): SyncConnection => ({
  ...{ id: testId(80), provider: 'mock', host: HOST, status: 'active', lastError: null },
  ...{ lastSyncedAt: null, budget: { limit: 20, left: 19, freeAt: null }, runs: [] },
  links: [
    link(81, 'Day to Day', { account: everyday }),
    link(82, 'Dollars', { currency: 'USD' }),
    link(83, 'Euros', { currency: 'EUR' }),
  ],
  ...rest,
});

const open = (connections: SyncConnection[], answer: Parameters<typeof openPage>[1] = () => null) =>
  openPage('/settings/connections', (request) => {
    // The rest of the app, such as the bell, asks for things of its own.
    if (!request.path.startsWith('/api/sync')) return null;
    if (request.method !== 'GET' || request.path !== '/api/sync') return answer(request);
    return { offers: ['mock'], connections };
  });
const button = (name: string | RegExp) => screen.findByRole('button', { name });
const isDisabled = async (name: string) => {
  const found = (await button(name)) as HTMLButtonElement;
  return found.disabled || found.getAttribute('aria-disabled') === 'true';
};

const isLocked = (field: Element) => field.closest('fieldset[disabled]') !== null;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('connecting', () => {
  it('says what the owner needs while there is no connection', async () => {
    open([]);
    await screen.findByText('No bank is connected');
    screen.getByText(/works with the SimpleFIN protocol/);
    screen.getByText(/never sees your bank password/);
  });

  it('offers to try again when the page cannot load', async () => {
    openPage('/settings/connections', () => refusal(400, 'invalid', 'Something went wrong'));
    await screen.findByText('Your connections could not load');
    press('Try again');
  });

  it('says where the access is kept', async () => {
    open([]);
    fireEvent.click(await button('Connect a bank'));
    await screen.findByText(/kept as plain text in Open Fin’s database file/);
  });

  it('says beside the field that nothing, or no token, was pasted, and sends neither', async () => {
    const changes = open([]);
    fireEvent.click(await button('Connect a bank'));
    const field = (await screen.findByLabelText('Setup token')) as HTMLInputElement;
    press('Connect');
    expect((await screen.findByRole('alert')).textContent).toBe('Paste the token first');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: 'a'.repeat(100_000) } });
    expect(screen.queryByRole('alert')).toBeNull();
    press('Connect');
    expect((await screen.findByRole('alert')).textContent).toMatch(/^This is not a setup token\. /);
    expect(changes).toEqual([]);
  });

  it('ends the reason of a refusal before it says what to do', async () => {
    open([], () => refusal(500, 'internal', 'Something went wrong on the server'));
    fireEvent.click(await button('Connect a bank'));
    fireEvent.change(await screen.findByLabelText('Setup token'), { target: { value: TOKEN } });
    press('Connect');
    await screen.findByText('Something went wrong on the server. Paste the token again to retry.');
  });

  it.each([
    ['works', () => Response.json(connection(), { status: 201 })],
    ['is refused', () => refusal(422, 'credential', 'This is not a setup token.')],
  ])('keeps the token nowhere once it is sent and %s', async (_name, answer) => {
    const mount = vi.spyOn(QueryClient.prototype, 'mount');
    const changes = open([], answer);
    fireEvent.click(await button('Connect a bank'));
    const field = (await screen.findByLabelText('Setup token')) as HTMLInputElement;
    expect(field.type).toBe('password');
    fireEvent.change(field, { target: { value: TOKEN } });
    press('Connect');

    await waitFor(() => expect(field.value).toBe(''));
    await screen.findByText(/Connected to demo-bank|This is not a setup token/);
    expect(changes).toMatchObject([{ body: { provider: 'mock', credential: TOKEN } }]);
    const client = mount.mock.contexts[0] as QueryClient;
    const mutations = client.getMutationCache().getAll();
    expect(mutations).toHaveLength(1);
    const kept = [...mutations, ...client.getQueryCache().getAll()].map(({ state }) => state);
    expect(JSON.stringify(kept)).not.toContain(TOKEN);
    expect(document.documentElement.outerHTML).not.toContain(TOKEN);
    expect(window.location.href).not.toContain(TOKEN);
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(TOKEN);
  });
});

describe('a connection', () => {
  it('sends an account at the bank to one here, or to a new one', async () => {
    const changes = open([connection()], () => connection());
    fireEvent.click(await button('Choose the account for Dollars'));
    press('Save');
    await screen.findByText('Choose an account');
    await choose(/^Account: /, /Travel card/);
    press('Save');
    await waitFor(() => expect(changes).toHaveLength(1));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(await button('Choose the account for Dollars'));
    fireEvent.click(await screen.findByRole('radio', { name: 'A new one' }));
    press('Save');
    await waitFor(() => expect(changes).toHaveLength(2));
    const path = `/api/sync/links/${testId(82)}/mapping`;
    expect(changes).toEqual([
      { method: 'PUT', path, body: { to: 'account', accountId: testId(3) } },
      { method: 'PUT', path, body: { to: 'new', name: 'Dollars', type: 'chequing' } },
    ]);
  });

  it('offers only accounts in the same currency, and none for a currency there is not', async () => {
    const links = [link(81, 'Day to Day'), link(83, 'Euros', { currency: 'EUR' })];
    open([connection({ links })]);
    fireEvent.click(await button('Choose the account for Day to Day'));
    fireEvent.click(await screen.findByRole('combobox', { name: /^Account: / }));
    await screen.findByRole('option', { name: /Everyday/ });
    expect(screen.queryByRole('option', { name: /Travel card/ })).toBeNull();
    screen.getByText(/no accounts in this currency/);
    expect(screen.queryByRole('button', { name: /account for Euros/ })).toBeNull();
  });

  it('shows what went wrong and tries again', async () => {
    const message = 'Your provider could not be reached.';
    const failed = run(90, {
      ...{ status: 'failed', waiting: 0, errors: [{ code: 'unreachable', message }] },
    });
    const changes = open([connection({ lastError: message, runs: [failed] })], () =>
      connection({ runs: [run(91), failed] }),
    );
    const alert = await screen.findByRole('alert');
    within(alert).getByText(message);
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await screen.findByText('3 rows waiting');
    expect(changes).toMatchObject([{ path: `/api/sync/connections/${testId(80)}/sync` }]);
  });

  it.each([
    [{ added: 12, matched: 3, waiting: 0 }, '12 new transactions, 3 already here'],
    [{ added: 1, matched: 0, waiting: 2 }, '1 new transaction, 2 rows waiting'],
    [{ added: 0, matched: 0, waiting: 0 }, 'Nothing new at your bank'],
  ])('says what became of the rows: %o', async (counts, text) => {
    const synced = connection({ runs: [run(91, counts)] });
    const connections = [connection()];
    open(connections, () => {
      connections[0] = synced;
      return synced;
    });
    fireEvent.click(await button('Sync now'));
    await screen.findByText(text);
    fireEvent.click(screen.getByText('History'));
    const facts = text.startsWith('Nothing') ? 'Nothing new' : text.replaceAll(', ', ' · ');
    await screen.findByText(`By hand · ${facts} · 1 request`);
  });

  it('does not say that all went well when nothing got into the accounts', async () => {
    const lastError = 'What your bank sent could not be added to your accounts.';
    open([connection()], () => connection({ lastError, runs: [run(91, { waiting: 7 })] }));
    fireEvent.click(await button('Sync now'));
    await screen.findByText(lastError);
    expect(screen.queryByText('7 rows waiting')).toBeNull();
  });

  it.each([
    ['Remove', 'remove', 'vanished', 'No longer at the bank'],
    ['Keep', 'keep', 'vanished', 'No longer at the bank'],
    ['Add', 'add', 'posted', 'Posted after you deleted it'],
    ['Leave deleted', 'leave', 'posted', 'Posted after you deleted it'],
    ['Add', 'add', 'otherCurrency', 'Moved to another currency'],
    ['Leave out', 'leave', 'otherCurrency', 'Moved to another currency'],
  ] as const)(
    'lets the owner say %s (%s) to one that is %s',
    async (label, action, list, title) => {
      const rows = [{ id: testId(95), date: '2026-03-08', name: 'Hotel', amount: -9000 }];
      const connections = [
        connection({ links: [link(81, 'Day to Day', { account: everyday, [list]: rows })] }),
      ];
      const path = list === 'vanished' ? 'vanished' : 'posted';
      const changes = open(connections, () => {
        connections[0] = connection();
        return connection();
      });
      const section = within(await screen.findByRole('region', { name: title }));
      section.getByText(/90\.00/);
      fireEvent.click(section.getByRole('button', { name: `${label}: Hotel of Mar 8, 2026` }));
      await waitFor(() => expect(screen.queryByText('Hotel')).toBeNull());
      expect(changes).toEqual([
        {
          ...{ method: 'POST', path: `/api/sync/links/${testId(81)}/${path}` },
          body: { transactionId: testId(95), action },
        },
      ]);
    },
  );

  it('asks for a new token once access was taken away', async () => {
    const lastError = 'Your provider no longer accepts this connection.';
    const changes = open([connection({ status: 'needs_relink', lastError })], () => connection());
    const alert = await screen.findByRole('alert');
    fireEvent.click(within(alert).getByRole('button', { name: 'Link again…' }));
    fireEvent.change(await screen.findByLabelText('Setup token'), { target: { value: TOKEN } });
    press('Link again');
    await waitFor(() => expect(changes).toHaveLength(1));
    expect(changes).toMatchObject([
      { path: `/api/sync/connections/${testId(80)}/relink`, body: { credential: TOKEN } },
    ]);
  });

  it('leads to the provider when the bank wants the owner to sign in', async () => {
    const errors = [{ code: 'reauth' as const, message: 'Sign in again.' }];
    const runs = [run(90, { status: 'partial', errors })];
    open([connection({ lastError: 'Sign in again.', runs })]);
    const provider = await screen.findByRole('link', { name: HOST });
    expect(provider.getAttribute('href')).toBe(`https://${HOST}`);
  });

  it('cannot sync without a mapped account, without requests, or twice at once', async () => {
    const budget = { limit: 20, left: 0, freeAt: '2026-03-11T15:00:00.000Z' };
    open([connection({ links: [link(82, 'Dollars')] })]);
    expect(await isDisabled('Sync now')).toBe(true);
    cleanup();
    open([connection({ budget })]);
    expect(await isDisabled('Sync now')).toBe(true);
    screen.getByText(
      /All 20 requests are used up\. The daily sync goes on, and you can sync again from .*[ap]\.m\.$/,
    );
    cleanup();
    open([connection({ runs: [run(90, { status: 'running', finishedAt: null })] })]);
    expect(await isDisabled('Syncing…')).toBe(true);
  });

  it('shows the first rows for the owner to agree with, for that account', async () => {
    const links = [link(81, 'Day to Day', { account: everyday, waiting: 1, needsCheck: true })];
    const waiting: WaitingRows = {
      currency: 'CAD',
      rows: [
        {
          ...{ externalId: 'a', date: '2026-03-09', amount: -1234, pending: true },
          ...{ from: null, description: 'THE WALRUS LADLE 12', payee: 'The Walrus Ladle' },
        },
      ],
      balance: { date: '2026-03-10', bank: 5000, local: 4000 },
      ...{
        invertBalance: false,
        signs: [{ host: HOST, isInverted: false }],
        needsCheck: true,
        replacesFrom: null,
        replaced: 0,
        reading: 'as shown',
      },
    };
    const changes = open([connection({ links })], ({ method }) =>
      method === 'GET' ? waiting : connection(),
    );
    fireEvent.click(await button('Check 1 row of Day to Day'));
    await screen.findByText('The Walrus Ladle');
    screen.getByText('Pending');
    within(screen.getByRole('region', { name: 'Balance' })).getByText(/10\.00/);
    fireEvent.click(screen.getByRole('switch', { name: /what I owe without a minus/ }));
    await waitFor(() => expect(changes).toHaveLength(1));
    await waitFor(async () => expect(await isDisabled('These are right')).toBe(false));
    press('These are right');
    await waitFor(() => expect(changes).toHaveLength(2));
    const path = `/api/sync/links/${testId(81)}`;
    expect(changes).toEqual([
      { method: 'PATCH', path, body: { invertBalance: true } },
      { method: 'PATCH', path, body: { checkedFor: 'as shown' } },
    ]);
  });

  it('asks for another account when the bank changed the currency', async () => {
    const changed = { currency: 'USD', account: everyday, problem: 'currency' as const };
    open([connection({ links: [link(81, 'Day to Day', changed)] })]);
    await screen.findByText(/Your bank says USD now, and Everyday is in another currency/);
    fireEvent.click(await button('Change the account for Day to Day'));
    fireEvent.click(await screen.findByRole('combobox', { name: /^Account: / }));
    await screen.findByRole('option', { name: /Travel card/ });
    expect(screen.queryByRole('option', { name: /Everyday/ })).toBeNull();
  });

  it('says when the accounts may be others since it was linked again', async () => {
    const moved = { account: everyday, problem: 'provider' as const };
    open([connection({ links: [link(81, 'Day to Day', { ...moved, waiting: 2 })] })]);
    await screen.findByText(/leads to another provider now.*Sync, then check what comes/);
    cleanup();
    open([connection({ links: [link(81, 'Day to Day', { ...moved, needsCheck: true })] })]);
    await screen.findByText(/leads to another provider now.*Check what came/);
  });

  it('can be checked by its balance when there are no rows', async () => {
    const links = [link(81, 'Day to Day', { account: everyday, needsCheck: true })];
    const waiting: WaitingRows = {
      ...{ currency: 'CAD', rows: [], balance: { date: '2026-03-10', bank: 5000, local: null } },
      ...{
        invertBalance: false,
        signs: [],
        needsCheck: true,
        replacesFrom: null,
        replaced: 0,
        reading: 'as shown',
      },
    };
    const changes = open([connection({ links })], ({ method }) =>
      method === 'GET' ? waiting : connection(),
    );
    fireEvent.click(await button('Check the balance of Day to Day'));
    await screen.findByText('No transactions wait.');
    await waitFor(async () => expect(await isDisabled('These are right')).toBe(false));
    press('These are right');
    await waitFor(() => expect(changes).toMatchObject([{ body: { checkedFor: 'as shown' } }]));
  });

  it('has a name of its own next to another one at the same provider', async () => {
    open([connection(), connection({ id: testId(70) })]);
    await screen.findByRole('region', { name: HOST });
    screen.getByRole('region', { name: `${HOST} (2)` });
    await act(`${HOST} (2)`, 'Delete…');
    await screen.findByText(`Delete the connection to ${HOST} (2)?`);
  });

  const seen = (rest: Partial<WaitingRows> = {}): WaitingRows => ({
    ...{ currency: 'CAD', rows: [], balance: null, invertBalance: false, needsCheck: true },
    ...{ signs: [], replacesFrom: null, replaced: 0, reading: 'as shown', ...rest },
  });
  const row = (id: string, date: string, from: string | null) => ({
    ...{ externalId: id, date, amount: -100, pending: false, description: id, payee: null, from },
  });
  const checking = { account: everyday, waiting: 3, needsCheck: true, waitingFromBefore: 2 };
  const elsewhere = [link(81, 'Day to Day', { ...checking, problem: 'provider' })];

  it('lets nobody agree with rows that could not refresh', async () => {
    const links = [link(81, 'Day to Day', { account: everyday, needsCheck: true })];
    const balance = { date: '2026-03-10', bank: 5000, local: 4000 };
    let fails = false;
    open([connection({ links })], ({ method }) => {
      if (method !== 'GET') return connection({ links });
      return fails ? refusal(400, 'invalid', 'Something went wrong') : seen({ balance });
    });
    fireEvent.click(await button('Check the balance of Day to Day'));
    await waitFor(async () => expect(await isDisabled('These are right')).toBe(false));
    fails = true;
    fireEvent.click(screen.getByRole('switch', { name: /what I owe without a minus/ }));
    await screen.findByText(/These rows could not refresh/);
    expect(await isDisabled('These are right')).toBe(true);
    fails = false;
    press('Try again');
    await waitFor(async () => expect(await isDisabled('These are right')).toBe(false));
  });

  it('asks how the bank writes money out, with nothing chosen, before anyone can agree', async () => {
    const links = [link(81, 'Day to Day', { account: everyday, waiting: 1, needsCheck: true })];
    let isInverted: boolean | null = null;
    const changes = open([connection({ links })], ({ method, body }) => {
      if (method !== 'GET') {
        isInverted = (body as { amounts: { isInverted: boolean } }).amounts.isInverted;
        return connection({ links });
      }
      const rows = [{ ...row('SHOP', '2026-03-09', null), amount: isInverted ? -100 : 100 }];
      return seen({ rows, signs: [{ host: HOST, isInverted }] });
    });
    fireEvent.click(await button('Check 1 row of Day to Day'));
    await screen.findByText(/The amount below has no minus, as your bank sent it/);
    const group = screen.getByRole('group', { name: 'How your bank writes money out' });
    const answers = within(group).getAllByRole('radio') as HTMLInputElement[];
    expect(answers.map(({ checked }) => checked)).toEqual([false, false]);
    expect(await isDisabled('These are right')).toBe(true);
    screen.getByText(/First say above how your bank writes money out/);

    fireEvent.click(within(group).getByRole('radio', { name: 'Without a minus' }));
    await screen.findByText(/The amounts below are as Open Fin adds them/);
    expect(changes).toMatchObject([{ body: { amounts: { host: HOST, isInverted: true } } }]);
    screen.getByText(/[-−]\$?1\.00/);
    await waitFor(async () => expect(await isDisabled('These are right')).toBe(false));
  });

  it('asks for each of two providers', async () => {
    const rows = [row('NEW', '2026-03-09', null), row('OLD', '2026-01-09', 'old.example')];
    const signs = [
      { host: HOST, isInverted: false },
      { host: 'old.example', isInverted: null },
    ];
    open([connection({ links: elsewhere })], () => seen({ rows, signs }));
    fireEvent.click(await button('Check 3 rows of Day to Day'));
    await screen.findByRole('group', { name: 'How your bank writes money out, from old.example' });
    screen.getByRole('group', { name: `How your bank writes money out, from ${HOST}` });
    expect(await isDisabled('These are right')).toBe(true);
  });

  it('changes the answer later, and shows the imports that only the owner can undo', async () => {
    const checked = { account: everyday, invertAmounts: false };
    const connections = [connection({ links: [link(81, 'Day to Day', checked)] })];
    const others = Array.from({ length: 6 }, (_, index) => ({
      ...{ id: testId(90 + index), committedAt: '2026-03-10T15:00:00.000Z' },
    }));
    const changes = open(connections, () => {
      const now = { ...checked, invertAmounts: true, importedOtherwise: others };
      connections[0] = connection({ links: [link(81, 'Day to Day', now)] });
      return connections[0];
    });
    fireEvent.click(await button('Change how the amounts of Day to Day are read'));
    await screen.findByText(/What was imported stays as it is/);
    expect(await isDisabled('Save')).toBe(true);
    expect(screen.queryByRole('region', { name: 'Imported the other way round' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Without a minus' }));
    press('Save');
    const list = await screen.findByRole('region', { name: 'Imported the other way round' });
    expect(changes).toMatchObject([{ body: { amounts: { host: HOST, isInverted: true } } }]);
    const imports = within(list).getAllByRole('link') as HTMLAnchorElement[];
    expect(imports).toHaveLength(5);
    expect(imports[0]?.getAttribute('href')).toBe(`/settings/import/${testId(90)}`);
    within(list).getByText(/And 1 more/);
  });

  it.each([
    [true, 'only the rows of Day to Day. Those of your other accounts in it stay away.'],
    [false, 'the rows of Day to Day.'],
  ])(
    'names an import that was undone already (with other accounts: %s)',
    async (hasOthers, what) => {
      const undoneImports = [
        { id: testId(90), committedAt: '2026-03-10T15:00:00.000Z', hasOthers },
      ];
      const checked = { account: everyday, invertAmounts: false, undoneImports };
      open([connection({ links: [link(81, 'Day to Day', checked)] })]);
      fireEvent.click(await button('Change how the amounts of Day to Day are read'));
      const section = await screen.findByRole('region', { name: 'Undone already' });
      expect(section.textContent).toContain(`the next sync brings back ${what}`);
      expect(within(section).getAllByRole('link')).toHaveLength(1);
      screen.getByText(/change this first and undo the import after/);
    },
  );

  it.each([
    [[-100, 100], /^Look for a purchase below/],
    [
      [100, 200],
      /^All amounts below have no minus.*purchase, choose “Without.*pay, choose “With a/,
    ],
    [
      [-100, -200, 0],
      /^All amounts below have a minus.*purchase, choose “With a.*pay, choose “Without/,
    ],
    [[100], /^The amount below has no minus.*If it is money out/],
  ])('says what to look for among %j', async (sent, expected) => {
    const links = [link(81, 'Day to Day', { account: everyday, waiting: 1, needsCheck: true })];
    const rows = sent.map((amount, index) => ({ ...row(`R${index}`, '2026-03-09', null), amount }));
    open([connection({ links })], () => seen({ rows, signs: [{ host: HOST, isInverted: null }] }));
    fireEvent.click(await button('Check 1 row of Day to Day'));
    await screen.findByText(expected);
  });

  it.each([
    [0, 'Change how the amounts of Day to Day are read'],
    [2, 'See 2 rows of Day to Day'],
  ])('keeps the focus on the card once the rows are right, with %i left', async (waiting, next) => {
    const before = { account: everyday, waiting: 3, needsCheck: true, invertAmounts: false };
    const connections = [connection({ links: [link(81, 'Day to Day', before)] })];
    open(connections, ({ method }) => {
      const signs = [{ host: HOST, isInverted: false }];
      if (method === 'GET') return seen({ rows: [row('SHOP', '2026-03-09', null)], signs });
      const now = { ...before, waiting, needsCheck: false };
      connections[0] = connection({ links: [link(81, 'Day to Day', now)] });
      return connections[0];
    });
    const opener = await button('Check 3 rows of Day to Day');
    opener.focus();
    fireEvent.click(opener);
    await waitFor(async () => expect(await isDisabled('These are right')).toBe(false));
    press('These are right');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(async () => expect(document.activeElement).toBe(await button(next)));
  });

  it('has nothing to change before the first answer', async () => {
    open([connection()]);
    await button('Change the account for Day to Day');
    expect(screen.queryByRole('button', { name: /how the amounts/ })).toBeNull();
  });

  it('says what becomes of the rows of an earlier provider', async () => {
    const rows = [
      row('NEW', '2026-03-09', null),
      row('SAME DAYS', '2026-03-09', 'old.example'),
      row('OLDER', '2026-01-09', 'old.example'),
    ];
    const answers = [seen({ rows, replacesFrom: '2026-03-08', replaced: 1 }), seen({ rows })];
    for (const text of [
      /2 rows came from old\.example.*from Mar 8, 2026 on too.*1 old row .*dropped, and 1 older one stays/,
      /They stay until the new provider has sent the same days in full/,
    ]) {
      open([connection({ links: elsewhere })], () => answers.shift());
      fireEvent.click(await button('Check 3 rows of Day to Day'));
      await screen.findByText(text);
      expect(screen.getAllByText('From old.example')).toHaveLength(2);
      cleanup();
    }
  });

  it('says that another account does not get the rows of an earlier provider', async () => {
    open([connection({ links: elsewhere })]);
    fireEvent.click(await button('Change the account for Day to Day'));
    await screen.findByRole('radio', { name: 'A new one' });
    expect(screen.queryByText(/before you linked again/)).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'A new one' }));
    await screen.findByText(/2 waiting rows from before you linked again are dropped/);
    fireEvent.click(screen.getByRole('radio', { name: 'Leave out' }));
    await screen.findByText(/Rows that wait to be imported are dropped/);
    expect(screen.queryByText(/before you linked again/)).toBeNull();
  });

  it('shows no old rows once its connection was deleted elsewhere', async () => {
    const connections = [connection({ links: elsewhere })];
    const [rows, late] = [[row('KEPT ROW', '2026-03-09', null)], Promise.withResolvers<void>()];
    let isDeleted = false;
    open(connections, async () => {
      if (!isDeleted) return seen({ rows });
      await late.promise;
      return refusal(404, 'not_found', 'No such account at the bank');
    });
    fireEvent.click(await button('Check 3 rows of Day to Day'));
    await screen.findByText('KEPT ROW');
    press('Close');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    isDeleted = true;
    connections.pop();
    fireEvent.click(await button('Check 3 rows of Day to Day'));
    late.resolve();
    await screen.findByText('No such account at the bank');
    expect(screen.queryByText('KEPT ROW')).toBeNull();
    expect(screen.queryByRole('button', { name: 'These are right' })).toBeNull();
    // The page behind it is told too.
    await screen.findByText('No bank is connected');
  });

  it('locks what was chosen while it is saved, and gives it back after a refusal', async () => {
    const held = Promise.withResolvers<Response>();
    open([connection()], () => held.promise);
    fireEvent.click(await button('Choose the account for Dollars'));
    const radio = await screen.findByRole('radio', { name: 'A new one' });
    fireEvent.click(radio);
    press('Save');
    await waitFor(() => expect(isLocked(radio)).toBe(true));
    expect(isLocked(screen.getByRole('textbox', { name: 'Name' }))).toBe(true);
    held.resolve(refusal(409, 'account_linked', 'Take it off there first.'));
    await screen.findByText('Take it off there first.');
    expect(isLocked(radio)).toBe(false);
  });

  it('locks the token field while it is sent, and goes back to it after a refusal', async () => {
    const held = Promise.withResolvers<Response>();
    open([], () => held.promise);
    fireEvent.click(await button('Connect a bank'));
    const field = (await screen.findByLabelText('Setup token')) as HTMLInputElement;
    fireEvent.change(field, { target: { value: TOKEN } });
    screen.getByRole('button', { name: 'Connect' }).focus();
    press('Connect');
    await waitFor(() => expect(isLocked(field)).toBe(true));
    held.resolve(refusal(422, 'credential', 'This is not a setup token.'));
    await screen.findByText(/This is not a setup token/);
    expect(isLocked(field)).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(field));
  });

  it.each(['Sync now', 'Try again'])(
    'sends one request for a double press on “%s”',
    async (name) => {
      const lastError = name === 'Try again' ? 'Your bank could not be reached' : null;
      const changes = open([connection({ lastError })], () => connection());
      const sync = await button(name);
      // Both before the page is drawn anew.
      sync.click();
      sync.click();
      await waitFor(() => expect(changes).not.toHaveLength(0));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(changes).toHaveLength(1);
    },
  );

  it('keeps the focus on “Sync now” while it syncs', async () => {
    const held = Promise.withResolvers<SyncConnection>();
    open([connection()], () => held.promise);
    const sync = await button('Sync now');
    sync.focus();
    fireEvent.click(sync);
    await screen.findByText('Syncing…');
    expect(sync.getAttribute('aria-disabled')).toBe('true');
    expect(sync.hasAttribute('disabled')).toBe(false);
    expect(document.activeElement).toBe(sync);
    held.resolve(connection());
    await screen.findByText('Sync now');
    expect(document.activeElement).toBe(sync);
  });

  it('says so when the page cannot refresh', async () => {
    let fails = false;
    openPage('/settings/connections', ({ method }) => {
      if (method !== 'GET')
        return refusal(409, 'sync_running', 'This connection is syncing already');
      if (fails) return refusal(400, 'invalid', 'Something went wrong');
      return { offers: ['mock'], connections: [connection()] };
    });
    await button('Sync now');
    fails = true;
    press('Sync now');
    await screen.findByText(/could not refresh, so what it shows may be out of date/);
    screen.getByRole('region', { name: HOST });
    fails = false;
    press('Try again');
    await waitFor(() => expect(screen.queryByText(/could not refresh/)).toBeNull());
  });

  it('goes from the page when it was deleted elsewhere already', async () => {
    const connections = [connection()];
    let fails = false;
    openPage('/settings/connections', ({ method }) => {
      if (method !== 'GET') {
        fails = true;
        return refusal(404, 'not_found', 'No such connection');
      }
      // The list alone cannot tell.
      if (fails) return refusal(400, 'invalid', 'Something went wrong');
      return { offers: ['mock'], connections };
    });
    await act(HOST, 'Delete…');
    await screen.findByText(/Your accounts and transactions stay/);
    press('Delete connection');
    await screen.findByText('No bank is connected');
    expect(screen.queryByRole('region', { name: HOST })).toBeNull();
  });

  it('says once what is wrong with two accounts', async () => {
    const problem = { code: 'bank' as const, message: 'Failed to get all transactions' };
    const errors = ['a', 'b'].map((remoteId) => ({ ...problem, remoteId }));
    open([connection({ runs: [run(90, { status: 'partial', errors })] })]);
    expect(await screen.findAllByText(problem.message)).toHaveLength(1);
  });

  it('is deleted only once the owner confirms', async () => {
    const connections = [connection()];
    const changes = open(connections, () => {
      connections.pop();
      return null;
    });
    await act(HOST, 'Delete…');
    await screen.findByText(/Your accounts and transactions stay/);
    expect(changes).toHaveLength(0);
    press('Delete connection');
    await screen.findByText('No bank is connected');
    expect(changes).toMatchObject([{ method: 'DELETE' }]);
  });
});
