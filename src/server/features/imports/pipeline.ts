import { createHash } from 'node:crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  accountBalanceAnchors as anchors,
  categories,
  tags,
  transactions,
} from '../../../db/schema/index.ts';
import { kindOf } from '../../../shared/accounts.ts';
import { addDays, addMonths, type DateRange, today } from '../../../shared/dates.ts';
import type {
  BalanceLeftOut,
  FileAccount,
  ImportAction,
  ImportBalance,
  ImportCategory,
  ImportColumn,
  ImportCounts,
  ImportMapping,
  ImportQuestion,
  ImportRoute,
  ImportRow,
  ImportSums,
  Proposal,
  RowNote,
  RowProblem,
} from '../../../shared/imports.ts';
import { currencies } from '../../../shared/money.ts';
import { nameKey } from '../../../shared/names.ts';
import { type DraftTransaction, emit } from '../../lib/hooks.ts';
import { inIds } from '../../lib/in-ids.ts';
import { byNameKey } from '../../lib/names.ts';
import type { AccountKinds, Answer } from './answers.ts';
import type { BankReading } from './banks.ts';
import { compareOwn, compareRows, contentKey, type Incoming, type Verdict } from './dedupe.ts';
import type { Examined } from './examine.ts';
import { routeKey } from './keys.ts';
import { loadKnown } from './known.ts';
import { categoryFinder, cleanPayee, payeeFinder, splitPath } from './names.ts';
import { ownSource } from './own.ts';
import { type Counted, mainCurrencies, type OwnDetails, type ParsedSource } from './parsed.ts';

/*
 * What happens to rows from a file or a sync, whatever they came from: `prepare` turns them into
 * drafts and lets rules change those, `review` compares the drafts with what is known, and
 * `commitBatch` in commit.ts saves them. A preview keeps the drafts and the owner's decisions. What
 * a row is, new or seen before, is worked out each time, because the records change in between.
 */

/** A row with its account known. */
export interface DraftRow {
  line: number;
  accountId: string;
  date: string | null;
  amount: number | null;
  description: string | null;
  pending: boolean;
  problem: RowProblem | null;
  clearedAt: string | null;
  externalId: string | null;
  /** Null when there is a problem. */
  key: string | null;
  draft: DraftTransaction | null;
  /** A category that is still to be added. */
  newCategory: string | null;
  /** Tags the file names. Those that rules add are in the draft. */
  tags: string[];
  /** Only in the app's own export. */
  flag?: OwnDetails['flag'];
  /** The same on both sides of a transfer. */
  transferId?: string;
  /** Only some parts of a split are in the file. */
  isPartial?: true;
  /** Of a split in the app's own export. */
  parts?: DraftPart[];
}

export interface DraftPart {
  amount: number;
  notes: string | null;
  categoryId: string | null;
  newCategory: string | null;
  tags: string[];
  excludeFromPlan?: boolean;
  excludeFromReports?: boolean;
  transferId?: string;
}

/**
 * What the owner wants for a row, and what it was then. It is about that and nothing else: when the
 * row is read in another way later, or turns out to be the same as another transaction, it no longer
 * counts.
 */
export interface Decision {
  line: number;
  /** Says what the row held. */
  key: string | null;
  action: ImportAction;
  proposal: Proposal;
  existingId: string | null;
}

