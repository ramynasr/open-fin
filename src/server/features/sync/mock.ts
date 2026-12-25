import { addDays, today } from '../../../shared/dates.ts';
import { newId } from '../../../shared/ids.ts';
import type { SyncRow } from '../../../shared/sync.ts';
import { type FetchedAccount, ProviderError, type SyncProvider } from './provider.ts';

/*
 * Banks that do not exist, for tests, the demo data and development. Nothing here uses the network,
 * and every name and amount is invented.
 */

/** What to paste, and what then happens. */
export const mockTokens = {
  demo: 'Works. Each sync after the first brings one more purchase.',
  'demo-failing': 'The first sync fails, the next ones work.',
  'demo-expired': 'Access is refused until the connection is linked again.',
} as const;

/** How often something happens, on which day of that cycle, the amount in cents, and the text. */
type Habit = [every: number, on: number, amount: number, text: string, payee: string | null];

const banks: (Omit<FetchedAccount, 'rows' | 'balance'> & { balance: number; habits: Habit[] })[] = [
  {
    remoteId: 'loon/chequing',
    name: 'Day to Day 4821',
    institution: 'Copper Loon Bank',
    currency: 'CAD',
    balance: 318_245,
    habits: [
      [14, 3, 214_050, 'PAYROLL DEPOSIT MAPLE KETTLE LTD', 'Maple Kettle Ltd'],
      [7, 1, -8_412, 'GENTLE TURNIP GROCER #204', 'Gentle Turnip Grocer'],
      [3, 0, -475, 'CONTACTLESS PURCHASE LOPSIDED TEASPOON', null],
      [30, 12, -8_475, 'TIN PARSNIP INTERNET PAD', 'Tin Parsnip Internet'],
    ],
  },
  {
    remoteId: 'loon/dollars',
    name: 'US Dollars 7730',
    institution: 'Copper Loon Bank',
    currency: 'USD',
    balance: 164_020,
    habits: [
      [10, 4, -2_199, 'PIXEL TROMBONE GAMES', 'Pixel Trombone Games'],
      [28, 9, 12_500, 'TRANSFER IN', null],
    ],
  },
  {
    remoteId: 'loon-cards/rewards',
    name: 'Rewards Card 1192',
    institution: 'Copper Loon Cards',
    currency: 'CAD',
    // This one says what is owed without a minus, as some banks do.
    balance: 74_310,
    habits: [
      [4, 2, -3_150, 'THE WALRUS LADLE', 'The Walrus Ladle'],
      [30, 20, 60_000, 'PAYMENT - THANK YOU', null],
    ],
  },
  {
    remoteId: 'heron/euros',
    name: 'Travel Euros 0056',
    institution: 'Boreal Heron Credit Union',
    currency: 'EUR',
    balance: 0,
    habits: [],
  },
];

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** What the bank has from a day up to `on`. The same days always give the same rows. */
function rowsBetween(remoteId: string, habits: Habit[], since: string, on: string): SyncRow[] {
  const rows: SyncRow[] = [];
  for (let date = since; date < on; date = addDays(date, 1)) {
    const day = dayNumber(date);
    habits.forEach(([every, cycleDay, amount, description, payee], index) => {
      if (day % every !== cycleDay) return;
      // Groceries never cost the same twice; pay and bills do.
      const extra = every < 10 && amount < 0 ? -((day * 37) % 500) : 0;
      const externalId = `${remoteId}-${date}-${index}`;
      const row = { externalId, date, amount: amount + extra, description, payee };
      rows.push({ ...row, pending: false });
    });
  }
  return rows;
}

/** What each account holds, after `earlier` syncs. */
export function mockAccounts(since: string, on: string, earlier = 0): FetchedAccount[] {
  return banks.map(({ habits, balance, ...account }) => {
    const rows = rowsBetween(account.remoteId, habits, since, on);
    for (let count = 1; count <= earlier && habits.length > 0; count += 1) {
      rows.push({
        externalId: `${account.remoteId}-${on}-new-${count}`,
        date: on,
        amount: -100 * count,
        description: 'DAPPER MARMOT CAFE',
        payee: 'Dapper Marmot Cafe',
        pending: true,
      });
    }
    const isSupported = account.currency !== 'EUR';
    return { ...account, balance: isSupported ? { date: on, amount: balance } : null, rows };
  });
}

/** How often each secret has fetched, for as long as the server runs. */
const fetches = new Map<string, number>();

export const mock: SyncProvider = {
  id: 'mock',
  requestsPerDay: 24,
  firstSyncDays: 88,

  async connect(credential) {
    if (!Object.hasOwn(mockTokens, credential)) throw new ProviderError('credential');
    return { secret: `mock-secret:${credential}:${newId()}`, host: 'demo-bank.example' };
  },

  async listAccounts(_secret, { count }) {
    count();
    const accounts = banks.map(({ remoteId, name, institution, currency }) => {
      return { remoteId, name, institution, currency };
    });
    return { accounts, problems: [] };
  },

  async fetchSince(secret, { since, remoteIds }, { count }) {
    count();
    const [, scenario] = secret.split(':');
    const earlier = fetches.get(secret) ?? 0;
    fetches.set(secret, earlier + 1);
    if (scenario === 'demo-expired') throw new ProviderError('auth');
    if (scenario === 'demo-failing' && earlier === 0) throw new ProviderError('unreachable');
    const accounts = mockAccounts(since, today(), earlier);
    return { accounts: accounts.filter((one) => remoteIds.includes(one.remoteId)), problems: [] };
  },
};
