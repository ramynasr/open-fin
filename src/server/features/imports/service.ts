import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  and,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  lt,
  type SQL,
  sql,
} from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  categories,
  importBatches,
  importProfiles,
  tags,
  transactions,
} from '../../../db/schema/index.ts';
import { type AccountKind, type AccountType, kindOf } from '../../../shared/accounts.ts';
import { today } from '../../../shared/dates.ts';
import {
  type BalanceLeftOut,
  type FileAccount,
  type ImportBatch,
  type ImportBlocker,
  type ImportDecision,
  type ImportMapping,
  type ImportPreview,
  type ImportProfile,
  type ImportQuestion,
  type ImportRoute,
  type ImportSetup,
  type ImportStatus,
  importMapping,
  maxFileBytes,
  maxOwnFileBytes,
  type Proposal,
  type SavedImport,
  type UndoPlan,
} from '../../../shared/imports.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import {
  type AccountKinds,
  type Answer,
  addAnswers,
  answersToKeep,
  isPerAccount,
  joinAnswers,
  openQuestions,
  type Reading,
  settledBy,
  waitsFor,
} from './answers.ts';
import { askAboutBank, isReadAs, readOfxAsBank } from './banks.ts';
import { accountNames, clean, columnsOf } from './columns.ts';
import type { BatchChanges } from './commit.ts';
import { type FindRoutes, isBlank, readCsv, readTable } from './csv.ts';
import { decode } from './decode.ts';
import { detectCsv } from './detect.ts';
import { type Examined, examine, isAboutLeftOut, type Kinds } from './examine.ts';
import { hideNumbers, routeKey } from './keys.ts';
import { withLedger } from './movements.ts';
import { parseOfx } from './ofx.ts';
import { isOwnExport, ownSource, parseOwn, refuseChangedExport } from './own.ts';
import type { ParsedSource } from './parsed.ts';
import {
  categorised,
  type PreviewState,
  planOf,
  prepare,
  type ReviewedRow,
  review,
  routeOf,
  sortRows,
  summarise,
  viewRow,
} from './pipeline.ts';

type Batch = typeof importBatches.$inferSelect;
type Source = Batch['source'];

function findAccount(db: Db, id: string) {
  const account = db.select().from(accounts).where(eq(accounts.id, id)).get();
  if (!account) fail(404, 'No such account');
  return { ...account, kind: kindOf(account.type) };
}

/** Names of files come from elsewhere, so only a plain last part is kept, for showing. */
const plainName = (name: string) =>
  [...(name.split(/[/\\]/).at(-1) ?? '')]
    .filter((char) => char >= ' ' && char !== '\u007f')
    .join('')
    .slice(0, 200)
    .toWellFormed();

export const tooLargeText =
  'This file is too large. Files can have 10 MB, and an export of Open Fin 25 MB.';
export const tooLarge = () => fail(413, tooLargeText, { code: 'file_too_large' });

/** Reads a file and keeps it as a preview. Nothing else is changed. */
export async function createFromFile(
  db: Db,
  { bytes, name, accountId }: { bytes: Uint8Array; name: string; accountId: string | null },
  source: Extract<Source, 'file' | 'folder'> = 'file',
): Promise<string> {
  const kind = accountId ? findAccount(db, accountId).kind : undefined;
  const isOwn = isOwnExport(new TextDecoder().decode(bytes.subarray(0, 1000)));
  if (bytes.length > (isOwn ? maxOwnFileBytes : maxFileBytes)) tooLarge();
  const { text, format: found } = decode(bytes);
  if (!isOwn) refuseChangedExport(text);
  const format = isOwn ? 'open-fin' : found;
  const detected = detectMapping(db, text, format, accountId ? [accountId] : [], kind);
  const state = {
    ...emptyState(isOwn ? ownSource : 'file'),
    content: text,
    startAccountId: accountId,
    suggestedAccountId: detected.profileAccountId,
    ...detected,
  };
  let filled = await fill(db, state);
  const isAsRead =
    accountId !== null && (onlyAccount(filled) ?? markedAccount(filled)) === accountId;
  if (!isAsRead) filled = await followAccounts(db, filled);
  const fileHash = createHash('sha256').update(bytes).digest('hex');
  const keys = filled.routes.map(({ key }) => key);
  // The import that a restore could not bring back, for want of this file.
  const isLost = and(eq(importBatches.fileHash, fileHash), eq(importBatches.status, 'failed'));
  db.delete(importBatches).where(isLost).run();
  return saveNew(db, source, filled, { fileName: hideNumbers(plainName(name), keys), fileHash });
}

/**
 * Keeps rows that came some other way, such as from a sync, as a preview. `idSource` says whose ids
 * they have, and `routes` which account each key belongs to. `commitBatch` then saves it.
 */
export async function createFromSource(
  db: Db,
  parsed: ParsedSource,
  {
    source,
    idSource,
    routes,
    eitherSign = [],
    asAnother = [],
    asked = [],
  }: { source: Source } & Pick<
    PreviewState,
    'idSource' | 'routes' | 'eitherSign' | 'asAnother' | 'asked'
  >,
): Promise<string> {
  const state = { ...emptyState(idSource), routes, eitherSign, asAnother, asked };
  Object.assign(state, facts(parsed), await prepare(db, parsed, state));
  return saveNew(db, source, state, {});
}

