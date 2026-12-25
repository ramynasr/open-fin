import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Access } from './provider.ts';
import { dayOf, simplefin, toMinorUnits } from './simplefin.ts';
import { accessUrl, fakeBridge, password, seconds, secrets, setupToken, user } from './testing.ts';

let bridge: ReturnType<typeof fakeBridge>;
let access: Access;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-03-10T16:00:00Z'), toFake: ['Date'] });
  bridge = fakeBridge();
  access = { http: bridge.http, count: () => {} };
});
afterEach(() => vi.useRealTimers());

const tokenFor = (url: string) => Buffer.from(url).toString('base64');
const connect = (token: string) => simplefin.connect(token, bridge.http);
const fetchSince = (since = '2026-03-01', remoteIds = ['C1/A1', 'C1/A2', 'C2/A1', 'C2/A9']) =>
  simplefin.fetchSince(accessUrl, { since, remoteIds }, access);
const answer = (status: number, body: string) => {
  bridge.answer = () => ({ status, body });
};

describe('a setup token', () => {
  it('is used once and gives the secret', async () => {
    const wrapped = `${setupToken.slice(0, 20)}\n ${setupToken.slice(20)}`;
    expect(await connect(wrapped)).toEqual({ secret: accessUrl, host: 'bridge.example' });
    expect(bridge.requests).toHaveLength(1);
    expect(bridge.requests[0]).toMatchObject({ method: 'POST' });
    await expect(connect(setupToken)).rejects.toMatchObject({ code: 'claimed' });
  });

  it.each([
    ['credential', 'my bank password'],
    ['credential', tokenFor('no address')],
    ['address', tokenFor('http://bridge.example/claim/1')],
    ['address', tokenFor('file:///etc/passwd')],
    ['address', tokenFor('https://localhost/claim/1')],
    ['address', tokenFor('https://127.0.0.1/claim/1')],
    ['address', tokenFor('https://0x7f.1/claim/1')],
    ['address', tokenFor('https://[::1]/claim/1')],
    ['address', tokenFor('https://192.168.1.4:8443/claim/1')],
    ['address', tokenFor('https://someone:word@bridge.example/claim/1')],
  ])('with %s wrong is refused before anything is sent', async (code, token) => {
    await expect(connect(token)).rejects.toMatchObject({ code });
    expect(bridge.requests).toEqual([]);
  });

  it.each([
    ['redirected', 302, ''],
    ['unavailable', 500, ''],
    ['unreadable', 200, '<html>'],
    ['unreadable', 200, 'https://bridge.example/no-password'],
    ['unreadable', 200, `http://${user}:${password}@bridge.example/simplefin`],
    ['unreadable', 200, `https://${user}:${password}@10.0.0.8/simplefin`],
  ])('is %s when the bridge answers %i %s', async (code, status, body) => {
    answer(status, body);
    await expect(connect(setupToken)).rejects.toMatchObject({ code });
  });
});

it('lists accounts of both institutions, whatever their currency', async () => {
  const { accounts } = await simplefin.listAccounts(accessUrl, access);
  expect(accounts).toEqual([
    { remoteId: 'C1/A1', name: 'Chequing 0021', institution: 'Maple Bank', currency: 'CAD' },
    { remoteId: 'C1/A2', name: 'US Dollars 0044', institution: 'Maple Bank', currency: 'USD' },
    {
      remoteId: 'C2/A1',
      name: 'Card 9001',
      institution: 'Maple Bank Credit Card',
      currency: 'CAD',
    },
    expect.objectContaining({ remoteId: 'C2/A9', currency: 'https://bridge.example/points' }),
  ]);
  expect(String(bridge.requests[0]?.url)).toBe(
    'https://bridge.example/simplefin/accounts?version=2&balances-only=1',
  );
});

it('reads rows with the bank’s sign, exact amounts and calendar days', async () => {
  const { accounts, problems } = await fetchSince();
  expect(problems).toEqual([]);
  expect(accounts.map(({ rows }) => rows)).toEqual([
    [
      {
        ...{ externalId: 'T1', date: '2026-03-08', amount: -3000, pending: false },
        ...{ description: 'CORNER GROCER 0042', payee: 'Corner Grocer' },
      },
      {
        ...{ externalId: 'T2', date: '2026-03-09', amount: 214_050, pending: false },
        ...{ description: 'PAYROLL', payee: null },
      },
    ],
    [
      {
        ...{ externalId: 'T1', date: '2026-03-10', amount: -999, pending: true },
        ...{ description: 'APP STORE', payee: null },
      },
    ],
    [],
    [],
  ]);
  expect(accounts.map(({ balance }) => balance?.amount)).toEqual([
    152_075,
    6402,
    31_000,
    undefined,
  ]);
});

