import { z } from 'zod';
import { toIsoDate } from '../../../shared/dates.ts';
import { currencySchema } from '../../../shared/money.ts';
import type { SyncErrorCode, SyncRow } from '../../../shared/sync.ts';
import { isPublicHost } from './http.ts';
import {
  type Access,
  type Answer,
  type FetchedAccount,
  type Problem,
  ProviderError,
  type RemoteAccount,
  type SyncProvider,
} from './provider.ts';

/*
 * The SimpleFIN protocol, version 2: https://www.simplefin.org/protocol.html. The owner pastes a setup
 * token, which is an address in Base64. A POST to it gives, once, the access URL: an address with a
 * user name and password in it, which is the secret.
 */

const daySeconds = 86_400;
/** The most that one request may cover. */
const maxSpan = 90 * daySeconds;

const text = z.string().max(10_000);
const id = z.string().min(1).max(1000);
/** Seconds since 1970, up to the year 2100. */
const moment = z.int().min(0).max(4_102_444_800);
const decimal = z.string().regex(/^[+-]?\d{1,18}(\.\d{1,18})?$/);

const accountSet = z.object({
  errlist: z.array(
    z.object({
      code: z.string().max(100),
      msg: text,
      conn_id: id.nullish(),
      account_id: id.nullish(),
    }),
  ),
  /** From the first version, but some servers still put warnings here. */
  errors: z.array(text).nullish(),
  connections: z.array(z.object({ conn_id: id, name: text, org_name: text.nullish() })),
  accounts: z.array(
    z.object({
      id,
      name: text,
      conn_id: id,
      currency: z.string().min(1).max(1000),
      balance: decimal,
      'balance-date': moment,
      transactions: z
        .array(
          z.object({
            id,
            posted: moment,
            amount: decimal,
            description: text,
            transacted_at: moment.nullish(),
            pending: z.boolean().nullish(),
            /** Not in the specification, but sent by some. */
            payee: text.nullish(),
          }),
        )
        .nullish(),
    }),
  ),
});
type AccountSet = z.infer<typeof accountSet>;

/** An address to call, or null. `URL.parse` and not `new URL`, whose error quotes the text. */
function publicUrl(value: string): URL | null {
  const url = URL.parse(value);
  return url?.protocol === 'https:' && isPublicHost(url.hostname) ? url : null;
}

/** The claim address in a setup token. */
function readToken(token: string): URL {
  const encoded = token.replaceAll(/\s/g, '');
  if (!/^[\w+/-]+={0,2}$/.test(encoded)) throw new ProviderError('credential');
  const decoded = Buffer.from(encoded, 'base64').toString('utf8').trim();
  if (!/^[a-z][a-z\d+.-]*:\/\/[\x21-\x7e]+$/i.test(decoded)) throw new ProviderError('credential');
  const url = publicUrl(decoded);
  if (!url || url.username || url.password) throw new ProviderError('address');
  return url;
}

interface Opened {
  base: URL;
  authorization: string;
  /** Everything that must never come out again. */
  parts: string[];
}

function openSecret(secret: string): Opened | null {
  const url = publicUrl(secret);
  if (!url?.username || !url.password) return null;
  let [user, password] = [url.username, url.password];
  try {
    [user, password] = [decodeURIComponent(user), decodeURIComponent(password)];
  } catch {
    // A bare percent sign in a password: it is meant as it stands.
  }
  const login = Buffer.from(`${user}:${password}`).toString('base64');
  const parts = [secret, login, url.username, url.password, user, password];
  const base = new URL(url.origin);
  base.pathname = url.pathname.replace(/\/+$/, '');
  return {
    base,
    authorization: `Basic ${login}`,
    // Shorter ones are ordinary words, such as the "demo" of a trial account.
    parts: parts.filter((part) => part.length > 5).sort((a, b) => b.length - a.length),
  };
}

