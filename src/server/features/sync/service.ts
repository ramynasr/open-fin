import { and, desc, eq, isNotNull, ne } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  syncAccountLinks,
  syncConnections,
  syncRuns,
  transactionExternalIds,
} from '../../../db/schema/index.ts';
import { currencySchema } from '../../../shared/money.ts';
import type {
  LinkMapping,
  LinkUpdate,
  SyncConnection,
  SyncLink,
  SyncOverview,
  SyncProblem,
  SyncProviderId,
  SyncRun,
  WaitingRows,
} from '../../../shared/sync.ts';
import { fail } from '../../lib/errors.ts';
import { accountBalance } from '../../lib/ledger.ts';
import { createAccount } from '../accounts/service.ts';
import { guarded, ProviderError } from './provider.ts';
import { offeredProviders, providerOf, sendRequest } from './setup.ts';
import {
  accessFor,
  budgetOf,
  type Connection,
  changeState,
  findConnection,
  isCutShort,
  readConnections,
  readSecret,
  saveSecret,
  stateOf,
  type WaitingAccount,
} from './store.ts';

export type Link = typeof syncAccountLinks.$inferSelect;

const RUNS_SHOWN = 10;

/** Ends the request with what went wrong at the provider. */
export function refuse(error: unknown): never {
  if (error instanceof ProviderError) fail(422, error.message, { code: error.code });
  throw error;
}

export function readOverview(db: Db): SyncOverview {
  const connections = readConnections(db).map((connection) => viewConnection(db, connection));
  return { offers: offeredProviders(), connections };
}

export const readConnection = (db: Db, id: string): SyncConnection =>
  viewConnection(db, findConnection(db, id));

function viewConnection(db: Db, connection: Connection): SyncConnection {
  const { id, name, status, lastError, lastSyncedAt } = connection;
  const runs = db
    .select()
    .from(syncRuns)
    .where(eq(syncRuns.connectionId, id))
    .orderBy(desc(syncRuns.startedAt), desc(syncRuns.id))
    .limit(RUNS_SHOWN)
    .all();
  return {
    ...{ id, host: name, status, lastError, lastSyncedAt },
    provider: connection.provider as SyncProviderId,
    budget: budgetOf(connection),
    links: linksOf(db, id).map((link) => viewLink(db, link, connection)),
    runs: runs.map((run) => viewRun(run, connection)),
  };
}

export const linksOf = (db: Db, connectionId: string): Link[] =>
  db
    .select()
    .from(syncAccountLinks)
    .where(eq(syncAccountLinks.connectionId, connectionId))
    .orderBy(syncAccountLinks.institution, syncAccountLinks.remoteName, syncAccountLinks.id)
    .all();

const waitingFor = (connection: Connection, link: Link): WaitingAccount[] =>
  link.accountId === null
    ? []
    : stateOf(connection).waiting.flatMap((result) =>
        result.accounts.filter(({ linkId }) => linkId === link.id),
      );

/** An answer counts for one account here. When the rows go to another one, the owner is asked again. */
export const needsCheck = (connection: Connection, { id, accountId }: Link): boolean =>
  accountId !== null && stateOf(connection).checked[id] !== accountId;

function viewLink(db: Db, link: Link, connection: Connection): SyncLink {
  const { id, remoteName, institution, currency, accountId, lastSyncedAt } = link;
  const account = accountId
    ? db.select().from(accounts).where(eq(accounts.id, accountId)).get()
    : undefined;
  const waiting = waitingFor(connection, link);
  return {
    ...{ id, name: remoteName, institution, currency, lastSyncedAt },
    account: account ? { id: account.id, name: account.name } : null,
    waiting: waiting.reduce((sum, { rows }) => sum + rows.length, 0),
    needsCheck: waiting.length > 0 && needsCheck(connection, link),
  };
}

function viewRun(run: typeof syncRuns.$inferSelect, connection: Connection): SyncRun {
  const { id, trigger, startedAt, finishedAt, requests, importBatchId } = run;
  const { code, message } = new ProviderError('interrupted');
  const [status, errors] = isCutShort(run)
    ? ['failed' as const, [{ code, message }]]
    : [run.status, run.errors as SyncProblem[]];
  const result = stateOf(connection).waiting.find(({ runId }) => runId === id);
  const count = result?.accounts.reduce((sum, { rows }) => sum + rows.length, 0) ?? 0;
  return {
    ...{ id, trigger, status, startedAt, finishedAt, requests },
    rows: importBatchId && !result ? null : count,
    errors,
  };
}