const emptyState = (idSource: string): PreviewState => ({
  ...{ content: null, idSource, mapping: null, mappingFrom: 'detected', profileName: null },
  ...{ profileAccountId: null, signature: null, questions: [], answers: [], known: [] },
  ...{ bank: null, proven: [], signs: [] },
  ...{ columns: [], accounts: {}, startAccountId: null, routes: [] },
  ...{ choices: [], decisions: [], rows: [], categories: [], balances: [], periods: [] },
  ...{ linesLeftOut: 0, hasInvestments: false, balanceDisagrees: false, slowRuleIds: [] },
});

const facts = ({ linesLeftOut, hasInvestments, balanceDisagrees }: ParsedSource) => ({
  ...{ linesLeftOut, hasInvestments, balanceDisagrees },
});

type Detected = Pick<
  PreviewState,
  'mapping' | 'mappingFrom' | 'profileName' | 'profileAccountId' | 'signature' | 'bank' | 'known'
>;

/**
 * The mapping saved for files like this one, or else the one of the bank it looks like, or else what
 * the columns look like. What the owner said of an account in any file like this one comes along.
 */
function detectMapping(
  db: Db,
  text: string,
  format: ImportMapping['format'],
  accountIds: ImportRoute['accountId'][],
  kinds: Kinds,
): Detected {
  if (format === 'open-fin') {
    const none = { profileName: null, profileAccountId: null, signature: null, bank: null };
    return { mapping: { format }, mappingFrom: 'detected', ...none, known: [] };
  }
  const institutions = accountIds.flatMap((id) => (id ? findAccount(db, id).institution : []));
  const {
    mapping,
    signature,
    bank,
  }: Pick<Detected, 'bank'> & {
    mapping: ImportMapping;
    signature: string;
  } =
    format === 'csv'
      ? detectCsv(text, today(), kinds, {
          institutions: institutions.flatMap((name) => name ?? []),
        })
      : detectOfx(text, institutions);
  // Rows without names that many banks write say neither whose file it is nor which way its signs
  // go. So before the account is known, they find nothing that was saved for one of those banks. Nor
  // for an account at any other bank, unless the number of the account is there to go by.
  const isNameless = mapping.format === 'csv' && !mapping.hasHeader && !bank;
  const isAnyones = isNameless && !accountIds.some(Boolean);
  const profiles = readProfiles(db, eq(importProfiles.headerHash, signature)).filter(
    ({ mapping }) => !isAnyones || (mapping.format === 'csv' && mapping.accountKey.length > 0),
  );
  const profile = pickProfile(profiles, only(accountIds));
  const settled = profiles.flatMap(({ answers }) => answers.filter(isPerAccount));
  if (!profile || profile.mapping.format !== format || !hasColumns(text, profile.mapping)) {
    const none = { profileName: null, profileAccountId: null, known: settled };
    return { mapping, signature, bank, mappingFrom: 'detected', ...none };
  }
  return {
    ...{ mapping: profile.mapping, signature, bank, mappingFrom: 'profile' },
    profileName: profile.name,
    profileAccountId: isAnyones ? null : profile.accountId,
    known: joinAnswers(settled, profile.answers),
  };
}

/** Files of one account share their quirks, and those of a bank that Open Fin knows all do. */
function detectOfx(text: string, institutions: (string | null)[]) {
  const read = (tag: string) =>
    new RegExp(`<${tag}>([^<\\r\\n]{0,80})`, 'i').exec(text)?.[1]?.trim() ?? '';
  const bank = readOfxAsBank([read('ORG'), only(institutions)]);
  const parts = bank ? [bank.id] : [read('BANKID'), routeKey(read('ACCTID')), read('FID')];
  const signature = createHash('sha256')
    .update(JSON.stringify(['ofx', ...parts]))
    .digest('hex');
  const plain = { format: 'ofx', negate: false, idsUnstable: false, memoAsPayee: false } as const;
  return { mapping: bank?.mapping ?? plain, signature, bank };
}

/** Whether the file has all the columns that the mapping names. */
function hasColumns(text: string, mapping: ImportMapping) {
  if (mapping.format !== 'csv') return true;
  const lines = readTable(text, mapping.delimiter).slice(mapping.skipRows);
  const width = lines.reduce((most, { length }) => Math.max(most, length), 0);
  return columnsOf(mapping).every((column) => column < width);
}

/**
 * The rows of a file, and what they leave open once the kinds of the accounts are known and what the
 * owner has settled about the dates.
 */