/** Plain text on one line, without anything of the secret, whatever the server put in there. */
function cleaner({ parts }: Opened) {
  return (value: string, length = 200) => {
    let clean = value.replaceAll(/[\p{Cc}\p{Cf}\s]+/gu, ' ');
    for (const part of parts) clean = clean.replaceAll(part, '…');
    return clean
      .replaceAll(/\/\/[^/\s@]*@/g, '//')
      .trim()
      .slice(0, length)
      .toWellFormed();
  };
}
type Clean = ReturnType<typeof cleaner>;

/** Exact, without going through a fraction. Null for more decimals than the currency has. */
export function toMinorUnits(value: string): number | null {
  const [, sign, whole = '', cents = ''] = /^([+-]?)(\d+)(?:\.(\d{1,2})0*)?$/.exec(value) ?? [];
  if (whole === '') return null;
  const minor = Number(whole + cents.padEnd(2, '0'));
  if (!Number.isSafeInteger(minor)) return null;
  return sign === '-' && minor !== 0 ? -minor : minor;
}

/**
 * The day of a moment. Banks mostly know days only, which servers write as midnight in UTC; that is
 * still the day before in Canada. Any other time is a real one, so it counts here.
 */
export const dayOf = (seconds: number): string => {
  const date = new Date(seconds * 1000);
  return seconds % daySeconds === 0 ? date.toISOString().slice(0, 10) : toIsoDate(date);
};

/** The id of an account is unique only within its connection to a bank. */
const remoteIdOf = (connection: string, account: string) =>
  `${encodeURIComponent(connection)}/${account}`;
const splitRemoteId = (remoteId: string) => {
  const slash = remoteId.indexOf('/');
  return {
    connection: decodeURIComponent(remoteId.slice(0, slash)),
    account: remoteId.slice(slash + 1),
  };
};

function checkStatus(status: number) {
  if (status === 200) return;
  if (status === 401 || status === 403) throw new ProviderError('auth');
  if (status === 402) throw new ProviderError('payment');
  if (status === 429) throw new ProviderError('budget');
  if (status >= 300 && status < 400) throw new ProviderError('redirected');
  throw new ProviderError('unavailable');
}

async function readAccounts(
  { base, authorization }: Opened,
  { http }: Access,
  params: [string, string][],
): Promise<AccountSet> {
  const url = new URL(base);
  url.pathname += '/accounts';
  url.search = new URLSearchParams([['version', '2'], ...params]).toString();
  const { status, body } = await http({ method: 'GET', url, headers: { authorization } });
  checkStatus(status);
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    // Its own error would quote what came.
    throw new ProviderError('unreadable');
  }
  return accountSet.safeParse(json).data ?? unreadable();
}

const unreadable = (): never => {
  throw new ProviderError('unreadable');
};

function toRemote(account: AccountSet['accounts'][number], set: AccountSet, clean: Clean) {
  const connection = set.connections.find(({ conn_id }) => conn_id === account.conn_id);
  return {
    remoteId: remoteIdOf(account.conn_id, account.id),
    name: clean(account.name) || 'Account without a name',
    institution: clean(connection?.org_name || connection?.name || '') || null,
    currency: clean(account.currency, 60),
  };
}

function toFetched(
  account: AccountSet['accounts'][number],
  set: AccountSet,
  clean: Clean,
): FetchedAccount {
  const remote = toRemote(account, set, clean);
  if (!currencySchema.safeParse(remote.currency).success) {
    return { ...remote, balance: null, rows: [] };
  }
  const amountOf = (value: string) => toMinorUnits(value) ?? unreadable();
  const balance = { date: dayOf(account['balance-date']), amount: amountOf(account.balance) };
  const rows = (account.transactions ?? []).map((row): SyncRow => {
    const pending = row.pending ?? false;
    // Only a pending row may come without the day it posted.
    if (!row.posted && !pending) unreadable();
    const made = row.transacted_at || row.posted;
    return {
      externalId: row.id,
      date: pending ? (made ? dayOf(made) : balance.date) : dayOf(row.posted),
      amount: amountOf(row.amount),
      description: clean(row.description, 500),
      payee: clean(row.payee ?? '') || null,
      pending,
    };
  });
  return { ...remote, balance, rows };
}