/** What a waiting import keeps in `import_batches.preview`. */
export interface PreviewState {
  /** The text of the file, to read it again with another mapping. Null for a sync. */
  content: string | null;
  /** Whose ids the rows have, as in `transaction_external_ids`: `file` or the provider's name. */
  idSource: string;
  /** See `Known`. Only for a sync. */
  eitherSign?: string[];
  /** Only for a sync: the ids of rows that the owner adds, whatever they look the same as. */
  asAnother?: string[];
  /**
   * Only for a sync: the transactions that the owner is asked about already, each with the id of the row
   * that it is about. No other row is taken for one of them for what it holds, except with `byContent`.
   */
  asked?: { transactionId: string; externalId: string; byContent?: boolean }[];
  mapping: ImportMapping | null;
  mappingFrom: 'detected' | 'profile' | 'owner';
  profileName: string | null;
  profileAccountId: string | null;
  signature: string | null;
  /** The bank whose files look like this one, also when the owner reads it in another way. */
  bank: BankReading | null;
  /** Those that are open. */
  questions: ImportQuestion[];
  /** Those that the owner answered for this file. */
  answers: Answer[];
  /** What the profile says is settled, from earlier files. */
  known: Answer[];
  proven: Examined['proven'];
  signs: Examined['signs'];
  columns: ImportColumn[];
  /** The accounts as they were when the file was read. */
  accounts: AccountKinds;
  /** The account the owner started from. */
  startAccountId: string | null;
  /** The account of the last file like this one. Missing in a preview from before it was kept. */
  suggestedAccountId?: string | null;
  routes: ImportRoute[];
  choices: { path: string; categoryId: string | null; create: boolean }[];
  decisions: Decision[];
  rows: DraftRow[];
  categories: ImportCategory[];
  balances: (Omit<ImportBalance, 'kept' | 'ledger'> & {
    currency: string | null;
    isAvailable?: true;
  })[];
  /** Missing in a preview from before this was looked at. */
  balancesLeftOut?: BalanceLeftOut[];
  periods: (DateRange & { accountId: string })[];
  linesLeftOut: number;
  /** Missing in a preview from before they were counted, and for what is no CSV file. */
  fileLines?: number | null;
  hasInvestments: boolean;
  balanceDisagrees: boolean;
  /** Rules that were left out because they took too long. */
  slowRuleIds: string[];
}

const maxDepth = 3;

type Prepared = Pick<
  PreviewState,
  'routes' | 'rows' | 'categories' | 'balances' | 'periods' | 'slowRuleIds'
>;

/** Finds the routes of a source, and the one that an account in it has. */
export function sortRows(
  db: Db,
  { rows, balances }: Pick<ParsedSource, 'rows' | 'balances'>,
  {
    routes: chosen,
    startAccountId,
    suggestedAccountId,
  }: Pick<PreviewState, 'routes' | 'startAccountId' | 'suggestedAccountId'>,
) {
  const currencyOf = mainCurrencies(rows);
  const nameOf = ({ accountKey, currency }: FileAccount) =>
    JSON.stringify([accountKey, currency ?? currencyOf.get(accountKey) ?? null]);
  const found = new Map<string, Pick<ImportRoute, 'name' | 'rows'>>();
  for (const row of rows) {
    const { name = null, rows = 0 } = found.get(nameOf(row)) ?? {};
    const own = name ?? row.accountName?.slice(0, 80).toWellFormed() ?? null;
    found.set(nameOf(row), { name: own, rows: rows + 1 });
  }
  for (const balance of balances) {
    if (!found.has(nameOf(balance))) found.set(nameOf(balance), { name: null, rows: 0 });
  }
  const routes = findRoutes(db, found, chosen, {
    ...{ startAccountId, suggestedAccountId },
    isOwn: rows.some(({ own }) => own),
    // Only marks at amounts tell its rows apart.
    isUndivided: rows.every(({ currency, isMarked }) => !currency || isMarked),
  });
  const byName = new Map(
    routes.map((route) => [JSON.stringify([route.key, route.currency]), route]),
  );
  return { routes, routeOf: (account: FileAccount) => byName.get(nameOf(account)) };
}

/**
 * Finds the account of each row, suggests payees and categories, and lets the listeners of
 * `import.normalise` change the drafts. Rows of accounts nobody chose yet are left for later.
 */