function readFile(
  content: string,
  mapping: ImportMapping,
  bank: PreviewState['bank'],
  findRoutes: FindRoutes,
): {
  source: ParsedSource;
  /** Of a CSV file. */
  fileLines: number | null;
  look: (kinds: Kinds, isSettled: Parameters<typeof examine>[5]) => Examined;
} {
  if (mapping.format === 'open-fin') {
    // The app wrote all of it, the signs too.
    const nothing = { questions: [], columns: [], proven: [], signs: [], askedLeftOut: 0 };
    return { source: parseOwn(content), fileLines: null, look: () => nothing };
  }
  if (mapping.format === 'ofx') {
    const { questions, ...source } = parseOfx(content, mapping);
    // There is no balance after each row, so nothing in the file proves a sign or goes against it.
    const signs = questions.flatMap(({ account }) =>
      account ? [{ account, isProven: false, isOpposed: false, hasPendingIn: false }] : [],
    );
    const found = { questions, columns: [], proven: [], signs, askedLeftOut: 0 };
    return { source, fileLines: null, look: () => found };
  }
  const table = readTable(content, mapping.delimiter);
  const names = mapping.hasHeader ? (table[mapping.skipRows] ?? []) : [];
  const accountColumns = [
    ...names.flatMap((name, index) => (accountNames.test(clean(name)) ? index : [])),
    ...(bank?.mapping.format === 'csv' ? bank.mapping.accountKey : []),
  ];
  const reading = readCsv(table, mapping, accountColumns, findRoutes);
  return {
    source: reading.source,
    fileLines: countLines(table),
    look: (kinds, isSettled) => examine(table, mapping, today(), kinds, reading, isSettled),
  };
}

/** Without the empty ones at the end. */
const countLines = (table: string[][]) => table.findLastIndex((cells) => !isBlank(cells)) + 1;

/** Reads the file with the mapping, and fills in all that follows from it. */
async function fill(
  db: Db,
  state: PreviewState,
  answered: ImportSetup['answers'] = [],
): Promise<PreviewState> {
  const { content, mapping } = state;
  if (content === null || !mapping) return state;
  const findRoutes: FindRoutes = (rows) => sortRows(db, { rows, balances: [] }, state).routeOf;
  const { source, fileLines, look } = readFile(content, mapping, state.bank, findRoutes);
  const next = { ...state, ...facts(source), ...(await prepare(db, source, state)) };
  const accounts = readAccounts(db, next);
  const isWanted = ({ account }: ImportQuestion) =>
    !account || routeOf(next.routes, account)?.accountId !== null;
  const before = [...state.known, ...state.answers];
  // What is known about the dates does not depend on the columns or the signs.
  const dates = { ...readingOf({ ...next, mapping, accounts }), columns: [], signs: [] };
  const kinds = kindsOf(next.routes, accounts);
  const seen = look(kinds, settledBy(before, answered, dates));
  const { questions, columns, proven, signs, askedLeftOut } = seen;
  const asked = askAboutBank(questions, state.bank, mapping, source.rows, kinds).filter(isWanted);
  const reading = readingOf({ ...next, mapping, accounts, columns, signs });
  const { known } = state;
  const answers = addAnswers(state.answers, answered, { asked, known, reading });
  const open = openQuestions(asked, [...known, ...answers], reading);
  // One statement for each line: while a question asks about it, nothing else says it is left out.
  const linesLeftOut = source.linesLeftOut - (open.some(isAboutLeftOut) ? askedLeftOut : 0);
  const reasonAgainst = ({
    accountId,
    balance,
    isAvailable,
  }: (typeof next.balances)[number]): BalanceLeftOut['reason'] | null => {
    if (isAvailable) return 'available';
    if (mapping.format !== 'csv') return null;
    // A card says what is left to spend in the same column where others say what is owed.
    return accounts[accountId] === 'cash' || balance <= 0 ? null : 'left';
  };
  const balances = next.balances.filter((balance) => !reasonAgainst(balance));
  const balancesLeftOut = next.balances.flatMap((balance) => {
    const reason = reasonAgainst(balance);
    return reason ? [{ accountId: balance.accountId, reason }] : [];
  });
  return {
    ...next,
    ...{ linesLeftOut, fileLines },
    balances,
    balancesLeftOut,
    columns,
    proven,
    signs,
    accounts,
    answers,
    questions: open,
  };
}

/** How the file is read, as answers go by it. */
function readingOf({
  mapping,
  columns,
  signs,
  routes,
  accounts,
}: Pick<PreviewState, 'columns' | 'signs' | 'routes' | 'accounts'> & {
  mapping: ImportMapping;
}): Reading {
  return {
    ...{ mapping, columns, signs },
    accounts: routes.map(({ key, currency }) => ({ accountKey: key, currency })),
    routed: (account) => {
      const route = routeOf(routes, account);
      const [id, kind] = [route?.accountId, accounts[route?.accountId ?? '']];
      if (!route || !id || !kind) return null;
      return { key: routeKey(route.key), currency: route.currency, id, kind };
    },
  };
}

function readAccounts(db: Db, { routes }: Pick<PreviewState, 'routes'>): AccountKinds {
  const ids = new Set(routes.flatMap(({ accountId }) => accountId ?? []));
  return Object.fromEntries([...ids].map((id) => [id, findAccount(db, id).kind]));
}

