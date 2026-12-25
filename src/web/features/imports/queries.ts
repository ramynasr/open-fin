import {
  infiniteQueryOptions,
  keepPreviousData,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query';
import { useMemo } from 'react';
import { toast } from 'sonner';
import type {
  ImportBatch,
  ImportCommit,
  ImportDecision,
  ImportPreview,
  ImportSetup,
  Proposal,
} from '@/shared/imports';
import { ApiError, api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';
import { missingHalf } from './column-roles';

/** What a preview is compared with, so a change to any of these can change what its rows are. */
const compared = [
  ...(['accounts', 'transactions', 'transfers', 'categories', 'payees', 'tags'] as const),
] as const;

export const batchesQuery = infiniteQueryOptions({
  queryKey: ['imports', 'list'],
  queryFn: ({ pageParam }) =>
    send(api.imports.$get({ query: pageParam ? { cursor: pageParam } : {} })),
  initialPageParam: null as string | null,
  getNextPageParam: ({ nextCursor }) => nextCursor,
  meta: { dependsOn: ['accounts'] },
});

export const profilesQuery = featureQuery({
  queryKey: ['imports', 'profiles'],
  dependsOn: ['accounts'],
  queryFn: () => send(api.imports.profiles.$get()),
});

export const batchQuery = (id: string) =>
  featureQuery({
    queryKey: ['imports', 'detail', id],
    dependsOn: compared,
    queryFn: (): Promise<ImportBatch | ImportPreview> =>
      send(api.imports[':id'].$get({ param: { id } })),
  });

export const isPreview = (batch: ImportBatch | ImportPreview): batch is ImportPreview =>
  batch.status === 'preview';

export const rowsQuery = (id: string, proposal: Proposal | null) =>
  infiniteQueryOptions({
    queryKey: ['imports', 'rows', id, proposal],
    queryFn: ({ pageParam }) =>
      send(
        api.imports[':id'].rows.$get({
          param: { id },
          query: { ...(proposal && { proposal }), cursor: String(pageParam) },
        }),
      ),
    initialPageParam: 0,
    getNextPageParam: ({ nextCursor }) => nextCursor,
    meta: { dependsOn: compared },
  });

/** One row, to show what a question is about. Null when its account is left out. */
export const exampleQuery = (id: string, line: number) =>
  featureQuery({
    queryKey: ['imports', 'rows', id, 'line', line],
    dependsOn: compared,
    queryFn: async () => {
      const query = { cursor: String(line - 1), limit: '1' };
      const { items, plan } = await send(api.imports[':id'].rows.$get({ param: { id }, query }));
      return { row: items.find((row) => row.line === line) ?? null, plan };
    },
  });

/**
 * The rows of a waiting import. `isCurrent` says that they are those of the preview on screen: every
 * page names the plan it is of.
 */
export function useRows({ id, plan }: ImportPreview, proposal: Proposal | null) {
  const query = useInfiniteQuery({
    ...rowsQuery(id, proposal),
    placeholderData: keepPreviousData,
  });
  const { data } = query;
  const rows = useMemo(() => data?.pages.flatMap(({ items }) => items) ?? [], [data]);
  return {
    ...query,
    rows,
    isCurrent: data?.pages.every((page) => page.plan === plan) ?? false,
  };
}

const showError = (error: Error) => toast.error(error.message);

const show = (client: QueryClient, batch: ImportBatch | ImportPreview) =>
  client.setQueryData(batchQuery(batch.id).queryKey, batch);

export function useUpload() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ file, accountId }: { file: File; accountId: string | null }) =>
      send(api.imports.$post({ form: { file, ...(accountId && { accountId }) } })),
    onSuccess: (preview) => {
      show(client, preview);
      void invalidate(client, 'imports');
    },
  });
}

/** Asks for a waiting import and its rows again. */
export function useRefresh(id: string) {
  const client = useQueryClient();
  return () => reload(client, id);
}
const reload = (client: QueryClient, id: string) =>
  Promise.all([
    client.invalidateQueries({ queryKey: batchQuery(id).queryKey }),
    client.invalidateQueries({ queryKey: ['imports', 'rows', id] }),
  ]);

/** After a refusal the page may be out of date, and some refusals come with what is true now. */
function showRefusal(client: QueryClient, id: string, error: Error) {
  showError(error);
  if (error instanceof ApiError && error.code === 'preview_changed' && error.details) {
    show(client, error.details as ImportPreview);
  }
  return reload(client, id);
}

/**
 * Made from the preview as it is when its turn comes, so that one quick choice does not take back the
 * one before it.
 */
export type SetupChange = (latest: ImportPreview) => ImportSetup;
type Change = { setup: SetupChange } | { decision: ImportDecision };

