import { eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { payeeAliases, payees } from '../../../db/schema/index.ts';
import { nameKey } from '../../../shared/names.ts';
import { conditionsLike, type RuleOffer } from '../../../shared/rule-offer.ts';
import {
  type KnownRecords,
  matchText,
  mostRules,
  prepareRules,
  type RuleActions,
  type RuleConditions,
  type RuleItem,
  type RuleRow,
  runRules,
  type StoredRule,
  textsOf,
} from '../../../shared/rules.ts';
import type { DraftTransaction } from '../../lib/hooks.ts';
import { readRows, runOnDrafts } from './run.ts';
import { listRules, readKnown } from './service.ts';

/* What rule to offer after the owner gave a transaction another category. */

/** All that an offer has to be right about. */
interface Case {
  db: Db;
  known: KnownRecords;
  /** The next one like the transaction, before any rule has seen it. */
  next: RuleRow & { date: string };
  /** The payees an import can give it before the rules run. An entry by hand has just its own. */
  names: (string | null)[];
  categoryId: string;
}

/**
 * The rule that gives what is like the transaction its category from now on, or null when the rules
 * do that already. It is only offered once it was tried: the rules run with it, as on an import or
 * on an entry by hand, over the same text with each payee it can come with.
 *
 * A rule there is only gets another category, and only when nothing else about it can surprise: it is
 * on, looks for a text alone, does not stop others and does no more than the owner is told. Otherwise
 * there is a new rule above all others, for the bank's text, or for the payee where there is none.
 */
export async function planOffer(
  db: Db,
  { transactionId, categoryId }: { transactionId: string; categoryId: string },
): Promise<RuleOffer | null> {
  const [row] = readRows(db, [transactionId]);
  if (!row?.payeeName || row.isLinked) return null;
  const { accountId, amount, date, originalDescription, payeeName, isManual } = row;
  const known = readKnown(db);
  const rules = listRules(db);
  const next = {
    ...{ accountId, amount, date, originalDescription, payeeName, isManual, isLinked: false },
    ...{ categoryId: null, tagIds: [], notes: null, reviewed: false, manualFields: [] },
    ...{ excludeFromPlan: false, excludeFromReports: false, derivedExclusions: [] },
    isDraft: !isManual,
  };
  const text = originalDescription?.trim() ? originalDescription : null;
  // An import that has no text for it has no name for it either: the owner gave it the payee.
  const unread = isManual ? [payeeName] : [payeeName, null];
  const names = text === null ? unread : possibleNames(db, text, payeeName, rules);
  const about: Case = { db, known, next, names, categoryId };
  if (await isRight(about, rules)) return null;

  const conditions = conditionsLike(row);
  const naming = text === null ? undefined : findNaming(about, rules, text);
  const same = rules.filter((rule) =>
    text === null ? isForPayee(rule, payeeName, db) : isSame(rule.conditions, conditions),
  );
  for (const rule of [naming, ...same]) {
    const givesPayee = rule !== undefined && rule === naming;
    if (!rule || !isPlain(rule, givesPayee ? ['categoryId', 'payeeName'] : ['categoryId']))
      continue;
    const actions = { ...rule.actions, categoryId };
    const changed = rules.map((other) => (other === rule ? { ...rule, actions } : other));
    if (isRightForAny(about, changed) && (await isRight(about, changed))) {
      const imported = { ...about, next: { ...next, isManual: false, isDraft: true } };
      const filesImports =
        isManual && isRightForAny(imported, changed) && (await isRight(imported, changed));
      return { kind: 'change', rule, actions, givesPayee, filesImports };
    }
  }

  const added = { conditions, actions: { categoryId }, applyToManual: isManual };
  const trial = { ...added, id: 'new', enabled: true, stopProcessing: false };
  if (rules.length < mostRules && (await isRight(about, [trial, ...rules]))) {
    return { kind: 'add', rule: { ...added, place: 'first' }, over: findOverruled(about, rules) };
  }
  return { kind: 'form' };
}

type Rule = StoredRule & Pick<RuleItem, 'enabled'>;

/** Whether these rules give the next one the category, whatever payee it comes with. */
async function isRight({ db, known, next, names, categoryId }: Case, rules: Rule[]) {
  const book = prepareRules(
    rules.filter(({ enabled }) => enabled),
    known,
  );
  if (next.isManual) return runRules(book, next)?.changes.categoryId === categoryId;
  const { accountId, amount, date, originalDescription } = next;
  const drafts = names.map(
    (payeeName): DraftTransaction => ({
      ...{ accountId, amount, date, originalDescription, payeeName, status: 'cleared', tagIds: [] },
    }),
  );
  await runOnDrafts(db, drafts, [], book);
  return drafts.every((draft) => draft.categoryId === categoryId);
}

/**
 * The same for any amount and in any account. A rule that looks at those may or may not find the next
 * one, so none before the one that surely decides may give another category or stop the rules.
 */
function isRightForAny({ known, next, names, categoryId }: Case, rules: Rule[]): boolean {
  return names.every((payeeName) => {
    const row = { ...next, payeeName };
    const texts = textsOf(row, { done: 0 });
    for (const rule of rules.filter(({ enabled }) => enabled)) {
      const { payee, accountIds, amount } = (rule.conditions ?? {}) as RuleConditions;
      const conditions = { payee, accountIds: [next.accountId] };
      const [ready] = prepareRules([{ ...rule, conditions }], known).rules;
      // An import has a bank text, and nothing is known of it when the entry was by hand.
      const isNewText = !next.isManual && !next.originalDescription && payee?.field === 'original';
      const isUnsure = isNewText || canFitNewName(next, payee);
      if (!ready || (!isUnsure && !ready.matches(row, texts, { done: 0 }))) continue;
      const given = ready.actions.categoryId;
      if (given) {
        if (given !== categoryId) return false;
        if (!accountIds && !amount && !isUnsure) return true;
      } else if (ready.stops) return false;
    }
    return false;
  });
}

/**
 * The rules for some amounts or accounts that gave such a one another category, or none by stopping
 * the others, and will not once there is a rule above them. The owner made them for that, so the
 * offer names them.
 */
function findOverruled({ known, next, names, categoryId }: Case, rules: RuleItem[]) {
  const over = new Map<RuleItem, { isUnsure: boolean }>();
  for (const payeeName of names) {
    const row = { ...next, payeeName };
    const texts = textsOf(row, { done: 0 });
    for (const rule of rules.filter(({ enabled }) => enabled)) {
      const { payee, accountIds, amount } = rule.conditions ?? {};
      const conditions = { payee, accountIds: [next.accountId] };
      const [ready] = prepareRules([{ ...rule, conditions }], known).rules;
      if (!ready) continue;
      const isFound = ready.matches(row, texts, { done: 0 });
      if (!isFound && !canFitNewName(next, payee)) continue;
      const given = ready.actions.categoryId;
      const decides = given ? given !== categoryId : ready.stops;
      if (accountIds || amount) {
        if (decides && (isFound || !over.has(rule))) over.set(rule, { isUnsure: !isFound });
      } else if (isFound && (given || ready.stops)) break;
    }
  }
  return rules.flatMap((rule) => {
    const { name, actions } = rule;
    const how = over.get(rule);
    return how ? [{ name, actions, ...how }] : [];
  });
}

/** A pattern can fit a name that the import makes of the text, and that nobody knows yet. */
const canFitNewName = ({ isManual }: Case['next'], payee: RuleConditions['payee']) =>
  !isManual && payee?.field === 'payee' && payee.match === 'regex';

/**
 * The payees an import can give this text. It takes the name from the text, without what the bank
 * puts around it, or that of a payee it finds with it. So a name that is somewhere in the text may
 * be the one, whether it is a payee by now or only in a rule.
 */
function possibleNames(db: Db, text: string, payeeName: string, rules: RuleItem[]) {
  const key = nameKey(text.replaceAll(/\s+/g, ' '));
  const found = db
    .select()
    .from(payees)
    .all()
    .filter((payee) => key.includes(payee.nameKey));
  const called = new Map(
    db
      .select({ pattern: payeeAliases.pattern, name: payees.name, payeeId: payees.id })
      .from(payeeAliases)
      .innerJoin(payees, eq(payees.id, payeeAliases.payeeId))
      .all()
      .filter(({ pattern }) => key.includes(nameKey(pattern)))
      .map(({ payeeId, name }) => [payeeId, name]),
  );
  const wanted = rules.flatMap(({ conditions }) =>
    conditions?.payee?.field === 'payee' && conditions.payee.match !== 'regex'
      ? conditions.payee.groups.map((words) => words.join(' '))
      : [],
  );
  return [
    ...new Set([
      ...[text, payeeName, null, ...found.map(({ name }) => name), ...called.values()],
      ...wanted.filter((name) => matchText(text).includes(matchText(name))),
    ]),
  ];
}

/** The rule that gives this text the payee that the transaction has. */
function findNaming({ known, next }: Case, rules: RuleItem[], text: string) {
  const book = prepareRules(
    rules.filter(({ enabled }) => enabled),
    known,
  );
  const outcome = runRules(book, { ...next, payeeName: text });
  const isIts = matchText(outcome?.set.payeeName ?? '') === matchText(next.payeeName ?? '');
  return isIts ? rules.find(({ id }) => id === outcome?.by.payee) : undefined;
}

/** Whether a rule is on, looks for a text alone, and does no more than these things. */
function isPlain(rule: RuleItem, allowed: (keyof RuleActions)[]): boolean {
  const { enabled, stopProcessing, conditions, actions } = rule;
  const does = Object.entries(actions ?? {}).filter(([, value]) =>
    Array.isArray(value) ? value.length > 0 : value !== undefined,
  );
  return (
    enabled &&
    !stopProcessing &&
    !!hasOnlyText(conditions) &&
    // A pattern can take so long that a large import leaves the rule out.
    conditions?.payee?.match !== 'regex' &&
    does.every(([key]) => allowed.includes(key as keyof RuleActions))
  );
}

const hasOnlyText = (conditions: RuleConditions | null) =>
  conditions?.accountIds || conditions?.amount ? undefined : conditions?.payee;

/**
 * Whether this payee, with nothing else, is what the rule looks for. After a rename or a merge the
 * rule has the old name too, which is no other payee by now.
 */
function isForPayee({ conditions }: RuleItem, name: string, db: Db) {
  const payee = hasOnlyText(conditions);
  if (payee?.field !== 'payee' || payee.match !== 'exact') return false;
  const names = new Set(payee.groups.map(([text = '']) => matchText(text)));
  if (!names.delete(matchText(name))) return false;
  if (names.size === 0) return true;
  const others = db.select({ name: payees.name }).from(payees).all();
  return !others.some((other) => names.has(matchText(other.name)));
}

const isSame = (one: RuleConditions | null, other: RuleConditions) => {
  const folded = (conditions: RuleConditions | null) => {
    const { field, match, groups = [] } = hasOnlyText(conditions) ?? {};
    return JSON.stringify([field, match, groups.map((group) => group.map(matchText))]);
  };
  return !!hasOnlyText(one) && folded(one) === folded(other);
};