/** The kind of each account in the file, as far as the owner has said where its rows go. */
const kindsOf =
  (routes: PreviewState['routes'], accounts: AccountKinds) =>
  (account: FileAccount): AccountKind | undefined =>
    accounts[routeOf(routes, account)?.accountId ?? ''];

/**
 * How a file is read depends on its accounts: on their kinds, and on what the owner said about their
 * files before. So when the rows turn out to belong to others than was thought, the file is read
 * again for those, unless the owner has changed the mapping of this very file.
 */
async function followAccounts(db: Db, state: PreviewState): Promise<PreviewState> {
  const { content, mapping, mappingFrom, routes, accounts } = state;
  if (content === null || !mapping || mappingFrom === 'owner') return state;
  if (mapping.format === 'open-fin') return state;
  if (routes.every(({ accountId }) => !accountId)) return state;
  const accountIds = routes.map(({ accountId }) => accountId);
  const main = markedAccount(state);
  const detected = main
    ? detectMapping(db, content, mapping.format, [main], accounts[main])
    : detectMapping(db, content, mapping.format, accountIds, kindsOf(routes, accounts));
  return fill(db, { ...state, ...detected });
}

/**
 * The account that a file was started from, when only marks at its amounts give it several routes. The
 * file is still one of that account, whose kind says how to read its signs.
 */
function markedAccount({ mapping, routes, startAccountId }: PreviewState): string | null {
  if (mapping?.format !== 'csv' || mapping.currency !== null) return null;
  if (mapping.amount?.kind === 'perCurrency' || routes.length < 2) return null;
  const isOne = new Set(routes.map(({ key }) => key)).size === 1;
  return isOne && routes.some(({ accountId }) => accountId === startAccountId)
    ? startAccountId
    : null;
}

const onlyAccount = ({ routes }: Pick<PreviewState, 'routes'>) =>
  only(routes.map(({ accountId }) => accountId));

const only = <T>(values: T[]): NonNullable<T> | null =>
  new Set(values).size === 1 ? (values[0] ?? null) : null;

/** Columns of the batch that follow from its rows. */
function describe({ rows, routes }: PreviewState) {
  const days = rows.flatMap(({ date }) => date ?? []).sort();
  const accountIds = [...new Set(routes.flatMap(({ accountId }) => accountId ?? []))];
  return {
    ...{ accountId: only(accountIds), accountIds },
    firstDate: days[0] ?? null,
    lastDate: days.at(-1) ?? null,
  };
}

function saveNew(
  db: Db,
  source: Source,
  state: PreviewState,
  { fileName, fileHash }: { fileName?: string; fileHash?: string },
): string {
  return db
    .insert(importBatches)
    .values({
      source,
      status: 'preview',
      fileName: fileName || null,
      fileHash,
      ...describe(state),
      preview: state,
    })
    .returning({ id: importBatches.id })
    .get().id;
}

/** Unless the import was saved, thrown away or changed since `batch` was read. */
function savePreview(db: Db, batch: Batch, state: PreviewState) {
  const isUnchanged = and(
    eq(importBatches.id, batch.id),
    eq(importBatches.status, 'preview'),
    eq(importBatches.updatedAt, batch.updatedAt),
  );
  const values = { ...describe(state), preview: state };
  if (db.update(importBatches).set(values).where(isUnchanged).run().changes > 0) return;
  const { batch: now } = findPreview(db, batch.id);
  fail(409, 'This import has changed in the meantime. Look at it again.', {
    ...{ code: 'preview_changed', details: viewPreview(db, now) },
  });
}

export function findBatch(db: Db, id: string): Batch {
  const batch = db.select().from(importBatches).where(eq(importBatches.id, id)).get();
  return batch && batch.status !== 'discarded' ? batch : fail(404, 'No such import');
}

export function findPreview(db: Db, id: string): { batch: Batch; state: PreviewState } {
  const batch = findBatch(db, id);
  if (batch.status !== 'preview') {
    fail(422, 'This import is no longer waiting', { code: 'not_waiting' });
  }
  return { batch, state: readState(db, batch) };
}

/**
 * What waits, as the accounts and categories are now. The rows of an account that was deleted, or has
 * another currency by now, need another one. When the kind of one has changed, the owner has to look
 * at its signs again.
 */