it('sends the password in a header only, and asks for the accounts by name', async () => {
  await fetchSince('2026-03-01', ['C1/A1']);
  const [request] = bridge.requests;
  expect(Object.fromEntries(request?.url.searchParams ?? [])).toEqual({
    ...{ version: '2', 'start-date': String(seconds('2026-03-01T00:00:00Z')) },
    ...{ pending: '1', account: 'A1' },
  });
  expect(String(request?.url)).not.toContain(password);
  expect(request?.headers?.authorization).toBe(`Basic ${btoa(`${user}:${password}`)}`);
});

it('leaves out an account of another bank that has the same id', async () => {
  const { accounts } = await fetchSince('2026-03-01', ['C2/A1']);
  expect(accounts.map(({ name }) => name)).toEqual(['Card 9001']);
});

it('asks for 90 days at a time, without a gap', async () => {
  await fetchSince('2025-08-01');
  const spans = bridge.requests.map(({ url: { searchParams: params } }) => [
    params.get('start-date'),
    params.get('end-date'),
  ]);
  expect(spans).toHaveLength(3);
  expect(spans[0]?.[1]).toBe(spans[1]?.[0]);
  expect(spans[1]?.[1]).toBe(spans[2]?.[0]);
  expect(spans[2]?.[1]).toBeNull();
  const [first, end] = (spans[0] ?? []).map(Number) as [number, number];
  expect(end - first).toBe(90 * 86_400);
});

it('covers its first sync with one request, late in the evening too', async () => {
  vi.setSystemTime(new Date('2026-03-11T03:59:00Z'));
  const day = new Date(Date.UTC(2026, 2, 10 - simplefin.firstSyncDays));
  await fetchSince(day.toISOString().slice(0, 10));
  expect(bridge.requests).toHaveLength(1);
});

describe('an answer', () => {
  it.each([
    ['auth', 403],
    ['payment', 402],
    ['redirected', 301],
    ['budget', 429],
    ['unavailable', 503],
  ])('is %s with status %i', async (code, status) => {
    answer(status, accessUrl);
    await expect(fetchSince()).rejects.toMatchObject({ code });
  });

  const first = () => bridge.set.accounts[0] as unknown as Record<string, unknown>;
  const firstRow = () => (first().transactions as Record<string, unknown>[])[0] ?? {};
  it.each<[string, () => unknown]>([
    ['no JSON', () => answer(200, `<html>${accessUrl}`)],
    ['no accounts', () => answer(200, '{"errlist":[]}')],
    ['a number for an amount', () => Object.assign(firstRow(), { amount: -30 })],
    ['a third decimal', () => Object.assign(firstRow(), { amount: '-30.005' })],
    ['words for an amount', () => Object.assign(firstRow(), { amount: '1e3' })],
    ['a posted row without its day', () => Object.assign(firstRow(), { posted: 0 })],
    ['a day out of range', () => Object.assign(firstRow(), { posted: 1e15 })],
    ['a balance that is missing', () => Object.assign(first(), { balance: null })],
  ])('with %s is refused as a whole', async (_, spoil) => {
    spoil();
    await expect(fetchSince()).rejects.toMatchObject({ code: 'unreadable' });
  });

  it('says which accounts its problems are about', async () => {
    bridge.set.errlist = [
      { code: 'con.auth', msg: 'Sign in again', conn_id: 'C1' },
      { code: 'act.missingdata', msg: 'Some rows are missing', conn_id: 'C2', account_id: 'A1' },
      { code: 'gen.', msg: '' },
    ];
    const { problems } = await fetchSince();
    expect(problems).toMatchObject([
      { code: 'reauth', message: 'Maple Bank: Sign in again', affects: ['C1/A1', 'C1/A2'] },
      { code: 'incomplete', affects: ['C2/A1'] },
      { code: 'notice', affects: 'all' },
    ]);
  });

  it('is cleaned of control characters and of the secret', async () => {
    const [account] = bridge.set.accounts;
    if (account) account.name = `Chequing\u0000\u202e ${password}`;
    bridge.set.errlist = [{ code: 'gen.', msg: `See ${accessUrl}\n<b>now</b>` }];
    const result = await fetchSince();
    expect(result.accounts[0]?.name).toBe('Chequing …');
    expect(result.problems[0]?.message).toBe('See … <b>now</b>');
    for (const secret of secrets) expect(JSON.stringify(result)).not.toContain(secret);
  });
});

it.each([
  ['0', 0],
  ['-0.00', 0],
  ['+12.3', 1230],
  ['-1234567.8900', -123_456_789],
  ['0.29', 29],
  ['1.005', null],
  ['99999999999999999', null],
])('reads %s exactly', (text, amount) => {
  expect(toMinorUnits(text)).toBe(amount);
});

it('takes midnight in UTC for a day, and any other time for a moment here', () => {
  expect(dayOf(seconds('2026-03-08T00:00:00Z'))).toBe('2026-03-08');
  expect(dayOf(seconds('2026-03-08T12:00:00Z'))).toBe('2026-03-08');
  expect(dayOf(seconds('2026-03-08T02:30:00Z'))).toBe('2026-03-07');
});
