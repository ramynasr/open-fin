import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { and, desc, eq, getTableColumns, inArray, isNull, lt, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  importBatches,
  importProfiles,
  tags,
  transactions,
} from '../../../db/schema/index.ts';
import { type AccountKind, kindOf } from '../../../shared/accounts.ts';
import { today } from '../../../shared/dates.ts';
import {
  type ImportBatch,
  type ImportBlocker,
  type ImportDecision,
  type ImportMapping,
  type ImportPreview,
  type ImportProfile,
  type ImportSetup,
  type ImportStatus,
  importMapping,
  type Proposal,
} from '../../../shared/imports.ts';
import { fail } from '../../lib/errors.ts';
import {
  type AccountKinds,
  type Answer,
  addAnswers,
  answersToKeep,
  isPerAccount,
  joinAnswers,
  openQuestions,
} from './answers.ts';
import { askAboutBank, isReadAs, readOfxAsBank } from './banks.ts';
import { columnsOf } from './columns.ts';
import { readCsv, readTable } from './csv.ts';
import { decode } from './decode.ts';
import { detectCsv } from './detect.ts';
import { type Examined, examine } from './examine.ts';
import { hideNumbers, routeKey } from './keys.ts';
import { parseOfx } from './ofx.ts';
import type { ParsedSource } from './parsed.ts';
import {
  type PreviewState,
  planOf,
  prepare,
  type ReviewedRow,
  review,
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

/** Reads a file and keeps it as a preview. Nothing else is changed. */
export async function createFromFile(
  db: Db,
  { bytes, name, accountId }: { bytes: Uint8Array; name: string; accountId: string | null },
  source: Extract<Source, 'file' | 'folder'> = 'file',
): Promise<string> {
  const kind = accountId ? findAccount(db, accountId).kind : undefined;
  const { text, format } = decode(bytes);
  const detected = detectMapping(db, text, format, accountId ? [accountId] : [], kind);
  const startAccountId = accountId ?? detected.profileAccountId;
  const state = { ...emptyState('file'), content: text, startAccountId, ...detected };
  let filled = await fill(db, state);
  if (format === 'ofx' || onlyAccount(filled) !== startAccountId) {
    filled = await followAccount(db, filled);
  }
  const fileHash = createHash('sha256').update(bytes).digest('hex');
  const keys = filled.routes.map(({ key }) => key);
  return saveNew(db, source, filled, { fileName: hideNumbers(plainName(name), keys), fileHash });
}

/**
 * Keeps rows that came some other way, such as from a sync, as a preview. `idSource` says whose ids
 * they have, and `routes` which account each key belongs to. `commitBatch` then saves it.
 */
export async function createFromSource(
  db: Db,
  parsed: ParsedSource,
  { source, idSource, routes }: { source: Source } & Pick<PreviewState, 'idSource' | 'routes'>,
): Promise<string> {
  const state = { ...emptyState(idSource), routes };
  Object.assign(state, facts(parsed), await prepare(db, parsed, state));
  return saveNew(db, source, state, {});
}

const emptyState = (idSource: string): PreviewState => ({
  ...{ content: null, idSource, mapping: null, mappingFrom: 'detected', profileName: null },
  ...{ profileAccountId: null, signature: null, questions: [], answers: [], isOpposed: false },
  ...{ bank: null, columns: [], accounts: {}, startAccountId: null, routes: [] },
  ...{ choices: [], decisions: [], rows: [], categories: [], balances: [], periods: [] },
  ...{ linesLeftOut: 0, hasInvestments: false, balanceDisagrees: false },
});

const facts = ({ linesLeftOut, hasInvestments, balanceDisagrees }: ParsedSource) => ({
  ...{ linesLeftOut, hasInvestments, balanceDisagrees },
});

type Detected = Pick<
  PreviewState,
  'mapping' | 'mappingFrom' | 'profileName' | 'profileAccountId' | 'signature' | 'bank' | 'answers'
>;

/**
 * The mapping saved for files like this one, or else the one of the bank it looks like, or else what
 * the columns look like. What the owner said of an account in any file like this one comes along.
 */
function detectMapping(
  db: Db,
  text: string,
  format: 'csv' | 'ofx',
  accountIds: string[],
  kind?: AccountKind,
): Detected {
  const {
    mapping,
    signature,
    bank,
  }: Pick<Detected, 'bank'> & {
    mapping: ImportMapping;
    signature: string;
  } = format === 'csv' ? detectCsv(text, today(), kind) : detectOfx(db, text, accountIds);
  const profiles = readProfiles(db, eq(importProfiles.headerHash, signature));
  const profile = pickProfile(profiles, only(accountIds));
  const settled = profiles.flatMap(({ answers }) =>
    answers.filter(({ about }) => isPerAccount(about)),
  );
  if (!profile || profile.mapping.format !== format || !hasColumns(text, profile.mapping)) {
    const none = { profileName: null, profileAccountId: null, answers: settled };
    return { mapping, signature, bank, mappingFrom: 'detected', ...none };
  }
  return {
    ...{ mapping: profile.mapping, signature, bank, mappingFrom: 'profile' },
    ...{ profileName: profile.name, profileAccountId: profile.accountId },
    answers: joinAnswers(settled, profile.answers),
  };
}

/** Files of one account share their quirks, and those of a bank that Open Fin knows all do. */
function detectOfx(db: Db, text: string, accountIds: string[]) {
  const read = (tag: string) =>
    new RegExp(`<${tag}>([^<\\r\\n]{0,80})`, 'i').exec(text)?.[1]?.trim() ?? '';
  const institutions = accountIds.map((id) => findAccount(db, id).institution);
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
  if (mapping.format === 'ofx') return true;
  const lines = readTable(text, mapping.delimiter).slice(mapping.skipRows);
  const width = lines.reduce((most, { length }) => Math.max(most, length), 0);
  return columnsOf(mapping).every((column) => column < width);
}

/** The rows of a file, and what they leave open once the kind of account is known. */
function readFile(
  content: string,
  mapping: ImportMapping,
): { source: ParsedSource; look: (kind?: AccountKind) => Examined } {
  if (mapping.format === 'ofx') {
    const { questions, ...source } = parseOfx(content, mapping);
    return { source, look: () => ({ questions, columns: [], isOpposed: false }) };
  }
  const table = readTable(content, mapping.delimiter);
  const reading = readCsv(table, mapping);
  return {
    source: reading.source,
    look: (kind) => examine(table, mapping, today(), kind, reading),
  };
}

/** Reads the file with the mapping, and fills in all that follows from it. */
async function fill(
  db: Db,
  state: PreviewState,
  answered: ImportSetup['answers'] = [],
): Promise<PreviewState> {
  const { content, mapping } = state;
  if (content === null || !mapping) return state;
  const { source, look } = readFile(content, mapping);
  const next = { ...state, ...facts(source), ...(await prepare(db, source, state)) };
  const accounts = readAccounts(db, next);
  const { questions: found, columns, isOpposed } = look(readKind(next.routes, accounts));
  const reading = { mapping, columns, isOpposed, accounts };
  const asked = askAboutBank(found, state.bank, mapping, source.rows, accounts);
  const answers = addAnswers(state.answers, answered, asked, reading);
  const questions = openQuestions(asked, answers, reading, next.rows);
  return { ...next, columns, isOpposed, accounts, answers, questions };
}

function readAccounts(db: Db, { routes }: Pick<PreviewState, 'routes'>): AccountKinds {
  const ids = new Set(routes.flatMap(({ accountId }) => accountId ?? []));
  return Object.fromEntries([...ids].map((id) => [id, findAccount(db, id).kind]));
}

/** The kind of account that the rows go to, when all go to one kind. */
const readKind = (routes: PreviewState['routes'], accounts: AccountKinds) =>
  routes.some(({ accountId }) => accountId === undefined)
    ? undefined
    : (only(Object.values(accounts)) ?? undefined);

/**
 * How a file is read depends on its account: on its kind, and on what the owner said about its files
 * before. So when the rows turn out to belong to another account, the file is read again for that
 * one, unless the owner has changed the mapping of this very file.
 */
async function followAccount(db: Db, state: PreviewState): Promise<PreviewState> {
  const { content, mapping, mappingFrom, routes, accounts } = state;
  const [ids, kind] = [Object.keys(accounts), readKind(routes, accounts)];
  if (content === null || !mapping || mappingFrom === 'owner') return state;
  // The kind only matters for the columns, and the bank of the accounts only for an OFX file.
  if (mapping.format === 'csv' ? !kind : ids.length === 0) return state;
  const detected = detectMapping(db, content, mapping.format, ids, kind);
  const answers = joinAnswers(state.answers, detected.answers);
  return fill(db, { ...state, ...detected, answers });
}

const onlyAccount = ({ routes }: Pick<PreviewState, 'routes'>) =>
  only(routes.map(({ accountId }) => accountId));

const only = <T>(values: T[]): NonNullable<T> | null =>
  new Set(values).size === 1 ? (values[0] ?? null) : null;

/** Columns of the batch that follow from its rows. */
function describe({ rows, routes }: PreviewState) {
  const days = rows.flatMap(({ date }) => date ?? []).sort();
  const accountIds = routes.flatMap(({ accountId }) => accountId ?? []);
  return {
    accountId: only(accountIds),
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
 * What waits, as the accounts are now. The rows of one that was deleted need another one. When the
 * kind of one has changed, the owner has to look at the signs again.
 */
function readState(db: Db, batch: Batch): PreviewState {
  const state = batch.preview as PreviewState;
  const known = new Map(
    db
      .select()
      .from(accounts)
      .all()
      .map(({ id, type }) => [id, kindOf(type)]),
  );
  const { questions, rows } = state;
  const isChanged = Object.entries(state.accounts).some(
    ([id, kind]) => known.has(id) && known.get(id) !== kind,
  );
  if (isChanged && !questions.some(({ about }) => about === 'sign')) {
    const lines = rows.slice(0, 2).map(({ line }) => line);
    const again = { about: 'sign', reason: 'unproven', lines, rows: rows.length } as const;
    return { ...withoutDeleted(state, known), questions: [...questions, again] };
  }
  return withoutDeleted(state, known);
}

function withoutDeleted(state: PreviewState, known: Map<string, AccountKind>): PreviewState {
  const isHere = ({ accountId }: { accountId?: string | null }) =>
    !accountId || known.has(accountId);
  if (state.routes.every(isHere)) return state;
  return {
    ...state,
    routes: state.routes.map(({ accountId, ...route }) =>
      accountId === undefined || !isHere({ accountId }) ? route : { ...route, accountId },
    ),
    rows: state.rows.filter(isHere),
    balances: state.balances.filter(isHere),
    periods: state.periods.filter(isHere),
  };
}

export async function setUp(
  db: Db,
  id: string,
  { mapping, answers, routes, categories }: ImportSetup,
) {
  const { batch, state } = findPreview(db, id);
  let next: PreviewState = { ...state };
  if (mapping) {
    if (state.content === null || mapping.format !== state.mapping?.format) {
      fail(422, 'This mapping is for another kind of file', { code: 'other_format' });
    }
    if (!hasColumns(state.content, mapping)) {
      fail(422, 'The file has no such column', { code: 'no_such_column' });
    }
    if (JSON.stringify(mapping) !== JSON.stringify(importMapping.parse(state.mapping))) {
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
  }
  if (categories) next.choices = categories;
  next = await fill(db, next, answers);
  if (routes) next = await followAccount(db, next);
  savePreview(db, batch, next);
}

export function decide(db: Db, id: string, { action, rows: wanted }: ImportDecision) {
  const { batch, state } = findPreview(db, id);
  const lines = new Set('lines' in wanted ? wanted.lines : wanted.except);
  const chosen = review(db, state).filter(({ row, proposal }) =>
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
function blockersOf({ content, questions, routes, rows, balances }: PreviewState): ImportBlocker[] {
  const open = routes.filter(({ accountId }) => accountId === undefined);
  const isEmpty = rows.every(({ key }) => key === null) && balances.length === 0;
  const missing = (about: ImportBlocker['about'], waiting: number): ImportBlocker => ({
    ...{ about, reason: 'missing', lines: [], rows: waiting },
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
  const about = first.about === 'account' || first.about === 'rows' ? first.about : 'question';
  const [code, message] = refusals[about];
  fail(422, message, { code, details });
}

const { preview: _, changes: __, ...listed } = getTableColumns(importBatches);
/** What the list shows of an import. The rest can be as large as the file. */
type Listed = Omit<Batch, 'preview' | 'changes'>;

export function viewBatch(db: Db, batch: Listed): ImportBatch {
  const { id, status, source, fileName, accountId, firstDate, lastDate, counts } = batch;
  const { createdAt, committedAt, undoneAt } = batch;
  const isWaiting = status === 'preview';
  const routed = () => {
    const routes = sql`json_extract(${importBatches.preview}, '$.routes')`.mapWith(
      (text: string): PreviewState['routes'] => JSON.parse(text),
    );
    const found = db.select({ routes }).from(importBatches).where(eq(importBatches.id, id)).get();
    return (found?.routes ?? []).flatMap((route) => route.accountId ?? []);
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
    accountIds: accountId ? [accountId] : [...new Set(isWaiting ? routed() : imported())],
    ...{ createdAt, committedAt, undoneAt },
  };
}

export function viewPreview(db: Db, batch: Batch): ImportPreview {
  const state = readState(db, batch);
  const { mapping, mappingFrom, profileName, profileAccountId, routes, categories } = state;
  const { linesLeftOut, hasInvestments, balanceDisagrees, bank } = state;
  const isSameFile = and(
    eq(importBatches.fileHash, batch.fileHash ?? ''),
    eq(importBatches.status, 'committed'),
  );
  const before = db.select().from(importBatches).where(isSameFile).get();
  return {
    ...viewBatch(db, batch),
    accountIds: [...new Set(routes.flatMap(({ accountId }) => accountId ?? []))],
    ...{ mapping, mappingFrom, profileName, profileAccountId, routes, categories },
    ...{ columns: state.columns, blockers: blockersOf(state) },
    bank: bank && isReadAs(bank, mapping) ? { name: bank.bank, isVerified: bank.isVerified } : null,
    ...{ linesLeftOut, hasInvestments, balanceDisagrees },
    ...summarise(db, state, review(db, state)),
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

export const listProfiles = (db: Db): ImportProfile[] =>
  readProfiles(db, isNull(importProfiles.builtInId)).map(({ answers: _, ...profile }) => profile);

function readProfiles(db: Db, where: SQL): (ImportProfile & { answers: Answer[] })[] {
  return db
    .select()
    .from(importProfiles)
    .where(where)
    .orderBy(importProfiles.name)
    .all()
    .flatMap(({ id, name, accountId, mapping, answers, updatedAt }) => {
      const read = importMapping.safeParse(mapping);
      if (!read.success) return [];
      const own = { answers: (answers as Answer[] | null) ?? [], updatedAt };
      return [{ id, name, accountId, mapping: read.data, ...own }];
    });
}

export type SavedProfile = Pick<typeof importProfiles.$inferSelect, 'name' | 'mapping' | 'answers'>;

/**
 * Remembers the mapping of a preview, and what is settled about it, for the account and for files
 * with the same header, when the owner gives it a name or has checked it. So a question about a
 * bank's files is asked once. Says what was saved, for undo.
 */
export function saveProfile(
  db: Db,
  state: PreviewState,
  { name, fileName }: { name: string | undefined; fileName: string | null },
) {
  const { mapping, mappingFrom, signature, columns, isOpposed } = state;
  // What the owner said of accounts that this file does not have was not about this file.
  const isChecked =
    mappingFrom === 'owner' ||
    state.answers.some(({ accounts }) => Object.keys(accounts).some((id) => id in state.accounts));
  if (!mapping || !signature || !(name || isChecked)) return null;
  const answers = answersToKeep(state.answers, {
    ...{ mapping, columns, isOpposed, accounts: state.accounts },
  });
  const accountId = onlyAccount({ routes: state.routes.filter((route) => route.accountId) });
  const isSame = and(
    eq(importProfiles.headerHash, signature),
    accountId ? eq(importProfiles.accountId, accountId) : isNull(importProfiles.accountId),
  );
  const known = db.select().from(importProfiles).where(isSame).get();
  const saved = {
    ...{ mapping, answers },
    name:
      name ??
      known?.name ??
      (accountId
        ? findAccount(db, accountId).name
        : (state.bank?.bank ?? fileName ?? 'Several accounts')),
  };
  if (!known) {
    const values = { ...saved, accountId, headerHash: signature, confirmed: true };
    const { id } = db.insert(importProfiles).values(values).returning().get();
    return { id, saved, before: null };
  }
  const before: SavedProfile = { name: known.name, mapping: known.mapping, answers: known.answers };
  if (isDeepStrictEqual(before, saved)) return null;
  db.update(importProfiles).set(saved).where(eq(importProfiles.id, known.id)).run();
  return { id: known.id, saved, before };
}

export function deleteProfile(db: Db, id: string) {
  const { changes } = db.delete(importProfiles).where(eq(importProfiles.id, id)).run();
  if (changes === 0) fail(404, 'No such profile');
}