export async function prepare(
  db: Db,
  source: ParsedSource,
  state: Pick<PreviewState, 'routes' | 'choices' | 'startAccountId' | 'suggestedAccountId'>,
): Promise<Prepared> {
  const { choices } = state;
  const isOwn = source.rows.some(({ own }) => own);
  const { routes, routeOf } = sortRows(db, source, state);
  const accountOf = (account: FileAccount) => routeOf(account)?.accountId;

  const findPayee = payeeFinder(db, { isExact: isOwn });
  const suggestions = new Map<string, string | null>();
  const suggest = (name: string | null, text: string | null) => {
    const id = JSON.stringify([name, text]);
    const known = suggestions.get(id);
    if (known !== undefined) return known;
    const cleaned = cleanPayee(name);
    const suggestion = findPayee(cleaned, text)?.name ?? cleaned;
    suggestions.set(id, suggestion);
    return suggestion;
  };
  const paths = new Map<string, ImportCategory>();
  const findCategory = categoryFinder(db);
  const exists = new Set(
    db
      .select({ id: categories.id })
      .from(categories)
      .all()
      .map(({ id }) => id),
  );
  const readPath = (path: string) => {
    const known = paths.get(path);
    if (known) return known;
    const choice = choices.find((choice) => choice.path === path);
    const canCreate = splitPath(path).length <= maxDepth;
    const found = choice ? choice.categoryId : findCategory(path);
    const categoryId = found && exists.has(found) ? found : null;
    const create = (choice?.create ?? isOwn) && canCreate && !categoryId;
    const category: ImportCategory = { path, rows: 0, categoryId, create, canCreate };
    paths.set(path, category);
    return category;
  };

  const categorise = (path: string | null) => {
    const category = path && (isOwn || !isNoCategory(path)) ? readPath(path) : null;
    if (category) category.rows++;
    const categoryId = category?.categoryId ?? null;
    return { categoryId, newCategory: category?.create && !categoryId ? category.path : null };
  };
  const left = new Map(
    db
      .select()
      .from(accounts)
      .all()
      .map((account) => [account.id, account]),
  );

  const rows = source.rows.flatMap((row): DraftRow[] => {
    const accountId = accountOf(row);
    if (!accountId) return [];
    const { own } = row;
    const isLeftOut = left.get(accountId);
    /** What counts nowhere because its account does not, says nothing about itself. */
    const exclusionsOf = ({ inPlan, inReports }: Counted) => ({
      ...((inPlan || !isLeftOut?.excludeFromPlan) && { excludeFromPlan: !inPlan }),
      ...((inReports || !isLeftOut?.excludeFromReports) && { excludeFromReports: !inReports }),
    });
    const { line, date, amount, description, pending, externalId, checkNumber, notes } = row;
    const problem = date === null ? 'date' : amount === null ? 'amount' : null;
    const { categoryId, newCategory } = categorise(row.category);
    const parts = own?.parts.map(
      ({ amount, notes, tags, category, transferId, ...counted }): DraftPart => ({
        ...{ amount, notes, tags, ...categorise(category), ...exclusionsOf(counted) },
        ...(transferId && { transferId }),
      }),
    );
    return [
      {
        ...{ line, accountId, date, amount, description, pending, problem, externalId },
        clearedAt: row.clearedAt ?? date,
        key: date && amount !== null ? contentKey({ accountId, date, amount, description }) : null,
        newCategory,
        tags: row.tags,
        ...(own?.flag && { flag: own.flag }),
        ...(own?.transferId && { transferId: own.transferId }),
        ...(parts?.length && { parts }),
        ...(own?.isPartial && { isPartial: true as const }),
        draft:
          date === null || amount === null
            ? null
            : {
                ...{ accountId, date, amount, externalId, checkNumber, notes, tagIds: [] },
                originalDescription: description,
                payeeName: own
                  ? (findPayee(row.name, null)?.name ?? row.name)
                  : suggest(row.name, description),
                status: pending ? 'pending' : 'cleared',
                categoryId,
                categorySource: categoryId ? 'import' : null,
                ...(own && { reviewed: own.reviewed }),
                // Those of a split are in its parts.
                ...(own && !parts?.length && exclusionsOf(own)),
              },
      },
    ];
  });

  // The app's own export has what became of each transaction. Rules and habits would change that.
  const others = isOwn ? [] : rows;
  const drafts = others.flatMap(({ draft }) => draft ?? []);
  const slowRuleIds: string[] = [];
  await emit('import.normalise', { db, drafts, slowRuleIds });
  for (const row of others) {
    const { draft } = row;
    // What a rule chose takes the place of what the file said.
    if (draft?.categoryId) row.newCategory = null;
    if (!draft || draft.categoryId || row.newCategory || !draft.payeeName) continue;
    const usual = findPayee(draft.payeeName, null)?.defaultCategoryId;
    if (usual) Object.assign(draft, { categoryId: usual, categorySource: 'import' });
  }
  return {
    routes,
    ...{ rows, slowRuleIds },
    categories: [...paths.values()],
    balances: source.balances.flatMap(({ accountKey, currency, date, ...rest }) => {
      const accountId = accountOf({ accountKey, currency });
      // A bank ahead of this clock may date it tomorrow. Any later day is a mistake.
      const day = date === addDays(today(), 1) ? today() : date;
      return accountId && day <= today() ? [{ accountId, currency, date: day, ...rest }] : [];
    }),
    periods: source.periods.flatMap(({ accountKey, currency, from, to }) => {
      const accountId = accountOf({ accountKey, currency });
      return accountId ? [{ accountId, from, to }] : [];
    }),
  };
}

