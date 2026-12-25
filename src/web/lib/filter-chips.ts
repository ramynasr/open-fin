import type { Filter } from '@/shared/filters';
import { formatMoney } from '@/shared/money';
import { nameKey } from '@/shared/names';
import type { CategoryRef, Reference } from '@/shared/reference';
import { categoriesAbove } from './category-path';
import { describeRange } from './date-text';
import { kindLabels } from './kind-labels';

/**
 * The type of filter each field belongs to, in the order they are shown. A field that is missing
 * here is a type error. `exclude` belongs to several, see `excludeNames`.
 */
const typeOf = {
  text: 'text',
  accountIds: 'account',
  categoryIds: 'category',
  ownCategoryIds: 'category',
  uncategorised: 'category',
  tagIds: 'tag',
  untagged: 'tag',
  payeeIds: 'payee',
  noPayee: 'payee',
  dates: 'date',
  minAmount: 'amount',
  maxAmount: 'amount',
  direction: 'direction',
  kinds: 'kind',
  status: 'status',
  reviewed: 'reviewed',
  flagged: 'flagged',
  countsAs: 'counted',
  inReports: 'reports',
} as const satisfies Record<Exclude<keyof Filter, 'exclude'>, string>;

type Field = keyof typeof typeOf;
export type FilterType = (typeof typeOf)[Field];
/** Every type, also those that only make sense in a list of transactions. */
export const allFilterTypes: readonly FilterType[] = [...new Set(Object.values(typeOf))];
/** What a page about totals sorts out by itself: which lines count, and as what. */
const listTypes: readonly FilterType[] = ['direction', 'counted', 'reports'];
export const filterTypes = allFilterTypes.filter((type) => !listTypes.includes(type));

/** What the types that can be turned around are called in `Filter.exclude`. */
export const excludeNames = {
  account: 'accounts',
  category: 'categories',
  tag: 'tags',
  payee: 'payees',
} as const;

/** Turns one list of ids around, or back: everything but these. */
export function setExcluded(
  { exclude = [], ...filter }: Filter,
  name: NonNullable<Filter['exclude']>[number],
  isExcluded: boolean,
): Filter {
  const names = exclude.filter((other) => other !== name);
  if (isExcluded) names.push(name);
  return names.length > 0 ? { ...filter, exclude: names } : filter;
}

/** The filter without one of its parts. */
export function withoutFilter(filter: Filter, type: FilterType): Filter {
  const rest =
    type in excludeNames
      ? setExcluded(filter, excludeNames[type as keyof typeof excludeNames], false)
      : { ...filter };
  for (const field of Object.keys(typeOf) as Field[]) {
    if (typeOf[field] === type) delete rest[field];
  }
  return rest;
}

const plain = (amount: number) => formatMoney(amount, 'CAD').replace('$', '');

/** "a, b or c", cut short when there are many. */
function listOf(names: string[]): string {
  const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
  return shown.length < 2 ? shown.join() : `${shown.slice(0, -1).join(', ')} or ${shown.at(-1)}`;
}

/** The name of a category, after those above it when another category has the same name. */
function categoryName(id: string, categories: CategoryRef[]): string | undefined {
  const category = categories.find((other) => other.id === id);
  if (!category) return undefined;
  const key = nameKey(category.name);
  const isUnique = categories.every((other) => other === category || nameKey(other.name) !== key);
  if (isUnique) return category.name;
  const byId = new Map(categories.map((other) => [other.id, other]));
  return [...categoriesAbove(category, byId), category].map(({ name }) => name).join(' › ');
}

/** Names the categories a filter has without what is under them, which no picker shows. */
export const ownCategories = ({ ownCategoryIds = [] }: Filter, reference?: Reference): string[] =>
  ownCategoryIds.map(
    (id) => `${categoryName(id, reference?.categories ?? []) ?? 'Unknown'} itself`,
  );

/** Each active part of a filter in words. Records that are gone, or not loaded yet, are unknown. */
export function filterChips(
  filter: Filter,
  reference: Reference | undefined,
): { type: FilterType; label: string }[] {
  const picked = (
    type: keyof typeof excludeNames,
    ids: string[] = [],
    noneLabel?: string | false,
  ) => {
    const nameOf = (id: string) =>
      type === 'category'
        ? categoryName(id, reference?.categories ?? [])
        : reference?.[excludeNames[type]].find((record) => record.id === id)?.name;
    const names = ids.map((id) => nameOf(id) ?? 'Unknown');
    if (type === 'category') names.push(...ownCategories(filter, reference));
    if (noneLabel) names.push(noneLabel);
    const isExcluded = filter.exclude?.includes(excludeNames[type]);
    return names.length > 0 && `${isExcluded ? 'all except ' : ''}${listOf(names)}`;
  };
  const {
    text,
    dates,
    minAmount: min,
    maxAmount: max,
    kinds,
    status,
    reviewed,
    flagged,
    countsAs,
    inReports,
    direction,
  } = filter;

  const texts: Record<FilterType, string | false | undefined> = {
    text: text?.trim() && `Text: “${text.trim()}”`,
    account: prefixed('Account', picked('account', filter.accountIds)),
    category: prefixed(
      'Category',
      picked('category', filter.categoryIds, filter.uncategorised && 'Uncategorised'),
    ),
    tag: prefixed('Tag', picked('tag', filter.tagIds, filter.untagged && 'Untagged')),
    payee: prefixed('Payee', picked('payee', filter.payeeIds, filter.noPayee && 'No payee')),
    date: dates && `Date: ${describeRange(dates)}`,
    amount: prefixed(
      'Amount',
      min === undefined
        ? max !== undefined && `up to ${plain(max)}`
        : max === undefined
          ? `${plain(min)} or more`
          : `${plain(min)} to ${plain(max)}`,
    ),
    direction: direction && (direction === 'in' ? 'Money in' : 'Money out'),
    kind: prefixed('Kind', !!kinds?.length && listOf(kinds.map((kind) => kindLabels[kind]))),
    status: status && `Status: ${status === 'pending' ? 'Pending' : 'Cleared'}`,
    reviewed: reviewed === undefined ? undefined : reviewed ? 'Reviewed' : 'Not reviewed',
    flagged: flagged === undefined ? undefined : flagged ? 'Flagged' : 'Not flagged',
    reports: inReports === undefined ? undefined : inReports ? 'In reports' : 'Left out of reports',
    counted: countsAs && `Counts as ${kindLabels[countsAs].toLowerCase()}`,
  };
  return allFilterTypes.flatMap((type) => {
    const label = texts[type];
    return label ? [{ type, label }] : [];
  });
}

const prefixed = (name: string, text: string | false) => text && `${name}: ${text}`;
