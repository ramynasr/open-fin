import type { Query, QueryClient } from '@tanstack/react-query';
import type { TransactionUpdate } from '@/shared/transactions';

/** The query keys of every list of the register begin with this. What the rows are asked for by comes next. */
export const allLists = ['transactions', 'list'];

type Field = keyof TransactionUpdate;

/** What no list is sorted by and no balance is made from. Any other change can move rows. */
const inPlace: readonly Field[] = [
  'categoryId',
  'tagIds',
  'addTagIds',
  'removeTagIds',
  'notes',
  'reviewed',
  'flag',
  'excludeFromPlan',
  'excludeFromReports',
];

const nothing: readonly Field[] = [];
const tagFields: readonly Field[] = ['tagIds', 'addTagIds', 'removeTagIds'];
/** A category can bring exclusions along. */
const counting: readonly Field[] = ['categoryId', 'excludeFromPlan', 'excludeFromReports'];

/** Which of those each part of a request for rows looks at, so that a change of it adds or drops rows. */
const looksAt: Record<string, readonly Field[]> = {
  sort: nothing,
  order: nothing,
  account: nothing,
  payee: nothing,
  date: nothing,
  amount: nothing,
  direction: nothing,
  status: nothing,
  files: nothing,
  q: ['notes'],
  tag: tagFields,
  reviewed: ['reviewed'],
  flagged: ['flag'],
  view: ['reviewed', 'categoryId'],
  category: ['categoryId'],
  kind: ['categoryId'],
  counts: counting,
  reports: counting,
};

/** Whether a change of these fields can put rows of a list elsewhere, add or drop some, or change a balance. */
function canMoveRows({ queryKey }: Query, fields: readonly Field[]): boolean {
  if (fields.some((field) => !inPlace.includes(field))) return true;
  const params = (queryKey[allLists.length] ?? {}) as Record<string, string | undefined>;
  return Object.keys(params).some(
    // One that is not known here may look at anything.
    (name) =>
      params[name] !== undefined && (looksAt[name] ?? fields).some((f) => fields.includes(f)),
  );
}

/** The lists to ask for again once the edits under way are saved, by the hash of their key. */
const outdated = new WeakMap<QueryClient, Set<string>>();

const findLists = (client: QueryClient) =>
  client.getQueryCache().findAll({ queryKey: allLists }) as Query[];

/** Has the next `isUpToDate` say of these lists that they are not. */
export function noteOutdated(client: QueryClient, isOutdated: (list: Query) => boolean) {
  const noted = outdated.get(client) ?? new Set();
  for (const list of findLists(client)) if (isOutdated(list)) noted.add(list.queryHash);
  outdated.set(client, noted);
}

/** Notes the lists in which an edit of these fields can move rows. */
export function noteEdit(client: QueryClient, changes: TransactionUpdate) {
  const fields = (Object.keys(changes) as Field[]).filter((key) => changes[key] !== undefined);
  noteOutdated(client, (list) => canMoveRows(list, fields));
}

/**
 * Notes the lists that could not refresh, or are at it: rows that are changed in them meanwhile would
 * come back as they were.
 */
export function noteUnfinished(client: QueryClient) {
  noteOutdated(client, ({ state }) => state.fetchStatus !== 'idle' || state.status === 'error');
}

/**
 * Stops lists that are on their way, before rows are changed in them. A next page is only put off: the
 * table asks for it again. A list that was to be refreshed still has to be.
 */
export async function stopLists(client: QueryClient) {
  noteOutdated(client, ({ state }) =>
    state.fetchStatus === 'idle' ? state.status === 'error' : !state.fetchMeta?.fetchMore,
  );
  await client.cancelQueries({ queryKey: allLists });
}

/**
 * Says which queries are lists that show the edits as they were saved, so that none of their pages has
 * to be asked for again. It forgets what was noted, as the others are about to be.
 */
export function takeUpToDate(client: QueryClient): (query: Query) => boolean {
  const noted = outdated.get(client);
  outdated.delete(client);
  const fine = new Set(
    findLists(client)
      .map(({ queryHash }) => queryHash)
      .filter((hash) => !noted?.has(hash)),
  );
  return ({ queryHash }) => fine.has(queryHash);
}
