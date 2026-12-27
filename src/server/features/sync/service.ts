import { and, desc, eq, ne, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  syncAccountLinks,
  syncConnections,
  syncRuns,
  transactionExternalIds,
} from '../../../db/schema/index.ts';
import { addDays, toIsoDate } from '../../../shared/dates.ts';
import { currencySchema } from '../../../shared/money.ts';
import type {
  LinkMapping,
  LinkUpdate,
  SyncConnection,
  SyncLink,
  SyncOverview,
  SyncProblem,
  SyncProviderId,
  SyncRow,
  SyncRun,
  WaitingRows,
} from '../../../shared/sync.ts';
import { fail } from '../../lib/errors.ts';
import { accountBalance } from '../../lib/ledger.ts';
import { createAccount } from '../accounts/service.ts';
import { readPosted } from './posted.ts';
import { guarded, ProviderError } from './provider.ts';
import { offeredProviders, providerOf, sendRequest } from './setup.ts';
import { answerSign, asHere, invertsAmounts, readOtherwise, readUndone, signed } from './signs.ts';
import {
  accessFor,
  budgetOf,
  type Connection,
  changeState,
  findConnection,
  inOneStep,
  isCurrentSecret,
  isCutShort,
  KEPT_DAYS,
  readConnections,
  readSecret,
  saveSecret,
  stateOf,
  type WaitingAccount,
  type WaitingResult,
} from './store.ts';
import { readVanished } from './vanished.ts';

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

/**
 * How the rows and the balance of an account at the bank are read. The owner agrees with exactly one
 * reading, so a change to any part of it asks them again.
 */
export const readingOf = (
  connection: Pick<Connection, 'name' | 'state'>,
  { id, remoteId, accountId, currency, invertBalance }: Link,
): string => {
  const signs = Object.entries(stateOf(connection).invertAmounts[id] ?? {}).sort();
  return JSON.stringify([connection.name, remoteId, accountId, currency, invertBalance, signs]);
};

/** Takes back what the owner agreed with, also for when the old reading returns later. */
export const dropCheck = (db: Db, { id, connectionId }: Link) =>
  changeState(db, connectionId, ({ checked: { [id]: _, ...checked } }) => ({ checked }));

/** Notes that the bank changed the currency of an account. */
export function noteCurrency(db: Db, link: Link, currency: string) {
  if (link.currency === currency) return;
  db.update(syncAccountLinks).set({ currency }).where(eq(syncAccountLinks.id, link.id)).run();
  dropCheck(db, link);
}

const waitingFor = (connection: Connection, link: Link): WaitingAccount[] =>
  link.accountId === null ? [] : resultsOf(stateOf(connection).waiting, link);
const resultsOf = (waiting: WaitingResult[], link: Link): WaitingAccount[] =>
  waiting.flatMap(({ accounts }) => accounts.filter(({ linkId }) => linkId === link.id));

/** A row of zero is the same both ways, so it shows nobody how the bank writes money out. */
const showsSign = ({ rows }: WaitingAccount) => rows.some(({ amount }) => amount !== 0);

/** Whether it is known which way the money went in all rows that wait. */
const hasSigns = (connection: Connection, link: Link): boolean =>
  waitingFor(connection, link).every(
    (account) =>
      !showsSign(account) || invertsAmounts(connection, link.id, account.host) !== undefined,
  );

/**
 * Whether the owner has agreed with what comes from this account at the bank, read as it is now. One
 * that had no rows then is asked about again with the first ones.
 */
export const isChecked = (connection: Connection, link: Link): boolean =>
  stateOf(connection).checked[link.id] === readingOf(connection, link) &&
  hasSigns(connection, link);

/** Whether something came that shows how the account is read now. */
const canCheck = (connection: Connection, link: Link): boolean =>
  waitingFor(connection, link).some(
    ({ host, currency }) => host === connection.name && currency === link.currency,
  );
const needsCheck = (connection: Connection, link: Link): boolean =>
  !isChecked(connection, link) && canCheck(connection, link);

