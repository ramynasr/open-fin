import {
  type KnownRecords,
  matchText,
  prepareRules,
  type RuleConditions,
  type RuleCreate,
  type RuleItem,
  type RuleRow,
  type RuleUpdate,
  runRules,
  textsOf,
} from './rules.ts';
import type { Work } from './text-pattern.ts';
import type { Transaction } from './transactions.ts';

/* What rule to offer after the owner gave a transaction another category. */

type Texts = Pick<Transaction, 'originalDescription' | 'payeeName'>;

const longestWords = 200;
const mostWords = 6;
/** Fewer letters than these are found in the middle of too many other texts. */
const fewestLetters = 4;

/**
 * What finds others like this transaction: the words of its bank text, or its payee without one. A
 * word with a number in it is mostly that of the shop, the terminal or the payment, so it is left
 * out, but not the first one, which can be the name.
 */
export function conditionsLike({ originalDescription, payeeName }: Texts): RuleConditions {
  const text = originalDescription?.trim();
  if (!text) return onlyPayee(payeeName ?? '');
  const words = text
    .split(/[\s"]+/)
    .filter((word) => word !== '' && word.length <= longestWords)
    .filter((word, index) => !/\d/.test(word) || (index === 0 && /\p{L}/u.test(word)))
    .slice(0, mostWords);
  if (words.join('').replaceAll(/[^\p{L}\d]/gu, '').length >= fewestLetters) {
    return { payee: { field: 'original', match: 'contains', groups: [words] } };
  }
  const match = text.length > longestWords ? 'starts_with' : 'exact';
  return { payee: { field: 'original', match, groups: [[text.slice(0, longestWords)]] } };
}

const onlyPayee = (name: string): RuleConditions => ({
  payee: { field: 'payee', match: 'exact', groups: [[name]] },
});

export interface RuleOffer {
  /** `payee`: this rule gives the payee its name. `like`: it finds what is like the transaction. */
  kind: 'payee' | 'like';
  /** What the rule looks for. */
  conditions: RuleConditions;
  /** The rule to change, or none to add one with `create`. */
  rule?: RuleItem;
  update: RuleUpdate;
  /** Whether that rule goes above all others, because one of those decides otherwise. */
  goesFirst: boolean;
  create: Pick<RuleCreate, 'conditions' | 'actions' | 'applyToManual' | 'place'>;
}

/**
 * The rule that gives what is like `saved` its category from now on, or null when the rules do so
 * already. Rules see a row as the bank sends it, so they do not find it by the payee that another
 * rule gives it. When a rule does give it this payee, that rule gets the category. Otherwise there is
 * one rule for each text or payee, and offering it again changes its category.
 *
 * `payeeNames` are all there are: a rule can also have the former name of a payee.
 */
export function planOffer(
  saved: Transaction,
  rules: RuleItem[],
  known: KnownRecords,
  payeeNames: string[],
): RuleOffer | null {
  const { accountId, amount, originalDescription } = saved;
  const categoryId = saved.categoryId ?? '';
  const name = saved.payeeName ?? '';
  const isManual = !originalDescription?.trim();
  const isNamedSo = isManual || matchText(originalDescription ?? '') === matchText(name);
  /** The next one like it, as it comes in. */
  const next: RuleRow = {
    ...{ accountId, amount, originalDescription, categoryId: null, tagIds: [], notes: null },
    payeeName: isNamedSo ? name : originalDescription,
    ...{ reviewed: false, excludeFromPlan: false, excludeFromReports: false },
    ...{ derivedExclusions: [], manualFields: [], isManual, isLinked: false, isDraft: !isManual },
  };
  const bookOf = (rules: RuleItem[]) =>
    prepareRules(
      rules.filter(({ enabled }) => enabled),
      known,
    );
  const areRight = (rules: RuleItem[]) =>
    runRules(bookOf(rules), next)?.changes.categoryId === categoryId;
  if (areRight(rules)) return null;

  const withCategory = (rule: RuleItem) => ({ ...rule.actions, categoryId });
  const conditions = isNamedSo ? onlyPayee(name) : conditionsLike(saved);
  const create = {
    ...{ conditions, actions: { categoryId }, applyToManual: isManual },
    place: 'first' as const,
  };

  const naming = isManual ? otherNaming(rules, name, categoryId) : findNaming(rules, bookOf, next);
  if (naming && matchText(naming.actions?.payeeName ?? '') === matchText(name)) {
    const actions = withCategory(naming);
    const changed = rules.map((rule) => (rule === naming ? { ...rule, actions } : rule));
    // Not when a rule above it has another category for this one.
    if (isManual || areRight(changed)) {
      return {
        kind: 'payee',
        conditions,
        rule: naming,
        update: { actions },
        goesFirst: false,
        create,
      };
    }
  }

  const rule = rules.find((rule) =>
    isNamedSo ? isForPayee(rule, name, payeeNames) : isSame(rule.conditions, conditions),
  );
  const update = rule && {
    actions: withCategory(rule),
    applyToManual: rule.applyToManual || isManual,
    enabled: true,
  };
  return { kind: 'like', conditions, rule, update: update ?? {}, goesFirst: true, create };
}

/** The rule that decides on the payee of this row. */
function findNaming(
  rules: RuleItem[],
  bookOf: (rules: RuleItem[]) => ReturnType<typeof prepareRules>,
  row: RuleRow,
) {
  const work: Work = { done: 0 };
  const texts = textsOf(row, work);
  for (const { id, stops, actions, matches } of bookOf(rules).rules) {
    if (!matches(row, texts, work)) continue;
    if (actions.payeeName) return rules.find((rule) => rule.id === id);
    if (stops) return;
  }
  return;
}

/** A rule that gives this payee to what a bank reports, and another category or none. */
const otherNaming = (rules: RuleItem[], name: string, categoryId: string) =>
  rules.find(
    ({ enabled, actions }) =>
      enabled &&
      matchText(actions?.payeeName ?? '') === matchText(name) &&
      actions?.categoryId !== categoryId,
  );

const hasOnlyText = (conditions: RuleConditions | null) =>
  conditions?.accountIds || conditions?.amount ? undefined : conditions?.payee;

/**
 * Whether this payee, with nothing else, is what the rule looks for. After a rename or a merge the
 * rule has the old name too, which is no other payee by now.
 */
function isForPayee({ conditions }: RuleItem, name: string, payeeNames: string[]) {
  const payee = hasOnlyText(conditions);
  if (payee?.field !== 'payee' || payee.match !== 'exact') return false;
  const names = new Set(payee.groups.map(([text = '']) => matchText(text)));
  if (!names.delete(matchText(name))) return false;
  return !payeeNames.some((payee) => names.has(matchText(payee)));
}

const isSame = (one: RuleConditions | null, other: RuleConditions) => {
  const folded = (conditions: RuleConditions | null) => {
    const { field, match, groups = [] } = hasOnlyText(conditions) ?? {};
    return JSON.stringify([field, match, groups.map((group) => group.map(matchText))]);
  };
  return !!hasOnlyText(one) && folded(one) === folded(other);
};
