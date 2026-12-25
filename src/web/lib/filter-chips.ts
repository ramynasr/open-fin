import {
  type Filter,
  hasRecords,
  noRecords,
  type Picked,
  pickedIn,
  recordLists,
  withPicked,
} from '@/shared/filters';
import { formatMoney } from '@/shared/money';
import { nameKey } from '@/shared/names';
import type { CategoryRef, Reference } from '@/shared/reference';
import { hiddenAmount } from '@/web/components/money';
import { categoriesAbove } from './category-path';
import { describeRange } from './date-text';
import { kindLabels } from './kind-labels';

/**
 * The type of filter each field belongs to, in the order they are shown. A field that is missing
 * here is a type error. `exclude` and `except` belong to several, see `recordLists` in `src/shared/filters.ts`.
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
  hasFiles: 'files',
  countsAs: 'counted',
  inReports: 'reports',
} as const satisfies Record<Exclude<keyof Filter, 'exclude' | 'except'>, string>;

type Field = keyof typeof typeOf;
export type FilterType = (typeof typeOf)[Field];
/** Every type, also those that only make sense in a list of transactions. */
export const allFilterTypes: readonly FilterType[] = [...new Set(Object.values(typeOf))];
/** What a page about totals sorts out by itself: which lines count, and as what. */
const listTypes: readonly FilterType[] = ['direction', 'counted', 'reports'];
export const filterTypes = allFilterTypes.filter((type) => !listTypes.includes(type));

type RecordType = keyof typeof recordLists;
const isRecordType = (type: FilterType): type is RecordType => type in recordLists;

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
  const rest = isRecordType(type)
    ? withPicked(filter, recordLists[type], { wanted: noRecords, left: noRecords })
    : { ...filter };
  for (const field of Object.keys(typeOf) as Field[]) {
    if (typeOf[field] === type) delete rest[field];
  }
  return rest;
}

const plain = (amount: number, isHidden: boolean) =>
  isHidden ? hiddenAmount : formatMoney(amount, 'CAD').replace('$', '');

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

const noneLabels = { account: '', category: 'Uncategorised', tag: 'Untagged', payee: 'No payee' };

/** Records that are gone, or not loaded yet, are unknown. */
function namesOf(
  type: RecordType,
  { ids, own, none }: Picked,
  reference: Reference | undefined,
): string[] {
  const nameOf = (id: string) =>
    (type === 'category'
      ? categoryName(id, reference?.categories ?? [])
      : reference?.[recordLists[type]].find((record) => record.id === id)?.name) ?? 'Unknown';
  return [
    ...ids.map(nameOf),
    ...own.map((id) => `${nameOf(id)} itself`),
    ...(none ? [noneLabels[type]] : []),
  ];
}

/** The records in a filter that a picker does not show, each with the filter without them. */
export function unpickedParts(
  filter: Filter,
  type: FilterType,
  reference: Reference | undefined,
): { label: string; without: Filter }[] {
  if (!isRecordType(type)) return [];
  const list = recordLists[type];
  const { except = {}, ...rest } = filter;
  const { wanted: left } = pickedIn(except, list);
  const kept = withPicked(except, list, { wanted: noRecords, left: noRecords });
  const own = type === 'category' ? (filter.ownCategoryIds ?? []) : [];
  const say = (start: string, records: Picked, without: Filter) =>
    hasRecords(records)
      ? [{ label: `${start} ${namesOf(type, records, reference).join(', ')}`, without }]
      : [];
  return [
    ...say('Also', { ...noRecords, own }, { ...filter, ownCategoryIds: undefined }),
    ...say('But not', left, Object.keys(kept).length > 0 ? { ...rest, except: kept } : rest),
  ];
}

/** Each active part of a filter in words, with the amounts masked if they are hidden. */
export function filterChips(
  filter: Filter,
  reference: Reference | undefined,
  isHidden = false,
): { type: FilterType; label: string }[] {
  const picked = (type: RecordType) => {
    const { wanted, left } = pickedIn(filter, recordLists[type]);
    const [names, others] = [wanted, left].map((records) =>
      listOf(namesOf(type, records, reference)),
    );
    return names ? names + (others ? `, but not ${others}` : '') : others && `all except ${others}`;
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
    hasFiles,
    countsAs,
    inReports,
    direction,
  } = filter;

  const texts: Record<FilterType, string | false | undefined> = {
    text: text?.trim() && `Text: “${text.trim()}”`,
    account: prefixed('Account', picked('account')),
    category: prefixed('Category', picked('category')),
    tag: prefixed('Tag', picked('tag')),
    payee: prefixed('Payee', picked('payee')),
    date: dates && `Date: ${describeRange(dates)}`,
    amount: prefixed(
      'Amount',
      min === undefined
        ? max !== undefined && `up to ${plain(max, isHidden)}`
        : max === undefined
          ? `${plain(min, isHidden)} or more`
          : `${plain(min, isHidden)} to ${plain(max, isHidden)}`,
    ),
    direction: direction && (direction === 'in' ? 'Money in' : 'Money out'),
    kind: prefixed('Kind', !!kinds?.length && listOf(kinds.map((kind) => kindLabels[kind]))),
    status: status && `Status: ${status === 'pending' ? 'Pending' : 'Cleared'}`,
    reviewed: reviewed === undefined ? undefined : reviewed ? 'Reviewed' : 'Not reviewed',
    flagged: flagged === undefined ? undefined : flagged ? 'Flagged' : 'Not flagged',
    files: hasFiles === undefined ? undefined : hasFiles ? 'With files' : 'Without files',
    reports: inReports === undefined ? undefined : inReports ? 'In reports' : 'Left out of reports',
    counted: countsAs && `Counts as ${kindLabels[countsAs].toLowerCase()}`,
  };
  return allFilterTypes.flatMap((type) => {
    const label = texts[type];
    return label ? [{ type, label }] : [];
  });
}

const prefixed = (name: string, text: string | false | undefined) => text && `${name}: ${text}`;