/** The preview as it will be, as far as the page can tell. */
function withChange(preview: ImportPreview, change: Change): ImportPreview {
  if (!('setup' in change)) return preview;
  const { mapping = preview.mapping, routes, categories } = change.setup(preview);
  return {
    ...{ ...preview, mapping },
    ...(routes && {
      routes: preview.routes.map(({ accountId: _, ...route }) => {
        const chosen = routes.find(
          ({ key, currency }) => key === route.key && currency === route.currency,
        );
        return { ...route, ...(chosen && { accountId: chosen.accountId }) };
      }),
    }),
    ...(categories && {
      categories: preview.categories.map((category) => ({
        ...category,
        ...categories.find(({ path }) => path === category.path),
      })),
    }),
  };
}

/** Changes how a waiting import is read or what happens to its rows, one change after another. */
export function useChangePreview(preview: ImportPreview) {
  const { id } = preview;
  const client = useQueryClient();
  const mutationKey = ['imports', 'change', id];
  const { queryKey } = batchQuery(id);
  const { mutate } = useMutation({
    mutationKey,
    scope: { id: `imports.${id}` },
    mutationFn: (change: Change) => {
      const latest = client.getQueryData(queryKey);
      if (!latest || !isPreview(latest)) throw new Error('This import is no longer waiting');
      if ('decision' in change) {
        return send(api.imports[':id'].rows.$patch({ param: { id }, json: change.decision }));
      }
      const json = change.setup(latest);
      if (json.mapping?.format === 'csv' && missingHalf(json.mapping)) {
        throw new Error('The file is read another way by now. Choose the columns again.');
      }
      return send(api.imports[':id'].setup.$put({ param: { id }, json }));
    },
    onSuccess: async (next) => {
      // An answer that is still on its way is older than this one.
      await client.cancelQueries({ queryKey });
      show(client, next);
      void client.invalidateQueries({ queryKey: ['imports', 'rows', id] });
    },
    onError: (error) => showRefusal(client, id, error),
  });
  const pending = useMutationState({
    filters: { mutationKey, status: 'pending' },
    select: ({ state }) => state.variables as Change,
  });
  return {
    change: mutate,
    /** With what is on its way to the server, so that a choice shows at once. */
    shown: pending.reduce(withChange, preview),
    isPending: pending.length > 0,
  };
}

/** What an import or its undoing touches. */
const refresh = (client: QueryClient) =>
  invalidate(
    client,
    ...(['transactions', 'accounts', 'reference', 'categories'] as const),
    ...(['payees', 'tags', 'imports'] as const),
  );

/** Saves the import as the page shows it. A second press while the first one works does nothing. */
export function useCommit(id: string, onDone: () => void) {
  const client = useQueryClient();
  const mutationKey = ['imports', 'commit', id];
  const { mutate, isPending } = useMutation({
    mutationKey,
    mutationFn: (json: ImportCommit) =>
      send(api.imports[':id'].commit.$post({ param: { id }, json })),
    onSuccess: async (batch) => {
      await client.cancelQueries({ queryKey: batchQuery(id).queryKey });
      show(client, batch);
      // A saved import has no rows to ask for any more.
      client.removeQueries({ queryKey: ['imports', 'rows', id] });
      void refresh(client);
      onDone();
    },
    onError: (error) => showRefusal(client, id, error),
  });
  return {
    isPending,
    commit: (json: ImportCommit) => {
      if (client.isMutating({ mutationKey }) === 0) mutate(json);
    },
  };
}

export function useDiscard(onDone: () => Promise<void>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => send(api.imports[':id'].$delete({ param: { id } })),
    onSuccess: async (_, id) => {
      await onDone();
      client.removeQueries({ queryKey: batchQuery(id).queryKey });
      client.removeQueries({ queryKey: ['imports', 'rows', id] });
      void invalidate(client, 'imports');
    },
    onError: showError,
  });
}

export const useUndoPlan = () =>
  useMutation({
    mutationFn: ({ id }: ImportBatch) => send(api.imports[':id'].undo.$get({ param: { id } })),
    onError: showError,
  });

export function useUndoImport(onDone: () => void) {
  const client = useQueryClient();
  const mutationKey = ['imports', 'undo'];
  const { mutate, isPending } = useMutation({
    mutationKey,
    mutationFn: ({ id, edited }: { id: string; edited?: 'keep' | 'remove' }) =>
      send(api.imports[':id'].undo.$post({ param: { id }, json: { edited } })),
    onSuccess: (batch) => {
      show(client, batch);
      toast.success('The import is undone');
      void refresh(client);
      onDone();
    },
    onError: showError,
  });
  return {
    isPending,
    undo: (choice: Parameters<typeof mutate>[0]) => {
      if (client.isMutating({ mutationKey }) === 0) mutate(choice);
    },
  };
}

export function useDeleteProfile() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => send(api.imports.profiles[':id'].$delete({ param: { id } })),
    onSuccess: () => invalidate(client, 'imports'),
    onError: showError,
  });
}