function readState(db: Db, batch: Batch): PreviewState {
  const state = withoutCategories(db, batch.preview as PreviewState);
  const known = new Map(
    db
      .select()
      .from(accounts)
      .all()
      .map((account) => [account.id, account]),
  );
  const isFit = ({ accountId, currency }: ImportRoute) => {
    const account = known.get(accountId ?? '');
    return !accountId || (account && (!currency || account.currency === currency));
  };
  const unfit = new Set(state.routes.flatMap((route) => (isFit(route) ? [] : route.accountId)));
  const isHere = ({ accountId }: { accountId: string }) => !unfit.has(accountId);
  const routes = state.routes.map((route): ImportRoute => {
    const { accountId: _, suggestedId, ...open } = route;
    if (!isFit({ ...route, accountId: suggestedId })) return open;
    return isFit(route) ? route : open;
  });
  const rows = unfit.size > 0 ? state.rows.filter(isHere) : state.rows;

  // Only the signs in the file of a bank depend on the kind. A sync and the app give them as they are.
  const isOfBank = state.content !== null && state.mapping?.format !== 'open-fin';
  const changed = routes.filter(({ accountId }) => {
    const account = known.get(accountId ?? '');
    return isOfBank && account && kindOf(account.type) !== state.accounts[account.id];
  });
  const again = changed.flatMap((route): ImportQuestion[] => {
    const isIt = ({ account }: ImportQuestion) => account && routeOf(routes, account) === route;
    const own = rows.filter((row) => row.accountId === route.accountId && row.amount);
    if (own.length === 0 || state.questions.some(isIt)) return [];
    const account = { accountKey: route.key, currency: route.currency };
    const lines = own.slice(0, 2).map(({ line }) => line);
    return [{ about: 'sign', reason: 'unproven', account, lines, rows: own.length }];
  });
  return {
    ...{ ...state, routes, rows, questions: [...state.questions, ...again] },
    balances: state.balances.filter(isHere),
    balancesLeftOut: state.balancesLeftOut?.filter(isHere),
    periods: state.periods.filter(isHere),
  };
}

/** Without the categories that were deleted since. */
function withoutCategories(db: Db, state: PreviewState): PreviewState {
  const known = new Set(
    db
      .select({ id: categories.id })
      .from(categories)
      .all()
      .map(({ id }) => id),
  );
  // Whoever deletes a category drops its id from here too, and then the key is gone altogether.
  const isGone = (id: string | null | undefined) => id === undefined || (!!id && !known.has(id));
  if (
    !state.categories.some(({ categoryId }) => isGone(categoryId)) &&
    !state.rows.some(
      ({ draft, parts }) =>
        (draft && isGone(draft.categoryId)) || parts?.some((part) => isGone(part.categoryId)),
    )
  ) {
    return state;
  }
  return {
    ...state,
    categories: state.categories.map((category) =>
      isGone(category.categoryId) ? { ...category, categoryId: null } : category,
    ),
    rows: state.rows.map((row) => ({
      ...row,
      ...(row.draft &&
        isGone(row.draft.categoryId) && {
          draft: { ...row.draft, categoryId: null, categorySource: null },
        }),
      ...(row.parts && {
        parts: row.parts.map((part) =>
          isGone(part.categoryId) ? { ...part, categoryId: null } : part,
        ),
      }),
    })),
  };
}

/** Refuses a change by someone who saw something else than what would be done now. */
export function checkSeen(db: Db, id: string, plan: string, expected: string) {
  if (plan === expected) return;
  fail(409, 'This import has changed since. Look at it again.', {
    ...{ code: 'preview_changed', details: viewPreview(db, findBatch(db, id)) },
  });
}

export async function setUp(
  db: Db,
  id: string,
  { expect, mapping, answers, routes, categories }: ImportSetup,
) {
  const { batch, state } = findPreview(db, id);
  checkSeen(db, id, planOf(db, state, review(db, state)), expect);
  if (state.content === null) {
    fail(422, 'These rows did not come from a file, so there is no other way to read them', {
      code: 'no_file',
    });
  }
  const kinds = readAccounts(db, state);
  let next: PreviewState = { ...state };
  if (mapping) {
    if (mapping.format !== state.mapping?.format) {
      fail(422, 'This mapping is for another kind of file', { code: 'other_format' });
    }
    const lines =
      mapping.format === 'csv' ? countLines(readTable(state.content, mapping.delimiter)) : null;
    if (mapping.format === 'csv' && lines !== null && mapping.skipRows >= lines) {
      const count = lines === 1 ? 'only 1 line' : `only ${lines} lines`;
      fail(422, `The file has ${count}, so not all of these can be skipped`, {
        code: 'too_many_skipped',
      });
    }
    if (!hasColumns(state.content, mapping)) {
      fail(422, 'The file has no such column', { code: 'no_such_column' });
    }
    const now = importMapping.safeParse(state.mapping);
    if (JSON.stringify(mapping) !== JSON.stringify(now.data)) {
      next = { ...next, mapping, mappingFrom: 'owner', profileName: null, profileAccountId: null };
    }
  }
  if (routes) {
    for (const { currency, accountId } of routes) {
      if (!accountId) continue;
      const account = findAccount(db, accountId);
      if (!currency || account.currency === currency) continue;
      fail(422, `These rows are in ${currency}, and the account is not`, {
        code: 'other_currency',
      });
    }
    next.routes = routes.map((route) => ({ ...route, name: null, rows: 0 }));
    // Read again for that account, the file may name it in another way, or not at all.
    const chosen = state.routes.length === 1 ? onlyAccount({ routes: next.routes }) : null;
    if (chosen) next.startAccountId = chosen;
  }
  if (categories) next.choices = categories;
  next = await fill(db, next, answers);
  if (routes) next = await followAccounts(db, next);
  // An answer about the signs is for an account of the kind that the owner saw.
  const isOther = ({ id, type }: { id: string; type: AccountType }) =>
    id in kinds && kindOf(type) !== kinds[id];
  if (db.select().from(accounts).all().some(isOther)) {
    checkSeen(db, id, planOf(db, state, review(db, state)), expect);
  }
  savePreview(db, batch, next);
}

