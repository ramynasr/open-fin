import {
  type QueryClient,
  type UseMutationResult,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  LinkMapping,
  LinkUpdate,
  PostedUpdate,
  SyncConnection,
  SyncRun,
  VanishedUpdate,
} from '@/shared/sync';
import { ApiError, api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';
import { useOnePress } from '@/web/lib/use-one-press';

export const isRunning = ({ runs: [latest] }: SyncConnection) => latest?.status === 'running';

export const connectionsQuery = featureQuery({
  queryKey: ['sync', 'connections'],
  dependsOn: ['accounts', 'transactions'],
  queryFn: () => send(api.sync.$get()),
  // A sync can also be the daily one, or have been started in another window.
  refetchInterval: ({ state }) => (state.data?.connections.some(isRunning) ? 3000 : false),
});

export const waitingQuery = (id: string) =>
  featureQuery({
    queryKey: ['sync', 'waiting', id],
    dependsOn: ['accounts', 'transactions'],
    queryFn: () => send(api.sync.links[':id'].waiting.$get({ param: { id } })),
  });

/** Shows the answer to a change at once, whether or not the page can load again. */
export function showConnection(client: QueryClient, connection: SyncConnection) {
  client.setQueryData(connectionsQuery.queryKey, (old) => {
    if (!old) return old;
    const isNew = old.connections.every(({ id }) => id !== connection.id);
    const connections = isNew
      ? [...old.connections, connection]
      : old.connections.map((one) => (one.id === connection.id ? connection : one));
    return { ...old, connections };
  });
  void invalidate(client, 'sync');
}

const showError = (error: Error) => toast.error(error.message);

/** For what was deleted in the meantime, in another window or by another copy of the app. */
export const isGone = (error: unknown) => error instanceof ApiError && error.status === 404;

export const plural = (count: number, one: string) =>
  `${count.toLocaleString('en-CA')} ${count === 1 ? one : `${one}s`}`;

/** What became of the rows of a sync, in the order in which the owner cares. */
export const outcomeOf = ({ added, matched, waiting, removed }: SyncRun) => [
  ...(added > 0 ? [plural(added, 'new transaction')] : []),
  ...(matched > 0 ? [`${matched.toLocaleString('en-CA')} already here`] : []),
  ...(removed > 0 ? [`${removed.toLocaleString('en-CA')} removed`] : []),
  ...(waiting > 0 ? [`${plural(waiting, 'row')} waiting`] : []),
];

/** What a sync changes besides the connection, when some of it was imported. */
const refresh = (client: QueryClient) =>
  invalidate(client, 'transactions', 'accounts', 'reference', 'payees', 'imports');

function announce({ lastError, runs: [latest] }: SyncConnection) {
  if (!latest) return;
  const { status, errors } = latest;
  const brought = outcomeOf(latest).join(', ') || 'Nothing new at your bank';
  // The sync itself can work, and what it brought still not get into the accounts.
  if (status === 'succeeded' && lastError) toast.error(lastError);
  else if (status === 'succeeded') toast.success(brought);
  else if (status === 'partial') toast.warning(`${brought}, but not from every account`);
  else toast.error(errors[0]?.message ?? 'The sync did not work');
}

/** A double press sends one request. */
function useOneRequest<Data, Variables>(mutation: UseMutationResult<Data, Error, Variables>) {
  const { press } = useOnePress();
  const mutate: typeof mutation.mutate = (...change) => press(() => mutation.mutate(...change));
  return { ...mutation, mutate };
}

export function useSync({ id }: SyncConnection) {
  const client = useQueryClient();
  return useOneRequest(
    useMutation({
      mutationFn: () => send(api.sync.connections[':id'].sync.$post({ param: { id } })),
      onSuccess: (connection) => {
        showConnection(client, connection);
        announce(connection);
        void refresh(client);
      },
      onError: (error) => {
        showError(error);
        void invalidate(client, 'sync');
      },
    }),
  );
}

/** Looks for accounts that were added at the provider. */
export function useFindAccounts({ id, links }: SyncConnection) {
  const client = useQueryClient();
  return useOneRequest(
    useMutation({
      mutationFn: () => send(api.sync.connections[':id'].accounts.$post({ param: { id } })),
      onSuccess: (connection) => {
        showConnection(client, connection);
        const added = connection.links.length - links.length;
        if (connection.lastError) toast.error(connection.lastError);
        else toast.success(added > 0 ? `${plural(added, 'new account')} found` : 'No new accounts');
      },
      onError: (error) => {
        showError(error);
        void invalidate(client, 'sync');
      },
    }),
  );
}

export function useDeleteConnection({ id }: SyncConnection, name: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      send(api.sync.connections[':id'].$delete({ param: { id } })).catch((error) => {
        // It is no longer there, which is what was asked for.
        if (!isGone(error)) throw error;
      }),
    onSuccess: () => {
      toast.success(`The connection to ${name} is deleted`);
      client.setQueryData(
        connectionsQuery.queryKey,
        (old) => old && { ...old, connections: old.connections.filter((one) => one.id !== id) },
      );
      void invalidate(client, 'sync');
    },
    onError: showError,
  });
}

export function useMapLink(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (json: LinkMapping) =>
      send(api.sync.links[':id'].mapping.$put({ param: { id }, json })),
    onSuccess: (connection, { to }) => {
      showConnection(client, connection);
      if (to === 'new') void invalidate(client, 'accounts', 'reference');
    },
  });
}

/** Sends what the owner decided about a transaction, and says what came of it. */
function useSettle<Decision extends VanishedUpdate | PostedUpdate>(
  save: (decision: Decision) => Promise<SyncConnection>,
  said: Record<Decision['action'], string>,
) {
  const client = useQueryClient();
  return useOneRequest(
    useMutation({
      mutationFn: save,
      onSuccess: (connection, { action }) => {
        showConnection(client, connection);
        toast.success(said[action as Decision['action']]);
        void refresh(client);
      },
      onError: (error) => {
        showError(error);
        void invalidate(client, 'sync');
      },
    }),
  );
}

/** Says what becomes of a pending transaction that the bank no longer has. */
export const useSettleVanished = (id: string) =>
  useSettle(
    (json: VanishedUpdate) => send(api.sync.links[':id'].vanished.$post({ param: { id }, json })),
    { remove: 'Transaction removed', keep: 'Transaction kept' },
  );

const settlePosted = (id: string) => (json: PostedUpdate) =>
  send(api.sync.links[':id'].posted.$post({ param: { id }, json }));

/** Says what becomes of one that posted after it was deleted. */
export const useSettlePosted = (id: string) =>
  useSettle(settlePosted(id), { add: 'Transaction added', leave: 'It stays deleted' });

/** Says what becomes of a row for a transaction that is in another currency now. */
export const useSettleOtherCurrency = (id: string) =>
  useSettle(settlePosted(id), { add: 'Transaction added', leave: 'Left out' });

export function useUpdateLink(id: string) {
  const client = useQueryClient();
  return useOneRequest(
    useMutation({
      mutationFn: (json: LinkUpdate) => send(api.sync.links[':id'].$patch({ param: { id }, json })),
      onSuccess: (connection, { checkedFor }) => {
        showConnection(client, connection);
        // What the owner agrees with is imported at once.
        if (checkedFor) void refresh(client);
      },
      onError: showError,
    }),
  );
}