const codeOf = (code: string): SyncErrorCode => {
  if (code === 'gen.auth') return 'auth';
  if (code === 'con.auth') return 'reauth';
  if (code === 'act.missingdata') return 'incomplete';
  return code.startsWith('con.') || code.startsWith('act.') ? 'bank' : 'notice';
};

function readProblems(set: AccountSet, asked: string[], clean: Clean): Problem[] {
  const named = set.errlist.map(({ code, msg, conn_id, account_id }): Problem => {
    const bank = set.connections.find((connection) => connection.conn_id === conn_id);
    const name = bank && clean(bank.org_name || bank.name);
    const said = clean(msg, 300) || 'The provider reported a problem without saying which.';
    const isAbout = (remoteId: string) => {
      const { connection, account } = splitRemoteId(remoteId);
      return (!conn_id || connection === conn_id) && (!account_id || account === account_id);
    };
    return {
      code: codeOf(code),
      message: name ? `${name}: ${said}` : said,
      affects: conn_id || account_id ? asked.filter(isAbout) : 'all',
    };
  });
  const others = (set.errors ?? []).map((message): Problem => {
    return { code: 'notice', message: clean(message, 300), affects: 'all' };
  });
  return [...named, ...others].filter(
    ({ message }, index, all) => all.findIndex((other) => other.message === message) === index,
  );
}

const open = (secret: string) => openSecret(secret) ?? unreadable();

export const simplefin: SyncProvider = {
  id: 'simplefin',
  requestsPerDay: 24,
  // The first request ends today, and may cover 90 days in all.
  firstSyncDays: 88,

  async connect(credential, http) {
    const { status, body } = await http({ method: 'POST', url: readToken(credential) });
    if (status === 403 || status === 404) throw new ProviderError('claimed');
    checkStatus(status);
    const secret = body.trim();
    const { base } = open(secret);
    return { secret, host: base.host };
  },

  async listAccounts(secret, access): Promise<Answer<RemoteAccount>> {
    const opened = open(secret);
    const clean = cleaner(opened);
    const set = await readAccounts(opened, access, [['balances-only', '1']]);
    return {
      accounts: set.accounts.map((account) => toRemote(account, set, clean)),
      problems: readProblems(set, [], clean),
    };
  },

  async fetchSince(secret, { since, remoteIds }, access) {
    const opened = open(secret);
    const clean = cleaner(opened);
    const ids = remoteIds.map((remoteId): [string, string] => [
      'account',
      splitRemoteId(remoteId).account,
    ]);
    const accounts = new Map<string, FetchedAccount>();
    const problems: Problem[] = [];
    const now = Math.floor(Date.now() / 1000);
    let start = Date.parse(`${since}T00:00:00Z`) / 1000;
    for (let isLast = false; !isLast; start += maxSpan) {
      isLast = start + maxSpan > now;
      const set = await readAccounts(opened, access, [
        ['start-date', String(start)],
        ...(isLast ? [] : [['end-date', String(start + maxSpan)] as [string, string]]),
        ['pending', '1'],
        ...ids,
      ]);
      for (const account of set.accounts) {
        const fetched = toFetched(account, set, clean);
        // An id can also be that of an account at another bank, which was not asked for.
        if (!remoteIds.includes(fetched.remoteId)) continue;
        const earlier = accounts.get(fetched.remoteId)?.rows ?? [];
        accounts.set(fetched.remoteId, { ...fetched, rows: [...earlier, ...fetched.rows] });
      }
      problems.push(...readProblems(set, remoteIds, clean));
    }
    return { accounts: [...accounts.values()], problems };
  },
};