/** Uses the token up, keeps the secret, and then asks what accounts there are. */
export async function connect(
  db: Db,
  { provider, credential }: { provider: SyncProviderId; credential: string },
): Promise<SyncConnection> {
  if (!offeredProviders().includes(provider)) {
    fail(422, 'This copy of Open Fin has no such provider', { code: 'provider' });
  }
  const id = await claim(credential, provider)
    .then((claimed) => saveSecret(db, claimed, { provider }))
    .catch(refuse);
  // The token works only once, so the connection stays even when its accounts cannot be read now.
  await listAccounts(db, id);
  return readConnection(db, id);
}

/** Gives a connection a new secret. Its accounts, history and what waits stay. */
export async function relink(db: Db, id: string, credential: string): Promise<SyncConnection> {
  const provider = providerOf(findConnection(db, id)).id;
  if (!offeredProviders().includes(provider)) refuse(new ProviderError('demo_only'));
  await claim(credential, provider)
    .then((claimed) => {
      findConnection(db, id);
      return saveSecret(db, claimed, { connectionId: id });
    })
    .catch(refuse);
  await listAccounts(db, id);
  return readConnection(db, id);
}

const claim = (credential: string, provider: SyncProviderId) =>
  guarded(() => providerOf({ provider }).connect(credential, sendRequest));

/** Reads which accounts there are at the bank. A failure is noted on the connection. */
export async function listAccounts(db: Db, connectionId: string) {
  const provider = providerOf(findConnection(db, connectionId));
  try {
    const { accounts: found, problems } = await guarded(() =>
      provider.listAccounts(readSecret(db, connectionId), accessFor(db, connectionId, 'manual')),
    );
    db.transaction((tx) => {
      findConnection(tx, connectionId);
      for (const { remoteId, name, institution, currency } of found) {
        const names = { remoteName: name, institution, currency };
        tx.insert(syncAccountLinks)
          .values({ connectionId, remoteId, ...names })
          .onConflictDoUpdate({
            target: [syncAccountLinks.connectionId, syncAccountLinks.remoteId],
            set: names,
          })
          .run();
      }
      const refused = problems.find(({ code }) => code === 'auth');
      tx.update(syncConnections)
        .set({
          lastError: problems[0]?.message ?? null,
          status: refused ? 'needs_relink' : 'active',
        })
        .where(eq(syncConnections.id, connectionId))
        .run();
    });
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    noteFailure(db, connectionId, error);
  }
}

export function noteFailure(db: Db, connectionId: string, { code, message }: ProviderError) {
  db.update(syncConnections)
    .set({ lastError: message, ...(code === 'auth' && { status: 'needs_relink' as const }) })
    .where(eq(syncConnections.id, connectionId))
    .run();
}

const findLink = (db: Db, id: string): Link =>
  db.select().from(syncAccountLinks).where(eq(syncAccountLinks.id, id)).get() ??
  fail(404, 'No such account at the bank');

/** Says where the rows of an account at the bank go. */
export function mapLink(db: Db, linkId: string, mapping: LinkMapping): SyncConnection {
  return db.transaction((tx) => {
    const link = findLink(tx, linkId);
    const accountId = accountFor(tx, link, mapping);
    if (accountId !== link.accountId) {
      // The new account gets all that the bank still has, and not only what is new since then.
      tx.update(syncAccountLinks)
        .set({ accountId, lastSyncedAt: null, invertBalance: false })
        .where(eq(syncAccountLinks.id, linkId))
        .run();
      forgetRows(tx, link, accountId === null);
      if (accountId && link.accountId) moveIds(tx, link, accountId);
    }
    return readConnection(tx, link.connectionId);
  });
}

