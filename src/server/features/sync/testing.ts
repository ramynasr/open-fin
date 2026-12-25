import type { Db } from '../../../db/client.ts';
import type { LinkUpdate, WaitingRows } from '../../../shared/sync.ts';
import type { HttpClient, HttpRequest } from './provider.ts';
import { runSync } from './run.ts';
import { readConnection, updateLink } from './service.ts';

/*
 * A SimpleFIN server that exists in memory only. The shape is that of the protocol; every name,
 * number, amount, address and password is invented.
 */

export const user = 'user-Zq81kfmw';
export const password = 'pass-Xw77RrT0';
export const accessUrl = `https://${user}:${password}@bridge.example/simplefin`;
export const claimUrl = 'https://bridge.example/simplefin/claim/claim-Jj20dkeL';
export const setupToken = Buffer.from(claimUrl).toString('base64');
/** None of these may ever be seen outside the database. */
export const secrets = [
  ...[user, password, setupToken, 'claim-Jj20dkeL'],
  Buffer.from(`${user}:${password}`).toString('base64'),
];

export const seconds = (time: string) => Date.parse(time) / 1000;

/** Two institutions, one for the bank and one for its card, as Canadian banks can be listed. */
export const accountSet = () => ({
  errlist: [] as Record<string, unknown>[],
  connections: [
    { conn_id: 'C1', name: 'Maple Bank login', org_id: 'O1', org_name: 'Maple Bank' },
    { conn_id: 'C2', name: 'Maple Bank Credit Card', org_id: 'O2' },
  ].map((connection) => ({ ...connection, sfin_url: 'https://bridge.example/simplefin' })),
  accounts: [
    {
      ...{ id: 'A1', name: 'Chequing 0021', conn_id: 'C1', currency: 'CAD' },
      ...{ balance: '1520.75', 'balance-date': seconds('2026-03-10T15:00:00Z') },
      transactions: [
        {
          ...{ id: 'T1', posted: seconds('2026-03-08T00:00:00Z'), amount: '-30.00' },
          ...{ description: 'CORNER GROCER 0042', payee: 'Corner Grocer', mcc: '5411' },
        },
        {
          ...{ id: 'T2', posted: seconds('2026-03-09T12:00:00Z'), amount: '2140.5' },
          description: 'PAYROLL',
        },
      ] as Record<string, unknown>[],
    },
    {
      ...{ id: 'A2', name: 'US Dollars 0044', conn_id: 'C1', currency: 'USD' },
      ...{ balance: '64.02', 'balance-date': seconds('2026-03-10T15:00:00Z') },
      // The protocol lets two accounts use one id.
      transactions: [
        {
          ...{ id: 'T1', posted: 0, transacted_at: seconds('2026-03-10T14:00:00Z') },
          ...{ amount: '-9.99', description: 'APP STORE', pending: true },
        },
      ],
    },
    {
      ...{ id: 'A1', name: 'Card 9001', conn_id: 'C2', currency: 'CAD', balance: '310.00' },
      ...{ 'balance-date': seconds('2026-03-10T15:00:00Z'), transactions: [] },
    },
    {
      ...{ id: 'A9', name: 'Points', conn_id: 'C2', currency: 'https://bridge.example/points' },
      ...{ balance: '12.125', 'balance-date': seconds('2026-03-10T15:00:00Z'), transactions: [] },
    },
  ],
});
export type AccountSet = ReturnType<typeof accountSet>;

/** Answers like a bridge. Change `set`, or give `answer` to say something else altogether. */
export function fakeBridge() {
  const requests: HttpRequest[] = [];
  const bridge = {
    requests,
    set: accountSet(),
    answer: null as (() => { status: number; body: string } | Promise<never>) | null,
    http: (async (request) => {
      requests.push(request);
      if (bridge.answer) return bridge.answer();
      if (request.method === 'POST') {
        const isFirst = requests.filter(({ method }) => method === 'POST').length === 1;
        return isFirst ? { status: 200, body: `${accessUrl}\n` } : { status: 403, body: 'Used' };
      }
      return { status: 200, body: JSON.stringify(bridge.set) };
    }) as HttpClient,
  };
  return bridge;
}

/** Both without the import that follows them in the app, to look at what waits for it. */
export async function syncOnly(db: Db, id: string) {
  await runSync(db, id, 'manual');
  return readConnection(db, id);
}
export function updateOnly(db: Db, linkId: string, changes: LinkUpdate) {
  try {
    return { status: 200, body: updateLink(db, linkId, changes) };
  } catch (error) {
    return { status: (error as { status?: number }).status };
  }
}

type Call = (
  method: string,
  path: string,
  json?: object,
) => Promise<{ status: number; body: unknown }>;
/** Says for each host with rows that wait whether it writes money out above zero, as the owner does. */
export async function answerSigns(call: Call, path: string, isInverted = (_host: string) => false) {
  const { signs } = (await call('GET', `${path}/waiting`)).body as WaitingRows;
  for (const { host } of signs) {
    await call('PATCH', path, { amounts: { host, isInverted: isInverted(host) } });
  }
}
