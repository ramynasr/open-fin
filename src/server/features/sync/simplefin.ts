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

/** Far more than any household has. Every sync blocks the server for as long as it reads. */
const [mostAccounts, mostProblems, mostRows] = [200, 200, 20_000];

const accountSet = z.object({
  errlist: z
    .array(
      z.object({
        code: z.string().max(100),
        msg: text,
        conn_id: id.nullish(),
        account_id: id.nullish(),
      }),
    )
    .max(mostProblems),
  /** From the first version, but some servers still put warnings here. */
  errors: z.array(text).max(mostProblems).nullish(),
  connections: z
    .array(z.object({ conn_id: id, name: text, org_name: text.nullish() }))
    .max(mostAccounts),
  accounts: z
    .array(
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
          .max(mostRows)
          .nullish(),
      }),
    )
    .max(mostAccounts),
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
  /** The same, but too short to tell from an ordinary word, such as the "demo" of a trial account. */
  words: string[];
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
    parts: parts.filter((part) => part.length > 5),
    words: parts.filter((part) => part.length <= 5),
  };
}

/** Whether the server repeats the secret anywhere. It may be in an id, where it cannot be hidden. */
function repeatsSecret(set: AccountSet, { parts }: Opened): boolean {
  const texts = [
    ...set.errlist.flatMap(({ code, msg, conn_id, account_id }) => [
      ...[code, msg, conn_id, account_id],
    ]),
    ...(set.errors ?? []),
    ...set.connections.flatMap(({ conn_id, name, org_name }) => [conn_id, name, org_name]),
    ...set.accounts.flatMap(({ id, name, conn_id, currency, transactions }) => [
      ...[id, name, conn_id, currency],
      ...(transactions ?? []).flatMap((row) => [row.id, row.description, row.payee]),
    ]),
  ].join('\n');
  return parts.some((part) => texts.includes(part));
}

/** Plain text on one line, whatever the server put in there. */
const clean = (value: string, length = 200) =>
  value
    .replaceAll(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
    .replaceAll(/\/\/[^/\s@]*@/g, '//')
    .trim()
    .slice(0, length)
    .toWellFormed();

/** Leaves the words out where they stand alone. Inside a longer word they mean something else. */
function withoutWords(value: string, words: string[]) {
  const isLetter = (text: string | undefined) => /[\p{L}\p{N}]/u.test(text ?? '');
  let rest = value;
  for (const word of words) {
    rest = rest.replaceAll(word, (_, at: number, all: string) =>
      isLetter(all[at - 1]) || isLetter(all[at + word.length]) ? word : '…',
    );
  }
  return rest;
}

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
  opened: Opened,
  { http }: Access,
  params: [string, string][],
): Promise<AccountSet> {
  const url = new URL(opened.base);
  url.pathname += '/accounts';
  url.search = new URLSearchParams([['version', '2'], ...params]).toString();
  const headers = { authorization: opened.authorization };
  const { status, body } = await http({ method: 'GET', url, headers });
  checkStatus(status);
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    // Its own error would quote what came.
    throw new ProviderError('unreadable');
  }
  const { data: set, error } = accountSet.safeParse(json);
  if (!set) {
    const isTooLong = error.issues.some((one) => one.code === 'too_big' && one.origin === 'array');
    throw new ProviderError(isTooLong ? 'too_large' : 'unreadable');
  }
  if (repeatsSecret(set, opened)) throw new ProviderError('leaked');
  return set;
}

const unreadable = (): never => {
  throw new ProviderError('unreadable');
};

function toRemote(account: AccountSet['accounts'][number], set: AccountSet) {
  const connection = set.connections.find(({ conn_id }) => conn_id === account.conn_id);
  return {
    remoteId: remoteIdOf(account.conn_id, account.id),
    name: clean(account.name) || 'Account without a name',
    institution: clean(connection?.org_name || connection?.name || '') || null,
    currency: clean(account.currency, 60),
  };
}