const isNoCategory = (path: string) => /^(?:none|-|uncategori[sz]ed)$/i.test(path);

/**
 * The account of each number: the one that the owner chose, or else the one that had it before. When
 * two had it, only the owner can say which one it is. A number that is new here is another account
 * until the owner says otherwise. Where the file names none, the last one like it is a suggestion.
 */
function findRoutes(
  db: Db,
  found: Map<string, Pick<ImportRoute, 'name' | 'rows'>>,
  chosen: ImportRoute[],
  {
    startAccountId,
    suggestedAccountId,
    isOwn,
    isUndivided,
  }: Pick<PreviewState, 'startAccountId' | 'suggestedAccountId'> &
    Record<'isOwn' | 'isUndivided', boolean>,
): ImportRoute[] {
  const known = db.select().from(accounts).all();
  const inFile = [...found].map(([text, { name }]) => {
    const [key, currency] = JSON.parse(text) as [string, string | null];
    return { key, currency, name: nameKey(name ?? '') };
  });
  const isOne =
    inFile.length === 1 || (isUndivided && new Set(inFile.map(({ key }) => key)).size === 1);
  /**
   * The app's own export from another database: there the accounts have other ids, and one with the
   * same name and currency is the same one. Two in the file with one name are not, nor is one here
   * that the file has by its id.
   */
  const twinOf = (name: string | null, currency: string | null) => {
    const isIt = (one: { name: string; currency: string | null }) =>
      nameKey(one.name) === nameKey(name ?? '') && one.currency === currency;
    const free = known.filter(({ id }) => !inFile.some(({ key }) => key === id));
    const [twin, ...others] = free.filter(isIt);
    return inFile.filter(isIt).length === 1 && others.length === 0 ? twin : undefined;
  };
  return [...found].map(([id, { name, rows }]) => {
    const [key, currency] = JSON.parse(id) as [string, string | null];
    const route = { key, name, currency, rows };
    if (currency && !currencies.some((supported) => supported === currency)) {
      return { ...route, accountId: null };
    }
    const fits = (account: (typeof known)[number]) => !currency || account.currency === currency;
    const choice = chosen.find((other) => other.key === key && other.currency === currency);
    if (choice?.accountId === null) return { ...route, accountId: null };
    if (choice?.accountId) {
      // The account can be gone by now, or have another currency. Then someone has to choose again.
      const isThere = known.some((account) => fits(account) && account.id === choice.accountId);
      return isThere ? { ...route, accountId: choice.accountId } : route;
    }
    // The app's own export names an account by its id.
    const same = known.find((account) => fits(account) && account.id === key);
    if (same) return { ...route, accountId: same.id };
    const own = known.filter(
      (account) => fits(account) && key && account.importKeys.map(routeKey).includes(routeKey(key)),
    );
    const account =
      (own.length === 1 ? own[0] : undefined) ??
      known.find((account) => fits(account) && isOne && account.id === startAccountId) ??
      (isOwn ? twinOf(name, currency) : undefined);
    if (account) return { ...route, accountId: account.id };
    const last = known.find(({ id }) => id === suggestedAccountId);
    return last && fits(last) && isOne && !key ? { ...route, suggestedId: last.id } : route;
  });
}

/**
 * The route of an account in the file. Rows whose currency cannot be read go with the first one that
 * has the key.
 */
