import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { LinkMapping, LinkUpdate, SyncConnection, SyncRun } from '@/shared/sync';
import { ApiError, api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';

export const isRunning = ({ runs: [latest] }: SyncConnection) => latest?.status === 'running';

export const connectionsQuery = featureQuery({
  queryKey: ['sync', 'connections'],
  dependsOn: ['accounts'],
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

function announce({ status, rows, errors }: SyncRun) {
  const brought = rows ? `${plural(rows, 'new row')} to look at` : 'Nothing new at your bank';
  if (status === 'succeeded') toast.success(brought);
  else if (status === 'partial') toast.warning(`${brought}, but not from every account`);
  else toast.error(errors[0]?.message ?? 'The sync did not work');
}

export function useSync({ id }: SyncConnection) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => send(api.sync.connections[':id'].sync.$post({ param: { id } })),
    onSuccess: (connection) => {
      showConnection(client, connection);
      if (connection.runs[0]) announce(connection.runs[0]);
    },
    onError: (error) => {
      showError(error);
      void invalidate(client, 'sync');
    },
  });
}

/** Looks for accounts that were added at the provider. */
export function useFindAccounts({ id, links }: SyncConnection) {
  const client = useQueryClient();
  return useMutation({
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
  });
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

export function useUpdateLink(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (json: LinkUpdate) => send(api.sync.links[':id'].$patch({ param: { id }, json })),
    onSuccess: (connection) => showConnection(client, connection),
    onError: showError,
  });
}