export function decide(db: Db, id: string, { expect, action, rows: wanted }: ImportDecision) {
  const { batch, state } = findPreview(db, id);
  const lines = new Set('lines' in wanted ? wanted.lines : wanted.except);
  const rows = review(db, state);
  checkSeen(db, id, planOf(db, state, rows), expect);
  const chosen = rows.filter(({ row, proposal }) =>
    'lines' in wanted
      ? lines.has(row.line)
      : !lines.has(row.line) && (!wanted.proposal || wanted.proposal === proposal),
  );
  // Of everything at once, only those are changed that can be.
  const possible = chosen.filter(({ actions }) => actions.includes(action));
  if (possible.length === 0 || ('lines' in wanted && possible.length < lines.size)) {
    fail(422, 'That cannot be done with these rows', { code: 'not_possible' });
  }
  const decisions = new Map(state.decisions.map((decision) => [decision.line, decision]));
  for (const { row, proposal, verdict } of possible) {
    const existingId = verdict?.existing?.id ?? null;
    decisions.set(row.line, { line: row.line, key: row.key, action, proposal, existingId });
  }
  savePreview(db, batch, { ...state, decisions: [...decisions.values()] });
}

export function discard(db: Db, id: string) {
  findPreview(db, id);
  db.update(importBatches)
    .set({ status: 'discarded', preview: null })
    .where(eq(importBatches.id, id))
    .run();
}

/** All that keeps a preview from being saved. The web app goes by this list and by nothing else. */
function blockersOf(state: PreviewState): ImportBlocker[] {
  const { content, questions: asked, routes, rows, balances } = state;
  const questions = asked.map((question): ImportBlocker => {
    const isChosen = !question.account || routeOf(routes, question.account)?.accountId;
    return {
      ...question,
      waitsFor: [...(isChosen ? [] : ['account' as const]), ...waitsFor(question, asked)],
    };
  });
  const open = routes.filter(({ accountId }) => accountId === undefined);
  const isEmpty = rows.every(({ key }) => key === null) && balances.length === 0;
  const missing = (about: ImportBlocker['about'], waiting: number): ImportBlocker => ({
    ...{ about, reason: 'missing', lines: [], rows: waiting, waitsFor: [] },
  });
  if (open.length > 0) {
    return [
      missing(
        'account',
        open.reduce((sum, route) => sum + route.rows, 0),
      ),
      ...questions,
    ];
  }
  // Without a date or an amount there are no rows either, which goes without saying.
  const isChosen = questions.every(({ reason }) => reason !== 'missing');
  return content !== null && isEmpty && isChosen ? [...questions, missing('rows', 0)] : questions;
}

const refusals = {
  account: ['no_account', 'Choose an account first'],
  rows: ['no_rows', 'Nothing in this file can be imported the way it is read now'],
  question: ['open_questions', 'Check how the file is read first'],
} as const;

/** Refuses a preview that still needs the owner. */
export function checkReady(state: PreviewState) {
  const details = blockersOf(state);
  const [first] = details;
  if (!first) return;
  const isRows = first.about === 'rows' && first.reason === 'missing';
  const [code, message] =
    refusals[isRows ? 'rows' : first.about === 'account' ? 'account' : 'question'];
  fail(422, message, { code, details });
}

const { preview: _, changes: __, ...listed } = getTableColumns(importBatches);
/** What the list shows of an import. The rest can be as large as the file. */
type Listed = Omit<Batch, 'preview' | 'changes'>;

export function viewBatch(db: Db, batch: Listed): ImportBatch {
  const { id, status, source, fileName, accountId, firstDate, lastDate, counts } = batch;
  const { createdAt, committedAt, undoneAt } = batch;
  const isWaiting = status === 'preview';
  const waiting = () => {
    const isIt = inIds(accounts.id, batch.accountIds ?? []);
    const found = db.select({ id: accounts.id }).from(accounts).where(isIt).all();
    return found.map((account) => account.id);
  };
  const imported = () =>
    db
      .selectDistinct({ id: transactions.accountId })
      .from(transactions)
      .where(eq(transactions.importBatchId, id))
      .all()
      .map((row) => row.id);
  return {
    ...{ id, status: status as ImportStatus, source, fileName, firstDate, lastDate, counts },
    accountIds: accountId ? [accountId] : isWaiting ? waiting() : imported(),
    ...{ createdAt, committedAt, undoneAt },
  };
}