const countOf = (results: WaitingAccount[]) =>
  results.reduce((sum, { rows }) => sum + rows.length, 0);

function viewLink(db: Db, link: Link, connection: Connection): SyncLink {
  const { id, remoteName, institution, currency, accountId, lastSyncedAt } = link;
  const account = accountId
    ? db.select().from(accounts).where(eq(accounts.id, accountId)).get()
    : undefined;
  const hasOtherCurrency = account !== undefined && account.currency !== currency;
  const hasMoved = account !== undefined && stateOf(connection).moved.includes(id);
  const waiting = waitingFor(connection, link);
  return {
    ...{ id, name: remoteName, institution, currency, lastSyncedAt },
    account: account ? { id: account.id, name: account.name } : null,
    problem: hasOtherCurrency ? 'currency' : hasMoved ? 'provider' : null,
    waiting: countOf(waiting),
    waitingFromBefore: countOf(waiting.filter(({ host }) => host !== connection.name)),
    needsCheck: !hasOtherCurrency && needsCheck(connection, link),
    vanished: readVanished(db, connection, id),
    invertAmounts: invertsAmounts(connection, id, connection.name) ?? null,
    importedOtherwise: readOtherwise(db, connection, id),
    undoneImports: readUndone(db, connection, link),
    ...readPosted(db, connection, id),
  };
}