export const routeOf = (
  routes: ImportRoute[],
  { accountKey, currency }: FileAccount,
): ImportRoute | undefined =>
  routes.find((route) => route.key === accountKey && route.currency === currency) ??
  (currency === null ? routes.find((route) => route.key === accountKey) : undefined);

export interface ReviewedRow {
  row: DraftRow;
  verdict: Verdict | null;
  proposal: Proposal;
  actions: ImportAction[];
  action: ImportAction;
  /** The owner decided about it. */
  isDecided: boolean;
  /** What the page says about it. */
  notes: RowNote[];
}

/** Whether a day is more than a year from now, which is more likely a mistake than a plan. */
export const isFarAhead = (date: string) => date > addMonths(today(), 12);

const actionsFor: Record<Exclude<Proposal, 'match'>, ImportAction[]> = {
  new: ['add', 'skip'],
  duplicate: ['skip', 'add'],
  deleted: ['skip', 'add'],
  invalid: ['skip'],
};

/** Compares the rows with what is known now. The first action is what happens unless told otherwise. */
export function review(db: Db, state: PreviewState): ReviewedRow[] {
  const { mapping } = state;
  const isOwn = state.idSource === ownSource;
  const idsUnstable = !!mapping && mapping.format !== 'open-fin' && mapping.idsUnstable;
  const incoming = state.rows.flatMap((row): Incoming[] => {
    const { line, accountId, date, amount, externalId, pending, description: text, key } = row;
    if (!key || date === null || amount === null) return [];
    const { isPartial } = row;
    return [{ line, accountId, date, amount, externalId, pending, text, key, isPartial }];
  });
  const periods = new Map(
    [...Map.groupBy(state.periods, ({ accountId }) => accountId)].map(([accountId, own]) => {
      const days = own.flatMap(({ from, to }) => [from, to]).sort();
      return [accountId, { from: days[0] ?? '', to: days.at(-1) ?? '' }];
    }),
  );
  const isAnother = ({ externalId }: Incoming) =>
    externalId !== null && !!state.asAnother?.includes(externalId);
  const compared = incoming.filter((row) => !isAnother(row));
  const askedFor = new Map((state.asked ?? []).map((one) => [one.transactionId, one]));
  const known = loadKnown(db, compared, state.idSource, [...askedFor.keys()]);
  const stored = known.stored.map((item) => {
    const one = askedFor.get(item.id);
    if (!one) return item;
    const { externalId: rowId, byContent } = one;
    const own = compared.filter(({ externalId }) => externalId === rowId);
    const ids = own.map(({ accountId }) => `${accountId}|${rowId}`);
    const fingerprints = byContent ? item.fingerprints : [];
    return { ...item, fingerprints, externalIds: [...item.externalIds, ...ids] };
  });
  const compare = isOwn ? compareOwn : compareRows;
  const verdicts = compare(compared, {
    ...{ ...known, stored, periods, idsUnstable },
    eitherSign: state.eitherSign ?? [],
  });
  const another: Verdict = { proposal: 'new', existing: null, notes: [] };
  const byLine = new Map(incoming.map((row): [number, Verdict | undefined] => [row.line, another]));
  for (const [index, { line }] of compared.entries()) byLine.set(line, verdicts[index]);
  const decisions = new Map(state.decisions.map((decision) => [decision.line, decision]));
  return state.rows.map((row) => {
    const verdict = byLine.get(row.line) ?? null;
    const proposal = verdict?.proposal ?? 'invalid';
    const isBlocked = verdict?.notes.some(
      (note) => note === 'split' || note === 'transfer' || note === 'other_currency',
    );
    const actions: ImportAction[] =
      proposal === 'match'
        ? isBlocked
          ? ['skip', 'add']
          : ['match', 'add', 'skip']
        : actionsFor[proposal];
    const decision = decisions.get(row.line);
    const isDecided =
      decision?.key === row.key &&
      decision.proposal === proposal &&
      decision.existingId === (verdict?.existing?.id ?? null) &&
      actions.includes(decision.action);
    const action = isDecided ? decision.action : (actions[0] ?? 'skip');
    // What is here already, or was, is no surprise.
    const isSeen = proposal === 'duplicate' || proposal === 'deleted';
    const notes: RowNote[] = [
      ...(verdict?.notes ?? []),
      ...(row.date && !isSeen && isFarAhead(row.date) ? (['far_ahead'] as const) : []),
    ];
    return { row, verdict, proposal, actions, action, isDecided, notes };
  });
}

