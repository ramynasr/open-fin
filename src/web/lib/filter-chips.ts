import type { Filter } from '@/shared/filters';
import { formatMoney } from '@/shared/money';
import type { Reference } from '@/shared/reference';
import { describeRange } from './date-text';
import { kindLabels } from './kind-labels';

/** The parts of a filter, in the order they are shown, with the fields each one is made of. */
const fields = {
  text: ['text'],
  account: ['accountIds'],
  category: ['categoryIds', 'uncategorised'],
  tag: ['tagIds', 'untagged'],
  payee: ['payeeIds'],
  date: ['dates'],
  amount: ['minAmount', 'maxAmount'],
  kind: ['kinds'],
  status: ['status'],
  reviewed: ['reviewed'],
  flagged: ['flagged'],
} as const satisfies Record<string, readonly (keyof Filter)[]>;

export type FilterType = keyof typeof fields;
export const filterTypes = Object.keys(fields) as FilterType[];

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
  for (const field of fields[type]) delete rest[field];
  return rest;
}

const plain = (amount: number) => formatMoney(amount, 'CAD').replace('$', '');

/** "a, b or c", cut short when there are many. */
function listOf(names: string[]): string {
  const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
  return shown.length < 2 ? shown.join() : `${shown.slice(0, -1).join(', ')} or ${shown.at(-1)}`;
}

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
    const names = ids.map(
      (id) => reference?.[excludeNames[type]].find((record) => record.id === id)?.name ?? 'Unknown',
    );
    if (noneLabel) names.push(noneLabel);
    const isExcluded = filter.exclude?.includes(excludeNames[type]);
    return names.length > 0 && `${isExcluded ? 'all except ' : ''}${listOf(names)}`;
  };
  const { text, dates, minAmount: min, maxAmount: max, kinds, status, reviewed, flagged } = filter;

  const texts: Record<FilterType, string | false | undefined> = {
    text: text?.trim() && `Text: “${text.trim()}”`,
    account: prefixed('Account', picked('account', filter.accountIds)),
    category: prefixed(
      'Category',
      picked('category', filter.categoryIds, filter.uncategorised && 'Uncategorised'),
    ),
    tag: prefixed('Tag', picked('tag', filter.tagIds, filter.untagged && 'Untagged')),
    payee: prefixed('Payee', picked('payee', filter.payeeIds)),
    date: dates && `Date: ${describeRange(dates)}`,
    amount: prefixed(
      'Amount',
      min === undefined
        ? max !== undefined && `up to ${plain(max)}`
        : max === undefined
          ? `${plain(min)} or more`
          : `${plain(min)} to ${plain(max)}`,
    ),
    kind: prefixed('Kind', !!kinds?.length && listOf(kinds.map((kind) => kindLabels[kind]))),
    status: status && `Status: ${status === 'pending' ? 'Pending' : 'Cleared'}`,
    reviewed: reviewed === undefined ? undefined : reviewed ? 'Reviewed' : 'Not reviewed',
    flagged: flagged === undefined ? undefined : flagged ? 'Flagged' : 'Not flagged',
  };
  return filterTypes.flatMap((type) => {
    const label = texts[type];
    return label ? [{ type, label }] : [];
  });
}

const prefixed = (name: string, text: string | false) => text && `${name}: ${text}`;
