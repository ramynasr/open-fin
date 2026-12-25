import type { Reference } from '@/shared/reference';
import type { Tracker, TrackerFigures, TrackerProblem, TrackerSettings } from '@/shared/trackers';
import { comparedDates, missingText } from '@/web/features/spending/spending-search';

export const kindLabels = { category: 'Categories', payee: 'Payees', tag: 'Tags' } as const;
const nouns = {
  category: ['category', 'categories'],
  payee: ['payee', 'payees'],
  tag: ['tag', 'tags'],
} as const;

export const linesOf = (count: number) =>
  count === 1 ? '1 line' : `${count.toLocaleString('en-CA')} lines`;

const recordsOf = (reference: Reference, kind: TrackerSettings['kind']) =>
  ({ category: reference.categories, payee: reference.payees, tag: reference.tags })[kind];

/** The settings without the items and accounts that were deleted. */
export function existing(settings: TrackerSettings, reference: Reference): TrackerSettings {
  const items = new Set(recordsOf(reference, settings.kind).map(({ id }) => id));
  const accounts = new Set(reference.accounts.map(({ id }) => id));
  return {
    ...settings,
    itemIds: settings.itemIds.filter((id) => items.has(id)),
    accountIds: settings.accountIds?.filter((id) => accounts.has(id)) ?? null,
  };
}

/** The names of what is tracked, in the order chosen. */
export function itemNames(
  { kind, itemIds }: Pick<TrackerSettings, 'kind' | 'itemIds'>,
  reference: Reference,
): string[] {
  const names = new Map<string, string>(
    recordsOf(reference, kind).map(({ id, name }) => [id, name]),
  );
  return itemIds.flatMap((id) => names.get(id) ?? []);
}

const list = new Intl.ListFormat('en-CA', { type: 'conjunction' });

/** "Groceries, Dining and 2 more" */
export function shortList(names: string[], most = 3): string {
  if (names.length <= most) return list.format(names);
  return list.format([...names.slice(0, most - 1), `${names.length - most + 1} more`]);
}

/** Everything a tracker counts, in a sentence or two. */
export function describeTracker(settings: TrackerSettings, reference: Reference): string {
  const { kind, currency, accountIds } = existing(settings, reference);
  const names = itemNames(settings, reference);
  const accounts = reference.accounts.filter(({ id }) => accountIds?.includes(id));
  return [
    `Spending in ${currency} on ${shortList(names, 6)}`,
    kind === 'category' && ', sub-categories included',
    accounts.length > 0 && `, from ${shortList(accounts.map(({ name }) => name))}`,
    '.',
  ]
    .filter(Boolean)
    .join('');
}

/** Why there are no figures, and what helps. */
export function describeProblem(problem: TrackerProblem): string {
  switch (problem) {
    case 'unreadable':
      return 'What was saved can no longer be read. Edit it to choose again, or delete it.';
    case 'no_items':
      return 'Everything it tracked was deleted. Edit it to choose something else, or delete it.';
    case 'no_accounts':
      return 'The accounts it watched were deleted. Edit it to choose others, or all accounts.';
  }
}

/** What was deleted since, when enough is left to show figures. Null when nothing was. */
export function describeGone({ gone, settings, problem }: Tracker): string | null {
  if (problem || !settings) return null;
  const [one, many] = nouns[settings.kind];
  const parts = [
    gone.items > 0 && `${gone.items} ${gone.items === 1 ? one : many}`,
    gone.accounts > 0 && `${gone.accounts} ${gone.accounts === 1 ? 'account' : 'accounts'}`,
  ].filter((part) => part !== false);
  if (parts.length === 0) return null;
  const isOne = gone.items + gone.accounts === 1;
  return `${list.format(parts)} it had ${isOne ? 'was' : 'were'} deleted, so it now counts less. Edit and save it to drop this note.`;
}

const compareOf = ({ averageMonths }: TrackerSettings) => `average-${averageMonths}` as const;

/** The months behind the averages, such as "Jun 2026 to Nov 2026", or why there are none. */
export const averageNote = (settings: TrackerSettings, { comparison }: TrackerFigures): string =>
  comparison.spans.length > 0
    ? comparedDates(compareOf(settings), 'month', {
        // The range is only used for a month in progress.
        range: { from: '', to: '' },
        isInProgress: false,
        comparison,
      })
    : missingText(comparison, compareOf(settings), 'month');

const projectionNotes = {
  history: 'So far, plus the rest of the month as it usually is',
  pace: 'At the pace of this month so far',
  'pace-of-records': 'At the pace since your records begin, this month',
  complete: 'Everything spent, because the month ends today',
} as const;
/** What a projection goes by. */
export const projectionNote = ({ projection }: TrackerFigures): string =>
  projectionNotes[projection.basis];