function toFetched(account: AccountSet['accounts'][number], set: AccountSet): FetchedAccount {
  const remote = toRemote(account, set);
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
  // `gen.api` is about what was asked for, so not all of it may have come.
  if (code === 'act.missingdata' || code === 'gen.api') return 'incomplete';
  return code.startsWith('con.') || code.startsWith('act.') ? 'bank' : 'notice';
};

function readProblems(set: AccountSet, asked: string[], { words }: Opened): Problem[] {
  const accounts = asked.map((remoteId) => ({ remoteId, ...splitRemoteId(remoteId) }));
  const textOf = (message: string) => withoutWords(clean(message, 300), words);
  const named = set.errlist.map(({ code: said, msg, conn_id, account_id }): Problem => {
    const bank = set.connections.find((connection) => connection.conn_id === conn_id);
    const name = bank && clean(bank.org_name || bank.name);
    const message = textOf(msg) || 'The provider reported a problem without saying which.';
    const code = codeOf(said);
    const about = accounts.filter(
      ({ connection, account }) =>
        (!conn_id || connection === conn_id) && (!account_id || account === account_id),
    );
    // A notice about nothing in particular can stay for months. The rows are all there.
    const isGeneral = !conn_id && !account_id;
    return {
      code,
      message: name ? `${name}: ${message}` : message,
      affects: !isGeneral ? about.map(({ remoteId }) => remoteId) : code === 'notice' ? [] : 'all',
    };
  });
  const others = (set.errors ?? []).map((message): Problem => {
    return { code: 'notice', message: textOf(message), affects: [] };
  });
  return [...named, ...others];
}

/** Each problem once. The same words about another account are another problem. */
const distinct = (problems: Problem[]): Problem[] => [
  ...new Map(problems.map((problem) => [JSON.stringify(problem), problem])).values(),
];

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
    const set = await readAccounts(opened, access, [['balances-only', '1']]);
    return {
      accounts: set.accounts.map((account) => toRemote(account, set)),
      problems: distinct(readProblems(set, [], opened)),
    };
  },

  async fetchSince(secret, { since, remoteIds }, access) {
    const opened = open(secret);
    const ids = remoteIds.map((remoteId): [string, string] => [
      'account',
      splitRemoteId(remoteId).account,
    ]);
    const pieces: FetchedAccount[][] = [];
    const problems: Problem[] = [];
    const now = Math.floor(Date.now() / 1000);
    // The day begins earlier in UTC than here, or later. `dayOf` can go by either.
    let start =
      Math.min(Date.parse(`${since}T00:00:00Z`), new Date(`${since}T00:00:00`).getTime()) / 1000;
    for (let isLast = false; !isLast; start += maxSpan) {
      isLast = start + maxSpan > now;
      const set = await readAccounts(opened, access, [
        ['start-date', String(start)],
        ...(isLast ? [] : [['end-date', String(start + maxSpan)] as [string, string]]),
        ['pending', '1'],
        ...ids,
      ]);
      pieces.push(set.accounts.map((account) => toFetched(account, set)));
      problems.push(...readProblems(set, remoteIds, opened));
    }
    // By what was asked for: an id can also be that of an account at another bank.
    const accounts = remoteIds.flatMap((remoteId) => {
      const latest = pieces.flat().findLast((account) => account.remoteId === remoteId);
      if (!latest) return [];
      const same = pieces.map((piece) =>
        piece.filter((one) => one.remoteId === remoteId && one.currency === latest.currency),
      );
      if (same.some((found) => found.length === 0)) {
        const message = `Your provider left out “${latest.name}” for some of the time asked for.`;
        problems.push({ code: 'incomplete', message, affects: [remoteId] });
      }
      return [{ ...latest, rows: same.flat().flatMap(({ rows }) => rows) }];
    });
    return { accounts, problems: distinct(problems) };
  },
};