function accountFor(db: Db, link: Link, mapping: LinkMapping): string | null {
  if (mapping.to === 'none') return null;
  const { data: currency } = currencySchema.safeParse(link.currency);
  if (!currency) {
    fail(422, `Open Fin has no accounts in ${link.currency}`, { code: 'no_such_currency' });
  }
  if (mapping.to === 'new') {
    const { name, type } = mapping;
    return createAccount(db, { name, type, currency, institution: link.institution }).id;
  }
  const { accountId } = mapping;
  const account =
    db.select().from(accounts).where(eq(accounts.id, accountId)).get() ??
    fail(404, 'No such account');
  if (account.currency !== currency) {
    const message = `“${account.name}” is in ${account.currency} and this one is in ${currency}. Choose an account in ${currency}.`;
    fail(422, message, { code: 'currency_mismatch' });
  }
  // Two sources for one account would bring everything twice.
  const other = db
    .select()
    .from(syncAccountLinks)
    .where(and(eq(syncAccountLinks.accountId, accountId), ne(syncAccountLinks.id, link.id)))
    .get();
  if (other) {
    const message = `“${account.name}” already gets the transactions of “${other.remoteName}”. Take it off there first.`;
    fail(409, message, { code: 'account_linked' });
  }
  return accountId;
}

/** What went to the import must come again for another account. What waits goes to that one too. */
const forgetRows = (db: Db, link: Link, isWaitingToo: boolean) =>
  changeState(db, link.connectionId, ({ waiting, handedOver }) => ({
    handedOver: { ...handedOver, [link.id]: [] },
    waiting: waiting.map(({ runId, accounts }) => ({
      runId,
      accounts: accounts.filter(({ linkId }) => !isWaitingToo || linkId !== link.id),
    })),
  }));

/** The bank's ids of transactions go along to the account that will report them from now on. */
function moveIds(db: Db, link: Link, accountId: string) {
  const { id: source } = providerOf(findConnection(db, link.connectionId));
  const ids = transactionExternalIds;
  const isOld = and(eq(ids.accountId, link.accountId as string), eq(ids.source, source));
  const old = db.select().from(ids).where(isOld).all();
  db.delete(ids).where(isOld).run();
  for (const row of old) {
    db.insert(ids)
      .values({ ...row, accountId })
      .onConflictDoNothing()
      .run();
  }
}

export function updateLink(
  db: Db,
  linkId: string,
  { invertBalance, checkedFor }: LinkUpdate,
): SyncConnection {
  return db.transaction((tx) => {
    const link = findLink(tx, linkId);
    if (invertBalance !== undefined) {
      tx.update(syncAccountLinks)
        .set({ invertBalance })
        .where(eq(syncAccountLinks.id, linkId))
        .run();
    }
    if (checkedFor) {
      const connection = findConnection(tx, link.connectionId);
      if (checkedFor !== link.accountId || waitingFor(connection, link).length === 0) {
        fail(409, 'This account has changed since. Look at it again.', { code: 'link_changed' });
      }
      changeState(tx, link.connectionId, ({ checked }) => ({
        checked: { ...checked, [linkId]: checkedFor },
      }));
    }
    return readConnection(tx, link.connectionId);
  });
}

/** What waits for one account, with the balance of the bank beside the one here. */
export function readWaiting(db: Db, linkId: string): WaitingRows {
  const link = findLink(db, linkId);
  const connection = findConnection(db, link.connectionId);
  const { data: currency } = currencySchema.safeParse(link.currency);
  if (!link.accountId || !currency) fail(422, 'Choose an account for these rows first');
  const waiting = waitingFor(connection, link);
  const balance = waiting.findLast((result) => result.balance)?.balance;
  return {
    currency,
    rows: waiting
      .flatMap(({ rows }) => rows)
      .reverse()
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)),
    balance: balance
      ? {
          date: balance.date,
          bank: signed(balance.amount, link),
          local: accountBalance(db, link.accountId, balance.date),
        }
      : null,
    invertBalance: link.invertBalance,
    needsCheck: waiting.length > 0 && needsCheck(connection, link),
  };
}

/** The balance with the sign that Open Fin uses: below zero for what is owed. */
export const signed = (amount: number, { invertBalance }: Pick<Link, 'invertBalance'>): number =>
  invertBalance && amount !== 0 ? -amount : amount;

export const mappedLinks = (db: Db, connectionId: string): (Link & { accountId: string })[] =>
  db
    .select()
    .from(syncAccountLinks)
    .where(
      and(eq(syncAccountLinks.connectionId, connectionId), isNotNull(syncAccountLinks.accountId)),
    )
    .all() as (Link & { accountId: string })[];
