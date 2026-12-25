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
  ...{ problem: null, waiting: 0, needsCheck: false, lastSyncedAt: null, ...rest },
});
const run = (id: number, rest: Partial<SyncRun> = {}): SyncRun => ({
  ...{ id: testId(id), trigger: 'manual', status: 'succeeded', requests: 1, rows: 3, errors: [] },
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
    if (request.method !== 'GET' || request.path !== '/api/sync') return answer(request);
    return { offers: ['mock'], connections };
  });
const button = (name: string | RegExp) => screen.findByRole('button', { name });
const isDisabled = async (name: string) => ((await button(name)) as HTMLButtonElement).disabled;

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
      ...{ status: 'failed', rows: 0, errors: [{ code: 'unreachable', message }] },
    });
    const changes = open([connection({ lastError: message, runs: [failed] })], () =>
      connection({ runs: [run(91), failed] }),
    );
    const alert = await screen.findByRole('alert');
    within(alert).getByText(message);
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await screen.findByText('3 new rows to look at');
    expect(changes).toMatchObject([{ path: `/api/sync/connections/${testId(80)}/sync` }]);
  });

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
          ...{ description: 'THE WALRUS LADLE 12', payee: 'The Walrus Ladle' },
        },
      ],
      balance: { date: '2026-03-10', bank: 5000, local: 4000 },
      ...{ invertBalance: false, needsCheck: true, reading: 'as shown' },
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
      ...{ invertBalance: false, needsCheck: true, reading: 'as shown' },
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
