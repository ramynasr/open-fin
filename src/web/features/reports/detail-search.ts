import { useNavigate, useRouter } from '@tanstack/react-router';
import type { MouseEvent } from 'react';
import { type DateRangeSpec, monthKey } from '@/shared/dates';
import {
  type DetailGrouping,
  type DetailType,
  detailGroupings,
  detailTypes,
  fixedType,
  isDetailKey,
} from '@/shared/detail';
import {
  type Filter,
  filterFromParams,
  filterSearch,
  filterToParams,
  none,
  ownPrefix,
} from '@/shared/filters';
import { currencies } from '@/shared/money';
import type { CategoryRef, Reference } from '@/shared/reference';
import { type Drill, ownName, type ReportConfig, registerFilter } from '@/shared/reports';
import { focusPage } from '@/web/features/accounts/use-kept-focus';
import type { SwatchKey } from '@/web/lib/chart-colors';
import { ownSearch, searchParams } from '@/web/lib/search-params';

/** The pages a detail is opened from, with their search params. Nothing outside the app. */
const origin = /^(\/spending|\/reports(?:\/summary)?)\/?(\?[^#]*)?$/;

const ownParams = ownSearch({
  /** Counts only where the category does not say which it is. */
  type: detailTypes,
  excluded: ['show'],
  /** Where the detail was opened from, for the way back. */
  back: (text) => origin.test(text),
  // The bar whose lines are open beside the page.
  currency: currencies,
  month: (text) => monthKey.safeParse(text).success,
});

export const detailSearch = (search: Record<string, unknown>) => ({
  ...filterSearch(search),
  ...ownParams(search),
});
export type DetailSearch = ReturnType<typeof detailSearch>;

/** The last twelve full months and the one in progress. */
export const usualDates: DateRangeSpec = { kind: 'recent', count: 13, unit: 'month' };

/** What the search params ask for, with the defaults filled in. */
export function readDetailSearch(search: DetailSearch) {
  const { type = 'spending', excluded, back, currency, month } = search;
  const filter: Filter & { dates: DateRangeSpec } = {
    dates: usualDates,
    ...filterFromParams(search),
  };
  return { type, excluded, back, filter, open: currency && month ? { currency, month } : null };
}

/** A category, payee or tag, or the lines without one. */
export interface DetailItem {
  by: DetailGrouping;
  key: string;
  name: string;
  color: SwatchKey;
  /** The category above it. */
  parent?: CategoryRef;
  /** Set for a category that can only be this. */
  type?: DetailType;
}

const withoutOne = { category: 'Uncategorised', payee: 'No payee', tag: 'Untagged' } as const;

/** What the address of a detail names. Null when there is no such thing, or not any more. */
export function findItem(
  by: string,
  key: string,
  { categories, payees, tags }: Reference,
): DetailItem | null {
  const grouping = detailGroupings.find((name) => name === by);
  if (!grouping || !isDetailKey(grouping, key)) return null;
  const about = { by: grouping, key };
  if (key === none) return { ...about, name: withoutOne[grouping], color: 'blue' };
  if (grouping === 'payee') {
    const payee = payees.find(({ id }) => id === key);
    return payee ? { ...about, name: payee.name, color: 'blue' } : null;
  }
  if (grouping === 'tag') {
    const tag = tags.find(({ id }) => id === key);
    return tag ? { ...about, name: tag.name, color: tag.colour ?? 'blue' } : null;
  }
  const category = categories.find(({ id }) => id === key.replace(ownPrefix, ''));
  if (!category) return null;
  const { name, colour, parentId } = category;
  const look = { ...about, color: colour ?? 'blue', type: fixedType(category.kind) } as const;
  if (key.startsWith(ownPrefix)) return { ...look, name: ownName(name), parent: category };
  return { ...look, name, parent: categories.find(({ id }) => id === parentId) };
}

export interface DetailTarget {
  by: DetailGrouping;
  key: string;
  type: DetailType;
  /** With the dates to look at. */
  filter: Filter;
  excluded?: 'show';
  back?: string;
}

/** The address of a detail, for a `Link` or `navigate`. */
export const detailLink = ({ by, key, type, filter, excluded, back }: DetailTarget) => ({
  to: '/reports/$by/$key' as const,
  params: { by, key },
  search: { ...filterToParams(filter), type, excluded, back },
});

/** The report that a detail is a part of, over the same dates and with the same filter. */
export const wholeReport = ({ by, type, filter, excluded }: DetailTarget) => ({
  to: '/reports' as const,
  search: { ...filterToParams(filter), type, by, excluded },
});

/** Opens a detail from the page in view, which its way back then leads to. */
export function useOpenDetail() {
  const navigate = useNavigate();
  const router = useRouter();
  return ({ back = router.state.location.href, ...target }: DetailTarget) =>
    // What was pressed is gone with its page, so the keyboard goes on from the top of the new one.
    void navigate(detailLink({ ...target, back })).then(focusPage);
}

/** Goes back to where a detail was opened from. For the `onClick` of the `Link` that leads there. */
export function useGoBack() {
  const navigate = useNavigate();
  return (event: MouseEvent, { to, search }: Pick<LinkBack, 'to' | 'search'>) => {
    // A new tab or window is for the browser to open.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    // The link is gone with its page, so the keyboard goes on from the top of the other one.
    void navigate({ to, search }).then(focusPage);
  };
}
type LinkBack = NonNullable<ReturnType<typeof backLink>>;

const backLabels = {
  '/spending': 'Back to Spending',
  '/reports': 'Back to the report',
  '/reports/summary': 'Back to the summary',
} as const;
type Origin = keyof typeof backLabels;

/** Where a detail was opened from, for a `Link`. */
export function backLink(back: string | undefined) {
  const [, path, search = ''] = origin.exec(back ?? '') ?? [];
  if (!path) return null;
  return {
    label: backLabels[path as Origin],
    to: path as Origin,
    // Each page reads its own.
    search: searchParams.parseSearch(search) as never,
  };
}

/** The key of the one group that a figure is all of. Null for a part of one, or for others. */
export function wholeGroup({ period, part, group }: Drill): string | null {
  const [key, ...others] = group?.keys ?? [];
  return key && others.length === 0 && !group?.except && !period && !part ? key : null;
}

/** The filter that keeps only the lines of a detail. Null when a filter cannot say that. */
export function narrowTo(
  filter: Filter,
  config: ReportConfig,
  key: string,
  { categories }: Reference,
): Filter | null {
  const found = registerFilter({
    filter,
    config,
    drill: { currency: 'CAD', group: { keys: [key] } },
    // Neither the kinds nor the currency are what this asks about.
    kinds: [config.type === 'income' ? 'income' : 'expense'],
    accounts: [],
    categories,
  });
  if (!found?.isExact) return null;
  // The page says by itself what counts there. A condition of the owner's own stays.
  const { kinds, countsAs, inReports, direction } = filter;
  return { ...found.filter, kinds, countsAs, inReports, direction };
}