/** An import that is saved, with what is only of interest when looking at that one. */
export function viewSaved(db: Db, batch: Batch): SavedImport {
  const {
    slowRuleIds = [],
    kept = 0,
    balances = [],
  } = (batch.changes ?? {}) as Partial<BatchChanges>;
  // A sync has no file to be wrong about. A bank also corrects and adds rows of days that its balance
  // before had counted, so there the two can differ with nothing missing.
  const isFile = batch.source !== 'sync';
  const gaps = balances.flatMap(({ accountId, date, balance, ledger = null }) =>
    isFile && batch.status === 'committed' && ledger !== null && ledger !== balance
      ? [{ accountId, date, balance, ledger }]
      : [],
  );
  return { ...viewBatch(db, batch), slowRuleIds, kept, gaps };
}

export function viewPreview(db: Db, batch: Batch): ImportPreview {
  const state = readState(db, batch);
  const { mapping, mappingFrom, profileName, profileAccountId, routes, categories } = state;
  const { linesLeftOut, hasInvestments, balanceDisagrees, slowRuleIds, bank } = state;
  const isSameFile = and(
    eq(importBatches.fileHash, batch.fileHash ?? ''),
    eq(importBatches.status, 'committed'),
  );
  const before = db.select().from(importBatches).where(isSameFile).get();
  const rows = review(db, state);
  const { balances, ...summary } = summarise(db, state, rows);
  const wanted = new Set(categorised(db, rows).map(({ newCategory }) => newCategory));
  const startsAt = eq(accounts.id, state.startAccountId ?? '');
  return {
    ...viewBatch(db, batch),
    accountIds: [...new Set(routes.flatMap(({ accountId }) => accountId ?? []))],
    ...{ mapping, mappingFrom, profileName, profileAccountId, routes },
    categories: categories.map((category) =>
      category.create && !wanted.has(category.path) ? { ...category, isUnused: true } : category,
    ),
    fileLines: state.fileLines ?? null,
    startAccountId: db.select().from(accounts).where(startsAt).get()?.id ?? null,
    ...{ columns: state.columns, blockers: blockersOf(state) },
    bank: bank && isReadAs(bank, mapping) ? { name: bank.bank, isVerified: bank.isVerified } : null,
    ...{ linesLeftOut, hasInvestments, balanceDisagrees, slowRuleIds },
    ...summary,
    balances: withLedger(db, balances, rows),
    importedBefore: before?.committedAt ?? null,
  };
}

/** A page of rows, with the plan of all of them: it tells whether they go with the preview shown. */
export function viewRows(
  db: Db,
  id: string,
  { proposal, cursor = 0, limit }: { proposal?: Proposal; cursor?: number; limit: number },
) {
  const { state } = findPreview(db, id);
  const isWanted = ({ row, proposal: own }: ReviewedRow) =>
    row.line > cursor && (!proposal || own === proposal);
  const reviewed = review(db, state);
  const wanted = reviewed.filter(isWanted);
  const tagNames = new Map(
    db
      .select()
      .from(tags)
      .all()
      .map((tag) => [tag.id, tag.name]),
  );
  const items = wanted.slice(0, limit).map((row) => viewRow(row, tagNames));
  const nextCursor = wanted.length > limit ? (items.at(-1)?.line ?? null) : null;
  return { items, nextCursor, plan: planOf(db, state, reviewed) };
}

/** Latest first. Ids sort by the time they were made. */
export function listBatches(db: Db, { cursor, limit }: { cursor?: string; limit: number }) {
  const rows = db
    .select(listed)
    .from(importBatches)
    .where(
      and(
        inArray(importBatches.status, ['preview', 'committed', 'undone', 'failed']),
        cursor ? lt(importBatches.id, cursor) : undefined,
      ),
    )
    .orderBy(desc(importBatches.id))
    .limit(limit + 1)
    .all();
  const items = rows.slice(0, limit).map((batch) => viewBatch(db, batch));
  return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
}

/** The account's own profile, or one for every account. Without an account also the only one there is. */
const pickProfile = <T extends Pick<ImportProfile, 'accountId'>>(
  found: T[],
  accountId: string | null,
) =>
  found.find((profile) => accountId !== null && profile.accountId === accountId) ??
  found.find((profile) => profile.accountId === null) ??
  (accountId === null && found.length === 1 ? found[0] : undefined);

export function listProfiles(db: Db): ImportProfile[] {
  const taught = Map.groupBy(readTaught(db), ({ profileId }) => profileId);
  return readProfiles(db, isNull(importProfiles.builtInId)).map(
    ({ answers: _, createdAt: savedAt, ...profile }) => {
      const lessons = taught.get(profile.id) ?? [];
      const [first] = lessons;
      const isNamed = !first || lessons.some(({ lesson }) => lesson.name !== null);
      return { ...profile, unnamed: isNamed ? null : { fileName: first.fileName, savedAt } };
    },
  );
}

type SavedProfile = Omit<ImportProfile, 'unnamed'> & { answers: Answer[]; createdAt: string };

function readProfiles(db: Db, where: SQL): SavedProfile[] {
  return db
    .select()
    .from(importProfiles)
    .where(where)
    .orderBy(importProfiles.name)
    .all()
    .flatMap(({ id, name, accountId, mapping, answers, createdAt, updatedAt }) => {
      const read = importMapping.safeParse(mapping);
      if (!read.success) return [];
      const own = { answers: (answers as Answer[] | null) ?? [], createdAt, updatedAt };
      return [{ id, name, accountId, mapping: read.data, ...own }];
    });
}

