import { type ExclusionField, exclusionFields } from '@/shared/lists';
import { defaultCurrency, formatMoney } from '@/shared/money';
import type { RuleActions, RuleConditions, RuleItem, RuleProblem } from '@/shared/rules';
import { hiddenAmount } from '@/web/components/money';
import type { Lookup } from '../transactions/lookup';

/* How the app words what a rule looks for and what it does. */

export const fieldLabels = { original: 'Bank text', payee: 'Payee' } as const;
export const matchLabels = {
  contains: 'contains',
  exact: 'is exactly',
  starts_with: 'starts with',
  regex: 'fits the pattern',
} as const;
export const sizeLabels = {
  equals: 'of exactly',
  between: 'between',
  greater: 'of more than',
  less: 'of less than',
} as const;
export const exclusionWords: Record<ExclusionField, { on: string; off: string }> = {
  excludeFromPlan: { on: 'Leave out of the plan', off: 'Count in the plan' },
  excludeFromReports: { on: 'Leave out of reports', off: 'Count in reports' },
};

/** Words are separated by spaces, and those in quotes belong together. */
export function splitWords(text: string): string[] {
  return [...text.matchAll(/"([^"]*)"?|[^\s"]+/g)].flatMap(
    ([word, quoted]) => (quoted ?? word).trim() || [],
  );
}
export const joinWords = (words: string[]): string =>
  words.map((word) => (/\s/.test(word) ? `"${word}"` : word)).join(' ');

/** Without a currency: a rule compares the size in that of each account. */
const size = (amount: number) =>
  formatMoney(amount, defaultCurrency, { sign: 'never' }).replaceAll(/[^\d.,]/g, '');

const eitherOf = new Intl.ListFormat('en-CA', { type: 'disjunction' });
const allOf = new Intl.ListFormat('en-CA', { type: 'conjunction' });

/** For example "Bank text contains “cafe” or “coffee”". One for each condition. */
function describeConditions(
  conditions: RuleConditions,
  { accounts }: Lookup,
  isHidden: boolean,
): string[] {
  const { payee, accountIds, amount } = conditions;
  const parts: string[] = [];
  if (payee) {
    const texts = payee.groups.map((group) => `“${group.join(' … ')}”`);
    parts.push(`${fieldLabels[payee.field]} ${matchLabels[payee.match]} ${eitherOf.format(texts)}`);
  }
  if (amount) {
    const { direction, compare } = amount;
    const money = direction === 'in' ? 'Money in' : 'Money out';
    if (!compare) parts.push(money);
    else {
      const { is, value, max } = compare;
      const shown = (amount: number) => (isHidden ? hiddenAmount : size(amount));
      const sizes = max === undefined ? shown(value) : `${shown(value)} and ${shown(max)}`;
      parts.push(`${money} ${sizeLabels[is]} ${sizes}`);
    }
  }
  if (accountIds) {
    const names = accountIds.map((id) => accounts.get(id)?.name ?? 'a deleted account');
    parts.push(`Account is ${eitherOf.format(names)}`);
  }
  return parts;
}

/** All of them in one sentence, such as "Bank text contains “cafe”, and money out". */
export const sayConditions = (
  conditions: RuleConditions,
  lookup: Lookup,
  isHidden: boolean,
): string =>
  describeConditions(conditions, lookup, isHidden)
    .map((part, index) => (index === 0 ? part : part.charAt(0).toLowerCase() + part.slice(1)))
    .join(', and ');

/** For example "Category: Groceries". One for each action. */
export function describeActions(
  actions: RuleActions & { notes?: string },
  { categories, tags }: Lookup,
): string[] {
  const { payeeName, payeeFromText, categoryId, addTagIds = [], reviewed } = actions;
  const note = actions.addNote ?? actions.notes;
  const tagNames = addTagIds.map((id) => tags.get(id)?.name ?? 'a deleted tag');
  return [
    payeeName && `Payee: ${payeeName}`,
    payeeFromText && 'Payee: from the rest of the text',
    categoryId && `Category: ${categories.get(categoryId)?.name ?? 'a deleted category'}`,
    tagNames.length > 0 && `Add ${tagNames.length > 1 ? 'tags' : 'tag'} ${allOf.format(tagNames)}`,
    note && `Note: ${note}`,
    ...exclusionFields.map((field) => {
      const value = actions[field];
      return value !== undefined && exclusionWords[field][value ? 'on' : 'off'];
    }),
    reviewed !== undefined && `Mark as ${reviewed ? '' : 'not '}reviewed`,
  ].filter((text) => typeof text === 'string');
}

/** The owner's name for a rule, or else what it does. */
export function ruleTitle(rule: Pick<RuleItem, 'name' | 'actions'>, lookup: Lookup): string {
  if (rule.name) return rule.name;
  const [first] = rule.actions ? describeActions(rule.actions, lookup) : [];
  return first ?? (rule.actions ? 'Stop here' : 'Unreadable rule');
}

/** What a search among the rules looks in: the name, the texts, and the records that the rule sets. */
export function searchTexts(
  { name, conditions, actions }: Pick<RuleItem, 'name' | 'conditions' | 'actions'>,
  { categories, tags }: Lookup,
): string[] {
  const { payeeName, categoryId, addTagIds = [] } = actions ?? {};
  return [
    name,
    ...(conditions?.payee?.groups ?? []).map((group) => group.join(' ')),
    payeeName,
    categoryId && categories.get(categoryId)?.name,
    ...addTagIds.map((id) => tags.get(id)?.name),
  ].filter((text) => typeof text === 'string');
}

export const problemTexts: Record<RuleProblem, string> = {
  unreadable: 'Open Fin cannot read this rule, so it does not run. Fill it in again or delete it.',
  account_gone: 'It names an account that was deleted, and finds nothing there.',
  category_gone: 'Its category was deleted, so it no longer sets one.',
  tag_gone: 'One of its tags was deleted.',
  no_action: 'It has nothing left to do.',
};
