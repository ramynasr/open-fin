import type { SyncErrorCode, SyncProviderId, SyncRow } from '../../../shared/sync.ts';

/** An account as a provider lists it. */
export interface RemoteAccount {
  /** Unique within the connection, and the same in every answer. */
  remoteId: string;
  name: string;
  institution: string | null;
  currency: string;
}

export interface FetchedAccount extends RemoteAccount {
  /** With the bank's own sign. Null in a currency that Open Fin does not have, as are the rows. */
  balance: { date: string; amount: number } | null;
  rows: SyncRow[];
}

/** Something wrong with a part of an answer. */
export interface Problem {
  code: SyncErrorCode;
  /** Cleaned by the provider: one line, and nothing of the secret. */
  message: string;
  /** The accounts whose rows may be incomplete because of it. None for a mere notice. */
  affects: string[] | 'all';
}

export interface Answer<Account> {
  accounts: Account[];
  problems: Problem[];
}

export interface HttpRequest {
  method: 'GET' | 'POST';
  url: URL;
  headers?: Record<string, string>;
}
/** Sends one request and follows no redirect. Throws a `ProviderError` when there is no answer. */
export type HttpClient = (request: HttpRequest) => Promise<{ status: number; body: string }>;

export interface Access {
  /** Counts each request against the budget, and refuses it once that is used up. */
  http: HttpClient;
  /** Does only the counting, for a provider that sends its requests some other way. */
  count: () => void;
}

/**
 * Where accounts and transactions come from. An adapter knows the protocol and nothing of the
 * database; the rest of the feature knows nothing of the protocol. The secret is text that only the
 * adapter can read: an address with a password in it, or an API key.
 */
export interface SyncProvider {
  id: SyncProviderId;
  /** What it allows per connection in 24 hours. */
  requestsPerDay: number;
  /** How far back the first sync of an account goes. */
  firstSyncDays: number;
  /** Turns what the owner pasted into the secret to keep. A token may work only once. */
  connect: (credential: string, http: HttpClient) => Promise<{ secret: string; host: string }>;
  listAccounts: (secret: string, access: Access) => Promise<Answer<RemoteAccount>>;
  /** Rows posted or pending on `since` or later, with the balances. All that was asked for, or it throws. */
  fetchSince: (
    secret: string,
    query: { since: string; remoteIds: string[] },
    access: Access,
  ) => Promise<Answer<FetchedAccount>>;
}

const messages: Partial<Record<SyncErrorCode, string>> = {
  credential:
    'This is not a setup token. Copy all of it from your provider, without anything before or after it.',
  claimed:
    'This setup token does not exist or was used before. If you did not use it, someone else may have: remove it at your provider, then create a new one.',
  auth: 'Your provider no longer gives access. Create a new setup token there and link this connection again.',
  payment: 'Your provider asks for a payment. See to your subscription there, then try again.',
  address:
    'The address in this token is not one that Open Fin can use. It must be a public https address.',
  redirected: 'Your provider has moved to another address. Create a new setup token there.',
  unreachable: 'Your provider could not be reached. Check the internet connection, then try again.',
  timeout: 'Your provider took too long to answer. Try again later.',
  unavailable: 'Your provider has a problem of its own. Try again later.',
  too_large: 'Your provider sent more than Open Fin can take in. Nothing was saved.',
  leaked:
    'Your provider sent back a part of the secret that gives access. Nothing was saved. Tell your provider, and link again with a new setup token.',
  unreadable: 'Your provider sent something that Open Fin cannot read. Nothing was saved.',
  budget: 'All requests for today are used up. Your provider allows only so many a day.',
  demo_only: 'This copy of Open Fin runs with demo banks and does not contact real ones.',
  interrupted: 'This sync was cut short. Try again.',
  unexpected: 'Something went wrong in Open Fin. Nothing was saved.',
};

/**
 * Everything that can go wrong at a provider. The message is one of the above and nothing else, so
 * that no part of an address, an answer or a secret gets into a log or onto a page.
 */
export class ProviderError extends Error {
  readonly code: SyncErrorCode;

  constructor(code: SyncErrorCode) {
    super(messages[code] ?? messages.unexpected);
    this.name = 'ProviderError';
    this.code = code;
  }
}

/**
 * Runs what handles a secret. An error that is not a `ProviderError` could quote it: an address that
 * cannot be read comes with its text, and a failed query with its values. Such an error is replaced,
 * and only the places in the code it went through are logged.
 */
export async function guarded<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    const places = error instanceof Error ? (error.stack ?? '').match(/^ {4}at .*$/gm) : null;
    console.error('A bank connection failed unexpectedly.', places?.slice(0, 8).join('\n') ?? '');
    throw new ProviderError('unexpected');
  }
}
