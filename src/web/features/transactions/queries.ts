import {
  type InfiniteData,
  infiniteQueryOptions,
  keepPreviousData,
  type QueryClient,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import { filterToParams } from '@/shared/filters';
import {
  type BulkChanges,
  type BulkResult,
  type BulkTarget,
  type BulkUndo,
  exportName,
  type RegisterFilter,
  type sortKeys,
  type Transaction,
  type TransactionCreate,
  type TransactionPage,
  type TransactionRow,
  type TransactionUpdate,
} from '@/shared/transactions';
import { ApiError, api, isForReplaced, send, sendForFile } from '@/web/lib/api';
import type { Records } from '@/web/lib/data-version';
import { featureQuery, invalidate, invalidateExcept } from '@/web/lib/invalidation';
import { today } from '@/web/lib/today';
import { useOfferRule } from '../rules/offer';
import {
  allLists,
  noteEdit,
  noteOutdated,
  noteUnfinished,
  stopLists,
  takeUpToDate,
} from './loaded-lists';

export interface RegisterSort {
  id: (typeof sortKeys)[number];
  desc: boolean;
}

export const sortLabels: Record<`${RegisterSort['id']} ${'asc' | 'desc'}`, string> = {
  'date desc': 'Newest first',
  'date asc': 'Oldest first',
  'amount desc': 'Most money in first',
  'amount asc': 'Most money out first',
  'payee asc': 'Payee, A to Z',
  'payee desc': 'Payee, Z to A',
};

const pageSize = '200';
export const dependsOn = [
  'accounts',
  'categories',
  'tags',
  'payees',
  'transfers',
  'attachments',
] as const;

/** The register's filter as the query of a request. */
export const paramsOf = ({ view, ...filter }: RegisterFilter) => ({
  ...filterToParams(filter),
  ...(view && { view }),
});

/** Names what the rows are asked for by. Two filters that find the same have the same name. */
export const queryName = (filter: RegisterFilter, sort: RegisterSort) =>
  JSON.stringify([paramsOf(filter), sort]);

/** The rows of the register, a page at a time. */
export const transactionsQuery = (filter: RegisterFilter, { id: sort, desc }: RegisterSort) => {
  const query = { ...paramsOf(filter), sort, order: desc ? 'desc' : 'asc' } as const;
  return infiniteQueryOptions({
    queryKey: [...allLists, query],
    queryFn: ({ pageParam, signal }) =>
      send(
        api.transactions.$get(
          { query: { ...query, limit: pageSize, ...(pageParam && { cursor: pageParam }) } },
          { init: { signal } },
        ),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    placeholderData: keepPreviousData,
    meta: { dependsOn },
  });
};

/** The rows the register begins with when it is opened, with what they name, for the overview. */
export const recentQuery = featureQuery({
  queryKey: ['transactions', 'recent'],
  dependsOn,
  queryFn: () => send(api.transactions.recent.$get()),
});

export const savedFiltersQuery = featureQuery({
  queryKey: ['transactions', 'saved'],
  // They hold the ids of these, which a merge replaces.
  dependsOn: ['accounts', 'categories', 'tags', 'payees'],
  queryFn: () => send(api.transactions.saved.$get()),
});

/** Where the file of a filter is, for a plain link that downloads it. */
export const exportUrl = (filter: RegisterFilter) =>
  `/api/transactions/export?${new URLSearchParams(paramsOf(filter))}`;

/** One transaction by its id, whether or not a list has it. */
export const transactionQuery = (id: string) =>
  featureQuery({
    queryKey: ['transactions', 'one', id],
    dependsOn,
    queryFn: () => send(api.transactions[':id'].$get({ param: { id } })),
  });

/** How many rows a filter finds, and what they add up to. */
export const totalsQuery = (filter: RegisterFilter) => {
  const query = paramsOf(filter);
  return featureQuery({
    queryKey: ['transactions', 'totals', query],
    dependsOn,
    queryFn: ({ signal }) => send(api.transactions.totals.$get({ query }, { init: { signal } })),
    placeholderData: keepPreviousData,
  });
};

/** A change may have added a payee as well. */
const refresh = (client: QueryClient) => invalidate(client, 'transactions', 'payees');

/**
 * `refresh` after edits that were noted, without the lists in which they moved no row. Those can have
 * a hundred pages, which would be asked for one after another.
 */
const refreshAfterEdit = (client: QueryClient) =>
  invalidateExcept(client, takeUpToDate(client), 'transactions', 'payees');

/** Changes the rows of every list that was loaded, so that they are right before the refresh is. */
function updateRows(client: QueryClient, update: (rows: TransactionRow[]) => TransactionRow[]) {
  client.setQueriesData<InfiniteData<TransactionPage>>(
    { queryKey: allLists },
    (list) =>
      list && {
        ...list,
        pages: list.pages.map((page) => ({ ...page, items: update(page.items) })),
      },
  );
}

/** Takes the balance out of a row of an account whose balances may have changed. */
const withoutBalance = (isMoved: (account: string) => boolean) => (row: TransactionRow) =>
  row.balance !== null && isMoved(row.accountId) ? { ...row, balance: null } : row;

/**
 * Takes the balances out of the accounts that were changed, until the refresh has the new ones: only the
 * server can work those out.
 */
const hideBalances = (client: QueryClient, isMoved: (account: string) => boolean) =>
  updateRows(client, (rows) => rows.map(withoutBalance(isMoved)));

interface Save {
  json: TransactionCreate | TransactionUpdate;
  /** Those it is about, when something was looked up for it before. */
  records?: Records;
}

/**
 * Adds a transaction, or changes the one with this id. `onError` also runs when the form has gone
 * meanwhile.
 */
export function useSaveTransaction(id: string | undefined, onError: (error: Error) => void) {
  const client = useQueryClient();
  const offerRule = useOfferRule();
  return useMutation({
    mutationFn: ({ json, records }: Save) =>
      id
        ? send(api.transactions[':id'].$patch({ param: { id }, json }, records))
        : send(api.transactions.$post({ json: json as TransactionCreate }, records)),
    onSuccess: (saved, { json }) => {
      noteUnfinished(client);
      if (id) noteEdit(client, json);
      else noteOutdated(client, () => true);
      showSaved(client, saved, withoutBalance(movedBalances(saved, json, id === undefined)));
      if (id && json.categoryId !== undefined) offerRule(saved);
      void refreshAfterEdit(client);
    },
    onError,
  });
}

/** What gives a row its place in a list, and the balances after it. */
const placedBy = ['accountId', 'date', 'amount', 'status', 'payeeName'] as const;

/**
 * Shows a transaction in every list as it was saved. One that has another place than its row was also
 * changed elsewhere, or by this very edit, so then every list is out of date.
 */
function showSaved(
  client: QueryClient,
  saved: Transaction,
  change = (row: TransactionRow): TransactionRow => row,
) {
  let isElsewhere = false;
  updateRows(client, (rows) =>
    rows.map((row) => {
      if (row.id !== saved.id) return change(row);
      isElsewhere ||= placedBy.some((key) => row[key] !== saved[key]);
      return change(merge(row, saved));
    }),
  );
  if (isElsewhere) noteOutdated(client, () => true);
}

/**
 * Tells of an account whether a save may have changed the balances after its rows. Only the server can
 * work those out, and not only for later rows: before the first known balance they are counted backwards.
 */
function movedBalances(
  { accountId, transfer, parts }: Transaction,
  json: TransactionCreate | TransactionUpdate,
  isNew: boolean,
): (account: string) => boolean {
  const moves = ['accountId', 'amount', 'date', 'status', 'parts', 'transfer'] as const;
  if (!isNew && moves.every((key) => json[key] === undefined)) return () => false;
  // Which account it was in before is not in the answer.
  if (!isNew && json.accountId !== undefined) return () => true;
  // The other side of a transfer follows.
  const links = [transfer, ...parts.map((part) => part.transfer)];
  // A new date takes a whole split along, and with it the other sides of its other parts. Which accounts
  // those are in is not in the answer.
  if (!isNew && json.date !== undefined && links.some((link) => link?.partId)) return () => true;
  const accounts = new Set([accountId, ...links.map((link) => link?.accountId)]);
  return (account) => accounts.has(account);
}

/**
 * Which parts of a split the filter finds is not in the answer. Until the refresh says so, they are
 * those that it found before.
 */
function merge(row: TransactionRow, saved: Transaction): TransactionRow {
  const found = saved.parts.filter(({ id }) => row.matchedPartIds?.includes(id));
  if (found.length === 0) {
    return { ...row, ...saved, matchedAmount: saved.amount, matchedPartIds: null };
  }
  return {
    ...row,
    ...saved,
    matchedAmount: found.reduce((sum, part) => sum + part.amount, 0),
    matchedPartIds: found.map(({ id }) => id),
  };
}

/** What can be changed in the table itself. */
export type RowChanges = Pick<
  TransactionUpdate,
  'categoryId' | 'reviewed' | 'flag' | 'addTagIds' | 'removeTagIds'
>;

interface RowEdit {
  row: TransactionRow;
  changes: RowChanges;
}

/** The row as it will be. */
function withChanges(
  row: TransactionRow,
  { addTagIds = [], removeTagIds = [], ...values }: RowChanges,
): TransactionRow {
  const tagIds = [...new Set([...row.tagIds, ...addTagIds])];
  return { ...row, ...values, tagIds: tagIds.filter((id) => !removeTagIds.includes(id)) };
}

/** What takes a change back. */
const reverse = (
  { categoryId, reviewed, flag }: TransactionRow,
  { addTagIds, removeTagIds, ...values }: RowChanges,
): RowChanges => ({
  ...('categoryId' in values && { categoryId }),
  ...('reviewed' in values && { reviewed }),
  ...('flag' in values && { flag }),
  addTagIds: removeTagIds,
  removeTagIds: addTagIds,
});

/** Changes a row in every list at once, and takes that back when the server refuses it. */
export function useEditRow() {
  const client = useQueryClient();
  const offerRule = useOfferRule();
  const mutationKey = ['transactions', 'edit'];

  const show = (id: string, changes: RowChanges) =>
    updateRows(client, (rows) =>
      rows.map((row) => (row.id === id ? withChanges(row, changes) : row)),
    );

  /** How many edits are not saved yet, of all rows or of one. */
  const underWay = (id?: string) =>
    client.isMutating({
      mutationKey,
      predicate: ({ state }) => !id || (state.variables as RowEdit).row.id === id,
    });

  return useMutation({
    mutationKey,
    // One after the other: a tag that is ticked and unticked must end up as it was left.
    scope: { id: mutationKey.join() },
    mutationFn: ({ row, changes }: RowEdit) =>
      send(api.transactions[':id'].$patch({ param: { id: row.id }, json: changes })),
    async onMutate({ row, changes }) {
      // A list that is on its way would bring the old values back.
      await stopLists(client);
      show(row.id, changes);
    },
    async onSuccess(saved, { row, changes }) {
      if (changes.categoryId !== undefined) offerRule(saved);
      noteEdit(client, changes);
      // A next page that was asked for meanwhile comes with the rows as they were by then.
      await stopLists(client);
      // The answer does not have the edits of this row that are still to be saved.
      if (underWay(row.id) === 1) showSaved(client, saved);
    },
    onError(error, { row, changes }) {
      // Else the restored row would show a value of before.
      if (!isForReplaced(error)) {
        // The row may be gone, or changed elsewhere.
        noteOutdated(client, () => true);
        show(row.id, reverse(row, changes));
      }
      toast.error(`${nameOf(row)} is not changed. ${error.message}`);
    },
    onSettled() {
      // Refreshing before the last of several edits is saved would undo that one on the screen.
      if (underWay() === 1) void refreshAfterEdit(client);
    },
  });
}

/** Names a transaction in a message. */
export const nameOf = ({
  payeeName,
  originalDescription,
}: Pick<Transaction, 'payeeName' | 'originalDescription'>): string =>
  payeeName ?? originalDescription ?? 'The transaction';

/** How long a message with a way back stays, in milliseconds. */
export const undoTime = 10_000;

/**
 * Undoes a deletion or a change. `restore` gives what the owner should know about it, if anything.
 * When it fails it can be tried again, without a way through the bin, unless other records are there.
 */
async function undo(client: QueryClient, restore: () => Promise<string | false | undefined>) {
  try {
    const note = await restore();
    if (note) toast(note, { duration: undoTime });
  } catch (error) {
    toast.error((error as Error).message, {
      duration: undoTime,
      action: isForReplaced(error)
        ? undefined
        : { label: 'Try again', onClick: () => void undo(client, restore) },
    });
  }
  await refresh(client);
}

const nothingLeft = 'Nothing was left to restore';
const nothingToDelete = 'Nothing was left to delete';

/** Brings transactions back from the bin, and gives what the owner should know about it, if anything. */
export async function restoreAll(ids: string[]) {
  const { changed, unlinked } = await send(api.transactions.bulk.restore.$post({ json: { ids } }));
  const note =
    changed === 0
      ? nothingLeft
      : unlinked > 0
        ? `${countRows(unlinked)} came back without the link to a transfer: one of its sides has changed since.`
        : undefined;
  return { changed, note };
}

/** What the message about a deletion says below its title. */
const describeAfter = (isOne: boolean, note?: string) =>
  [note, `You can also restore ${isOne ? 'it' : 'them'} later, under Deleted.`]
    .filter(Boolean)
    .join(' ');

interface Deletion {
  transaction: Transaction;
  /** The transactions with the other sides of its transfers, if they go too. */
  alsoIds?: string[];
  /** What the owner should know about what stays. */
  note?: string;
}

export function useDeleteTransaction() {
  const client = useQueryClient();

  /** Hides the balances of the accounts that it changes. */
  function hideChanged({ transaction, alsoIds = [] }: Deletion) {
    const { accountId, transfer, parts } = transaction;
    const links = [transfer, ...parts.map((part) => part.transfer)];
    const others = links.filter((link) => link && alsoIds.includes(link.transactionId));
    const accounts = new Set([accountId, ...others.map((link) => link?.accountId)]);
    hideBalances(client, (account) => accounts.has(account));
  }

  /** `ids` are those that the deletion removed. Another side can have been deleted before it. */
  async function restore(deletion: Deletion, ids: string[]) {
    const { transaction, alsoIds = [] } = deletion;
    if (alsoIds.length > 0) {
      const { changed, note } = await restoreAll(ids);
      if (changed > 0) hideChanged(deletion);
      return note;
    }
    const param = { id: transaction.id };
    try {
      const { unlinked } = await send(api.transactions[':id'].restore.$post({ param }));
      hideChanged(deletion);
      return (
        unlinked &&
        `${nameOf(transaction)} is back, but no longer linked to its transfer: one of its sides has changed since.`
      );
    } catch (error) {
      // It was deleted for good since, and trying again would not change that.
      if (error instanceof ApiError && error.status === 404) return nothingLeft;
      throw error;
    }
  }

  return useMutation({
    // In one request, so that never only one of them goes. Gives the ids of those that it removed.
    async mutationFn({ transaction: { id }, alsoIds = [] }: Deletion) {
      if (alsoIds.length === 0) {
        await send(api.transactions[':id'].$delete({ param: { id } }));
        return [id];
      }
      const json = { target: { kind: 'rows' as const, ids: [id, ...alsoIds] } };
      return (await send(api.transactions.bulk.delete.$post({ json }))).ids;
    },
    onSuccess: (ids, deletion) => {
      const { transaction, alsoIds = [], note } = deletion;
      const isAlone = alsoIds.length === 0;
      if (ids.length === 0) toast(nothingToDelete);
      else {
        toast(isAlone ? `${nameOf(transaction)} is deleted` : 'The whole transfer is deleted', {
          description: describeAfter(isAlone, note),
          duration: undoTime,
          action: { label: 'Undo', onClick: () => void undo(client, () => restore(deletion, ids)) },
        });
      }
      const gone = new Set([transaction.id, ...alsoIds]);
      updateRows(client, (rows) => rows.filter(({ id }) => !gone.has(id)));
      hideChanged(deletion);
      void refresh(client);
    },
  });
}

const count = (number: number, one: string, more: string) =>
  `${number.toLocaleString('en-CA')} ${number === 1 ? one : more}`;
export const countRows = (number: number) => count(number, 'transaction', 'transactions');

/** What a deletion does to transfers, of which `number` lose one side. */
export function describeLeftSides(number: number): string | undefined {
  if (number === 0) return undefined;
  return number === 1
    ? '1 is a side of a transfer; its other side stays.'
    : `${number.toLocaleString('en-CA')} are sides of transfers; their other sides stay.`;
}

/** Puts back what a change in bulk replaced, and gives what the owner should know about it, if anything. */
async function putBack(change: BulkUndo) {
  const { stayed } = await send(api.transactions.bulk.undo.$post({ json: change }));
  if (stayed === 0) return undefined;
  const [has, stays] = stayed === 1 ? ['has', 'stays as it is'] : ['have', 'stay as they are'];
  return `${countRows(stayed)} ${has} changed again since, and ${stays}.`;
}

/**
 * Says what happened to the rows that were selected, and why some stayed as they were, with a way back
 * for as long as the message is there.
 */
function report(client: QueryClient, result: BulkResult) {
  const { changed, partly, skipped, undo: change } = result;
  const { split, unchanged, missing } = skipped;
  const notes = [
    partly > 0 && `${count(partly, 'split', 'splits')} changed only in the parts that match.`,
    split > 0 &&
      `${count(split, 'split keeps its categories', 'splits keep their categories')}, which its parts have.`,
    unchanged > 0 && `${count(unchanged, 'was', 'were')} like that already.`,
    missing > 0 && `${count(missing, 'is', 'are')} no longer there.`,
  ];
  // The button can still be pressed while the message goes away.
  let isDone = false;
  const onClick = () => {
    if (isDone) return;
    isDone = true;
    void undo(client, () => putBack(change));
  };
  toast(changed === 0 ? 'Nothing changed' : `${countRows(changed)} changed`, {
    description: notes.filter(Boolean).join(' '),
    ...(changed > 0 && { duration: undoTime, action: { label: 'Undo', onClick } }),
  });
}

interface BulkCallbacks {
  /**
   * Runs once it is saved, before the list shows the result, and also when nothing is left of the
   * list by then. Callbacks given to `mutate` would not run when the buttons have gone meanwhile.
   */
  onSaved?: () => void;
  /** Whether something on the screen says what went wrong. Otherwise a message does. */
  showsError?: () => boolean;
}

function reportError(error: Error, { showsError }: BulkCallbacks) {
  if (!showsError?.()) toast.error(error.message);
}

/** Changes the selected rows and offers to undo that. It is done once the list shows the result. */
export function useBulkChange() {
  const client = useQueryClient();
  type Change = BulkCallbacks & { target: BulkTarget; changes: BulkChanges };
  return useMutation({
    mutationFn: ({ target, changes }: Change) =>
      send(api.transactions.bulk.$post({ json: { target, changes } })),
    async onSuccess(result, { onSaved }) {
      report(client, result);
      onSaved?.();
      await refresh(client);
    },
    onError: reportError,
  });
}

/** Downloads the selected rows as a file. They can be too many for a URL, so no link does it. */
export function useExport() {
  return useMutation({
    mutationFn: (target: BulkTarget) =>
      sendForFile(api.transactions.export.$post({ json: { target } })),
    onSuccess(file) {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = exportName(today());
      link.click();
      // The browser may still have to start on it.
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
      toast.success(`Exported to ${link.download}`);
    },
    onError: ({ message }) => void toast.error(message),
  });
}

/** What deleting the selected rows would leave behind. */
export const deletionCheckQuery = (target: BulkTarget) =>
  featureQuery({
    queryKey: ['transactions', 'deletion', target],
    dependsOn,
    queryFn: ({ signal }) =>
      send(api.transactions.bulk.delete.check.$post({ json: { target } }, { init: { signal } })),
  });

/** Deletes the selected rows and offers to bring them back; see `useBulkChange`. */
export function useBulkDelete() {
  const client = useQueryClient();
  // The answers do not say which accounts the rows are in.
  const hideAll = () => hideBalances(client, () => true);

  async function restore(ids: string[]) {
    const { changed, note } = await restoreAll(ids);
    if (changed > 0) hideAll();
    return note;
  }

  return useMutation({
    mutationFn: ({ target }: BulkCallbacks & { target: BulkTarget }) =>
      send(api.transactions.bulk.delete.$post({ json: { target } })),
    async onSuccess({ ids, transferSides }, { onSaved }) {
      if (ids.length === 0) toast(nothingToDelete);
      else {
        toast(`${countRows(ids.length)} deleted`, {
          description: describeAfter(ids.length === 1, describeLeftSides(transferSides)),
          duration: undoTime,
          action: { label: 'Undo', onClick: () => void undo(client, () => restore(ids)) },
        });
        const gone = new Set(ids);
        updateRows(client, (rows) => rows.filter(({ id }) => !gone.has(id)));
        hideAll();
      }
      onSaved?.();
      await refresh(client);
    },
    onError: reportError,
  });
}