/** What one import teaches about the files to come. A profile is what all of them taught, in order. */
export interface Lesson {
  /** The name that the owner gave the profile with this import. */
  name: string | null;
  /** What it is called until the owner names it. */
  usualName: string;
  mapping: ImportMapping;
  answers: Answer[];
}

/** The profile that these imports taught, the latest last. */
function learn(lessons: Lesson[]) {
  const [first, last] = [lessons[0], lessons.at(-1)];
  if (!first || !last) return null;
  return {
    name: lessons.findLast(({ name }) => name !== null)?.name ?? first.usualName,
    mapping: last.mapping,
    answers: lessons.reduce((all, { answers }) => joinAnswers(all, answers), [] as Answer[]),
  };
}

/** Works out a profile again from the imports that are still in place, or forgets it with the last. */
export function relearnProfile(db: Db, id: string, lessons: Lesson[]) {
  const learnt = learn(lessons);
  const isIt = eq(importProfiles.id, id);
  if (learnt) db.update(importProfiles).set(learnt).where(isIt).run();
  else db.delete(importProfiles).where(isIt).run();
}

/** What the imports in place taught a profile, in the order they were saved in. */
export const readLessons = (db: Db, profileId: string): Lesson[] =>
  readTaught(db, profileId).map(({ lesson }) => lesson);

/** The same with the imports that taught it, for one profile or for all. */
function readTaught(db: Db, only?: string) {
  const profile = sql`json_extract(${importBatches.changes}, '$.profile')`;
  const profileId = sql<string>`${profile} ->> '$.id'`;
  const isIt = only === undefined ? isNotNull(profileId) : eq(profileId, only);
  return db
    .select({
      ...{ batchId: importBatches.id, fileName: importBatches.fileName, profileId },
      lesson: sql`${profile} -> '$.lesson'`.mapWith((text): Lesson => JSON.parse(text)),
    })
    .from(importBatches)
    .where(and(eq(importBatches.status, 'committed'), isIt))
    .orderBy(importBatches.committedAt)
    .all();
}

/** What becomes of a profile when one of the imports that taught it is undone. */
export function planRelearning(db: Db, profileId: string, batchId: string): UndoPlan['way'] {
  const saved = db.select().from(importProfiles).where(eq(importProfiles.id, profileId)).get();
  if (!saved) return null;
  const taught = readTaught(db, profileId);
  const nameIn = (some: typeof taught) =>
    some.findLast(({ lesson }) => lesson.name !== null)?.lesson.name ?? null;
  const others = taught.filter((one) => one.batchId !== batchId);
  const next = learn(others.map(({ lesson }) => lesson));
  const name = nameIn(taught);
  if (!next) return { name, isForgotten: true, nameBefore: null, losesName: false };
  const { mapping, answers } = saved;
  if (isDeepStrictEqual(next, { name: saved.name, mapping, answers })) return null;
  const left = nameIn(others);
  const nameBefore = left === name ? null : left;
  return { name, isForgotten: false, nameBefore, losesName: name !== null && left === null };
}

/**
 * Remembers the mapping of a preview, and what is settled about it, for the account and for files
 * with the same header, when the owner gives it a name or has checked it. So a question about a
 * bank's files is asked once. Says what was learnt, so that it goes when the import is undone.
 */
export function saveProfile(
  db: Db,
  state: PreviewState,
  { name, fileName }: { name: string | undefined; fileName: string | null },
) {
  const { mapping, mappingFrom, signature, answers, proven } = state;
  const isChecked = mappingFrom === 'owner' || answers.length > 0;
  if (!mapping || !signature || !(name || isChecked)) return null;
  const accountId = onlyAccount({ routes: state.routes.filter((route) => route.accountId) });
  const lesson: Lesson = {
    name: name ?? null,
    usualName: accountId
      ? findAccount(db, accountId).name
      : (state.bank?.bank ?? fileName ?? 'Several accounts'),
    mapping,
    answers: answersToKeep(answers, proven, readingOf({ ...state, mapping })),
  };
  const isSame = and(
    eq(importProfiles.headerHash, signature),
    accountId ? eq(importProfiles.accountId, accountId) : isNull(importProfiles.accountId),
  );
  const known = db.select().from(importProfiles).where(isSame).get();
  if (known) {
    relearnProfile(db, known.id, [...readLessons(db, known.id), lesson]);
    return { id: known.id, lesson };
  }
  const values = { ...learn([lesson]), accountId, headerHash: signature, confirmed: true };
  const { id } = db
    .insert(importProfiles)
    .values({ ...values, name: values.name ?? lesson.usualName })
    .returning()
    .get();
  return { id, lesson };
}

export function deleteProfile(db: Db, id: string) {
  const { changes } = db.delete(importProfiles).where(eq(importProfiles.id, id)).run();
  if (changes === 0) fail(404, 'No such profile');
}