/**
 * Stands for how the file is read and for all that saving these rows would do. The owner agrees to
 * one plan, and any other needs to be seen first: counts alone would not tell when a row takes over
 * another transaction, or when a card has become a bank account.
 */
export function planOf(db: Db, state: PreviewState, rows: ReviewedRow[]): string {
  const hash = createHash('sha256');
  const write = (value: unknown) => void hash.update(`${JSON.stringify(value)}\n`);
  for (const { row, action, verdict } of rows) {
    const { id = null, amount = null } = verdict?.existing ?? {};
    write([row.line, action, id]);
    if (action !== 'skip')
      write([amount, row.draft, row.newCategory, row.tags, row.flag, row.parts]);
  }
  const ids = state.routes.flatMap(({ accountId }) => accountId ?? []);
  const used = db.select().from(accounts).where(inIds(accounts.id, ids)).orderBy(accounts.id).all();
  write([state.mapping, state.routes, state.questions]);
  write(used.map(({ id, type, currency }) => [id, kindOf(type), currency]));
  write(readBalances(db, state));
  return hash.digest('hex');
}

export function countRows(rows: ReviewedRow[]): ImportCounts {
  const counts: ImportCounts = {
    ...{ added: 0, restored: 0, matched: 0, duplicate: 0, deleted: 0, skipped: 0, invalid: 0 },
  };
  for (const { action, proposal, verdict } of rows) {
    if (action === 'add') counts[isRestored(proposal, verdict) ? 'restored' : 'added']++;
    else if (action === 'match') counts.matched++;
    else counts[proposal === 'new' || proposal === 'match' ? 'skipped' : proposal]++;
  }
  return counts;
}

/**
 * A row that is only marked as deleted comes back as it was, unless this is another one, or it is in an
 * account of another currency and so would not come back where the row is for.
 */
export const isRestored = (proposal: Proposal, verdict: Verdict | null) =>
  proposal === 'deleted' &&
  verdict?.existing != null &&
  !verdict.isOther &&
  !verdict.inOtherCurrency;

/** What the whole preview says besides its rows. */
export function summarise(db: Db, state: PreviewState, rows: ReviewedRow[]) {
  const proposed: Record<Proposal, number> = {
    ...{ new: 0, duplicate: 0, match: 0, deleted: 0, invalid: 0 },
  };
  for (const { proposal } of rows) proposed[proposal]++;
  const currencyOf = new Map(
    db
      .select()
      .from(accounts)
      .all()
      .map(({ id, currency }) => [id, currency]),
  );
  const added = rows.filter(({ action }) => action === 'add');
  const sums = currencies.flatMap((currency): ImportSums[] => {
    const amounts = added
      .filter(({ row }) => currencyOf.get(row.accountId) === currency)
      .map(({ row }) => row.amount ?? 0);
    const total = (keep: (amount: number) => boolean) =>
      amounts.filter(keep).reduce((sum, amount) => sum + amount, 0);
    if (amounts.length === 0) return [];
    return [{ currency, moneyIn: total((x) => x > 0), moneyOut: total((x) => x < 0) }];
  });
  return {
    ...{ counts: countRows(rows), proposed, sums, plan: planOf(db, state, rows) },
    lapsed: state.decisions.length - rows.filter(({ isDecided }) => isDecided).length,
    newTags: newTags(db, rows),
    balances: readBalances(db, state),
    balancesLeftOut: state.balancesLeftOut ?? [],
    reusedIds: rows.filter(
      ({ action, proposal, verdict }) =>
        action === 'skip' &&
        (verdict?.notes.includes('id_reused') ||
          (proposal === 'duplicate' && verdict?.notes.includes('other_currency'))),
    ).length,
    splitParts: rows.filter(
      ({ action, verdict }) => action === 'add' && verdict?.notes.includes('split_part'),
    ).length,
    rowsFarAhead: rows.filter(
      ({ action, notes }) => action !== 'skip' && notes.includes('far_ahead'),
    ).length,
    notedRows: rows.filter(({ notes }) => notes.length > 0).length,
  };
}