function viewRun(run: typeof syncRuns.$inferSelect, connection: Connection): SyncRun {
  const { id, trigger, startedAt, finishedAt, requests } = run;
  const { code, message } = new ProviderError('interrupted');
  const [status, errors] = isCutShort(run)
    ? ['failed' as const, [{ code, message }]]
    : [run.status, run.errors as SyncProblem[]];
  const result = stateOf(connection).waiting.find(({ runId }) => runId === id);
  const count = result?.accounts.reduce((sum, { rows }) => sum + rows.length, 0) ?? 0;
  return {
    ...{ id, trigger, status, startedAt, finishedAt, requests },
    ...{ waiting: count, added: 0, matched: 0, removed: 0, ...stateOf(connection).imported[id] },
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
  let used: string | undefined;
  /** An answer to the old secret says nothing any more once the connection was linked again. */
  const isOutdated = (tx: Db) => used !== undefined && !isCurrentSecret(tx, connectionId, used);
  try {
    const { accounts: found, problems } = await guarded(() => {
      used = readSecret(db, connectionId);
      return provider.listAccounts(used, accessFor(db, connectionId, 'manual'));
    });
    inOneStep(db, (tx) => {
      findConnection(tx, connectionId);
      if (isOutdated(tx)) return;
      const known = new Map(linksOf(tx, connectionId).map((link) => [link.remoteId, link]));
      for (const { remoteId, name, institution, currency } of found) {
        const names = { remoteName: name, institution, currency };
        tx.insert(syncAccountLinks)
          .values({ connectionId, remoteId, ...names })
          .onConflictDoUpdate({
            target: [syncAccountLinks.connectionId, syncAccountLinks.remoteId],
            set: names,
          })
          .run();
        const old = known.get(remoteId);
        if (old && old.currency !== currency) dropCheck(tx, old);
      }
      const refused = problems.find(({ code }) => code === 'auth');
      tx.update(syncConnections)
        .set({
          lastError: problems.find(({ code }) => code !== 'notice')?.message ?? null,
          status: refused ? 'needs_relink' : 'active',
        })
        .where(eq(syncConnections.id, connectionId))
        .run();
    });
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    inOneStep(db, (tx) => {
      if (!isOutdated(tx)) noteFailure(tx, connectionId, error);
    });
  }
}

export function noteFailure(db: Db, connectionId: string, { code, message }: ProviderError) {
  db.update(syncConnections)
    .set({ lastError: message, ...(code === 'auth' && { status: 'needs_relink' as const }) })
    .where(eq(syncConnections.id, connectionId))
    .run();
}

export const findLink = (db: Db, id: string): Link =>
  db.select().from(syncAccountLinks).where(eq(syncAccountLinks.id, id)).get() ??
  fail(404, 'No such account at the bank');

/** Says where the rows of an account at the bank go. */
export function mapLink(db: Db, linkId: string, mapping: LinkMapping): SyncConnection {
  return inOneStep(db, (tx) => {
    const link = findLink(tx, linkId);
    const accountId = accountFor(tx, link, mapping);
    if (accountId !== link.accountId) {
      // The new account gets all that the bank still has, and not only what is new since then.
      tx.update(syncAccountLinks)
        .set({ accountId, lastSyncedAt: null, invertBalance: false })
        .where(eq(syncAccountLinks.id, linkId))
        .run();
      forgetRows(tx, link, accountId === null);
      dropCheck(tx, link);
      if (accountId) moveIds(tx, link, accountId);
    }
    changeState(tx, link.connectionId, ({ moved }) => ({
      moved: moved.filter((id) => id !== linkId),
    }));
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

/**
 * What went to the import must come again for another account. What waits goes to that one too, but
 * not what came while the bank gave another currency, and not what an earlier provider sent: that was
 * another account at the bank, whatever its id.
 */
const forgetRows = (db: Db, link: Link, isWaitingToo: boolean) => {
  const { name } = findConnection(db, link.connectionId);
  changeState(db, link.connectionId, ({ waiting, sentFrom, missing, posted, ...state }) => ({
    sentFrom: Object.fromEntries(Object.entries(sentFrom).filter(([id]) => id !== link.id)),
    invertAmounts: { ...state.invertAmounts, [link.id]: {} },
    // What was imported can still have the sign that the owner chose for the account before this one.
    importedOtherwise:
      Object.keys(state.invertAmounts[link.id] ?? {}).length > 0
        ? { ...state.importedOtherwise, [link.id]: [] }
        : state.importedOtherwise,
    importedBothWays: { ...state.importedBothWays, [link.id]: [] },
    replacedBy: { ...state.replacedBy, [link.id]: {} },
    handedOver: { ...state.handedOver, [link.id]: [] },
    missing: Object.fromEntries(
      Object.entries(missing).filter(([, { linkId }]) => linkId !== link.id),
    ),
    posted: Object.fromEntries(
      Object.entries(posted).filter(
        // The ids of this host go along, and so does a question about one of its rows.
        ([, { linkId, row, before }]) =>
          linkId !== link.id || (before && hostOf(row.externalId) === name),
      ),
    ),
    waiting: waiting.map(({ runId, accounts }) => ({
      runId,
      accounts: accounts.filter(
        ({ linkId, currency, host }) =>
          linkId !== link.id || (!isWaitingToo && currency === link.currency && host === name),
      ),
    })),
  }));
};

/**
 * The provider's id of a row is unique within one account at the bank only. The account here can get
 * the rows of several, one after the other.
 */
export const fullId = (host: string, remoteId: string, id: string) =>
  `${host}/${encodeURIComponent(remoteId)}/${id}`;
/**
 * Whose ids they are, as in `transaction_external_ids`. Each host is a source of its own, so the import
 * knows a purchase that another host sent before by its day and amount, although both have an id.
 */
export const idSourceOf = ({ provider }: Pick<Connection, 'provider'>, host: string) =>
  `${provider}:${host}`;
export const hostOf = (externalId: string) => externalId.slice(0, externalId.indexOf('/'));

/**
 * The bank's ids of transactions go along to the account that will report them from now on: those of
 * this account at the bank, and not what an earlier provider or another one sent. So what was imported
 * stays where it is and does not come again, also when the account was left out in between.
 */
function moveIds(db: Db, link: Link, accountId: string) {
  const connection = findConnection(db, link.connectionId);
  const source = idSourceOf(connection, connection.name);
  const ids = transactionExternalIds;
  const prefix = fullId(connection.name, link.remoteId, '');
  const isOld = and(
    ...[ne(ids.accountId, accountId), eq(ids.source, source)],
    sql`substr(${ids.externalId}, 1, length(${prefix})) = ${prefix}`,
  );
  const old = db.select().from(ids).where(isOld).all();
  db.delete(ids).where(isOld).run();
  for (const row of old) {
    db.insert(ids)
      .values({ ...row, accountId })
      .onConflictDoNothing()
      .run();
  }
}

const refuseChanged = (): never =>
  fail(409, 'This account has changed since. Look at it again.', { code: 'link_changed' });

export function updateLink(
  db: Db,
  linkId: string,
  { invertBalance, amounts, checkedFor }: LinkUpdate,
): SyncConnection {
  return inOneStep(db, (tx) => {
    const link = findLink(tx, linkId);
    if (invertBalance !== undefined && invertBalance !== link.invertBalance) {
      tx.update(syncAccountLinks)
        .set({ invertBalance })
        .where(eq(syncAccountLinks.id, linkId))
        .run();
      dropCheck(tx, link);
    }
    if (amounts) {
      const connection = findConnection(tx, link.connectionId);
      const sentBy = waitingFor(connection, link).map(({ host }) => host);
      // The page can be from before the connection was linked again.
      if (![connection.name, ...sentBy].includes(amounts.host)) refuseChanged();
      answerSign(tx, link, amounts);
    }
    if (checkedFor) {
      const connection = findConnection(tx, link.connectionId);
      const current = findLink(tx, linkId);
      const { problem } = viewLink(tx, current, connection);
      const isSame = checkedFor === readingOf(connection, current) && canCheck(connection, current);
      if (!isSame || problem === 'currency') refuseChanged();
      if (!hasSigns(connection, current)) {
        const message = 'Say first how your bank writes money out.';
        fail(422, message, { code: 'sign_unknown' });
      }
      changeState(tx, link.connectionId, ({ checked, moved }) => ({
        checked: { ...checked, [linkId]: checkedFor },
        moved: moved.filter((id) => id !== linkId),
      }));
      dropReplaced(tx, linkId);
    }
    return readConnection(tx, link.connectionId);
  });
}

/** The first day that the present provider has sent all of. Null before a complete answer with rows. */
const replacesFrom = (connection: Connection, { id, lastSyncedAt }: Link): string | null =>
  lastSyncedAt === null ? null : (stateOf(connection).sentFrom[id] ?? null);

/**
 * What waits without the rows of an earlier provider that the present one has sent too: those of the
 * days that its complete answers cover, and before them those with the same day and amount as a row
 * of its own. A pending one of the last weeks goes too: it posted since, on a day that was sent, or is
 * gone. All else stays, because a provider can go back a month only. Nothing goes before the first
 * complete answer.
 */
function withoutReplaced(
  connection: Connection,
  link: Link,
): { waiting: WaitingResult[]; replacedBy: Record<string, string> } {
  const { waiting, handedOver, replacedBy: before } = stateOf(connection);
  const replacedBy = { ...before[link.id] };
  if (link.lastSyncedAt === null) return { waiting, replacedBy };
  const recently = addDays(toIsoDate(new Date(link.lastSyncedAt)), -KEPT_DAYS);
  const from = replacesFrom(connection, link);
  const isOld = ({ linkId, host }: WaitingAccount) =>
    linkId === link.id && host !== connection.name;
  const formOf = (row: SyncRow) => `${row.date} ${asHere(connection, link.id, row).amount}`;
  const own = [
    ...waitingFor(connection, link).flatMap((account) => (isOld(account) ? [] : account.rows)),
    ...(handedOver[link.id] ?? []),
  ].filter(({ externalId }) => externalId.startsWith(fullId(connection.name, link.remoteId, '')));
  const ownForms = new Map(own.map((row) => [row.externalId, formOf(row)]));
  // Each takes the place of one row of a provider: two that look the same can both be real.
  const used = new Set(Object.entries(replacedBy).map(([old, id]) => `${hostOf(old)} ${id}`));
  const isReplaced = (row: SyncRow, host: string) => {
    if (from !== null && (row.date >= from || (row.pending && row.date >= recently))) return true;
    const form = formOf(row);
    const known = replacedBy[row.externalId];
    if (known !== undefined && ownForms.get(known) === form) return true;
    const [id] =
      [...ownForms].find(([id, one]) => one === form && !used.has(`${host} ${id}`)) ?? [];
    if (id === undefined) return false;
    used.add(`${host} ${id}`);
    replacedBy[row.externalId] = id;
    return true;
  };
  const left = waiting.map(({ runId, accounts }) => ({
    runId,
    accounts: accounts.flatMap((account) => {
      if (!isOld(account)) return [account];
      const rows = account.rows.filter((row) => !isReplaced(row, account.host));
      if (rows.length === account.rows.length) return [account];
      const until = from === null || account.until < from ? account.until : addDays(from, -1);
      return rows.length > 0 ? [{ ...account, until, balance: null, rows }] : [];
    }),
  }));
  return { waiting: left, replacedBy };
}

/**
 * Drops what an earlier provider sent and the present one has too. Only once the owner has agreed with
 * what that one sends, because until then it can be the account of someone else.
 */
export function dropReplaced(db: Db, linkId: string) {
  const link = findLink(db, linkId);
  const connection = findConnection(db, link.connectionId);
  if (!isChecked(connection, link)) return;
  const { waiting, replacedBy } = withoutReplaced(connection, link);
  changeState(db, connection.id, (state) => ({
    waiting,
    replacedBy: { ...state.replacedBy, [linkId]: replacedBy },
  }));
}

/** What waits for one account, with the balance of the bank beside the one here. */
export function readWaiting(db: Db, linkId: string): WaitingRows {
  const link = findLink(db, linkId);
  const connection = findConnection(db, link.connectionId);
  const account =
    link.accountId === null
      ? undefined
      : db.select().from(accounts).where(eq(accounts.id, link.accountId)).get();
  if (!account) fail(422, 'Choose an account for these rows first');
  const waiting = waitingFor(connection, link);
  const own = waiting.filter(({ host }) => host === connection.name);
  const balance = (own.length > 0 ? own : waiting).findLast((result) => result.balance)?.balance;
  const left = resultsOf(withoutReplaced(connection, link).waiting, link);
  return {
    // What waits was in this currency when it came, whatever the bank says now.
    currency: account.currency,
    rows: waiting
      .flatMap(({ rows, host }) =>
        rows.map((row) => ({
          ...asHere(connection, linkId, row),
          from: host === connection.name ? null : host,
        })),
      )
      .reverse()
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)),
    balance: balance
      ? {
          date: balance.date,
          bank: signed(balance.amount, link.invertBalance),
          local: accountBalance(db, account.id, balance.date),
        }
      : null,
    invertBalance: link.invertBalance,
    signs: [...new Set([...own, ...waiting].filter(showsSign).map(({ host }) => host))].map(
      (host) => ({ host, isInverted: invertsAmounts(connection, linkId, host) ?? null }),
    ),
    needsCheck: viewLink(db, link, connection).needsCheck,
    replacesFrom: waiting.length > own.length ? replacesFrom(connection, link) : null,
    replaced: countOf(waiting) - countOf(left),
    reading: readingOf(connection, link),
  };
}

export type MappedLink = Link & {
  accountId: string;
  account: { name: string; currency: string };
};

export const mappedLinks = (db: Db, connectionId: string): MappedLink[] =>
  db
    .select({ link: syncAccountLinks, name: accounts.name, currency: accounts.currency })
    .from(syncAccountLinks)
    .innerJoin(accounts, eq(accounts.id, syncAccountLinks.accountId))
    .where(eq(syncAccountLinks.connectionId, connectionId))
    .all()
    .map(({ link, name, currency }) => ({
      ...link,
      accountId: link.accountId as string,
      account: { name, currency },
    }));