const readBalances = (db: Db, { balances }: PreviewState): Omit<ImportBalance, 'ledger'>[] =>
  balances.map(({ accountId, date, balance }) => ({
    ...{ accountId, date, balance, kept: ownerBalance(db, accountId, date) },
  }));

/** The rows and parts that get the category of the file or of a rule when all is saved. */
export function categorised(db: Db, rows: ReviewedRow[]): (DraftRow | DraftPart)[] {
  const matched = rows.flatMap(({ action, verdict }) =>
    action === 'match' && verdict?.existing ? verdict.existing.id : [],
  );
  const isFree = and(isNull(transactions.categoryId), inIds(transactions.id, matched));
  const free = new Set(
    db
      .select()
      .from(transactions)
      .where(isFree)
      .all()
      .flatMap(({ id, manualFields }) => (manualFields.includes('category') ? [] : id)),
  );
  return rows.flatMap(({ row, action, proposal, verdict }) => {
    const existing = verdict?.existing;
    if (action === 'match') {
      const takesIt = existing && free.has(existing.id) && !existing.hasParts && !existing.isLinked;
      return takesIt ? row : [];
    }
    // One that is brought back stays as it was.
    return action === 'add' && !isRestored(proposal, verdict) ? [row, ...(row.parts ?? [])] : [];
  });
}

/** Tags that are to be added: rows that are saved name them, and there are none yet. Each once. */
export function newTags(db: Db, rows: ReviewedRow[]): string[] {
  const matched = rows.flatMap(({ action, verdict }) =>
    action === 'match' && verdict?.existing ? verdict.existing.id : [],
  );
  // What the owner did with the tags of a transaction stays as it is, and so does a split.
  const closed = new Set(
    db
      .select()
      .from(transactions)
      .where(inIds(transactions.id, matched))
      .all()
      .flatMap(({ id, manualFields }) => (manualFields.includes('tags') ? id : [])),
  );
  const takesTags = ({ action, verdict }: ReviewedRow) => {
    if (action !== 'match') return action === 'add';
    return !!verdict?.existing && !verdict.existing.hasParts && !closed.has(verdict.existing.id);
  };
  const known = new Set(byNameKey(db.select().from(tags).all()).keys());
  return rows
    .filter(takesTags)
    .flatMap(({ row, action }) => [
      ...row.tags,
      // Only a new transaction gets the parts.
      ...(action === 'add' ? (row.parts ?? []).flatMap((part) => part.tags) : []),
    ])
    .filter((name) => !known.has(nameKey(name)) && known.add(nameKey(name)));
}

/** Whether the owner said what the account held at the end of that day. */
export const ownerBalance = (db: Db, accountId: string, date: string): boolean =>
  db
    .select()
    .from(anchors)
    .where(and(eq(anchors.accountId, accountId), eq(anchors.date, date)))
    .orderBy(desc(anchors.date))
    .all()
    .some(({ source }) => source === 'opening' || source === 'manual');

export function viewRow(
  { row, verdict, proposal, actions, action, notes }: ReviewedRow,
  tagNames: Map<string, string>,
): ImportRow {
  const { line, accountId, date, amount, description, pending, problem, newCategory, draft } = row;
  const existing = verdict?.existing;
  return {
    ...{ line, accountId, date, amount, description, pending, problem, newCategory },
    ...{ proposal, actions, action, rowNotes: notes },
    payeeName: draft?.payeeName ?? null,
    categoryId: draft?.categoryId ?? null,
    tags: [...row.tags, ...(draft?.tagIds ?? []).flatMap((id) => tagNames.get(id) ?? [])],
    notes: draft?.notes ?? null,
    parts: row.parts?.length ?? 0,
    existing: existing
      ? {
          id: existing.id,
          date: existing.date,
          amount: existing.amount,
          payeeName: existing.payeeName,
          pending: existing.pending,
          byHand: existing.byHand,
          inOtherCurrency: !!verdict?.inOtherCurrency,
        }
      : null,
  };
}
