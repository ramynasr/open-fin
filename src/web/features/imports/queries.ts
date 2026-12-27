import {
  infiniteQueryOptions,
  keepPreviousData,
  type QueryClient,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { toast } from 'sonner';
import type {
  ImportBatch,
  ImportCommit,
  ImportDecision,
  ImportFolder,
  ImportFolderStatus,
  ImportPreview,
  ImportSetup,
  ImportUndo,
  Proposal,
  SavedImport,
} from '@/shared/imports';
import { ApiError, api, send } from '@/web/lib/api';
import { recordsNow } from '@/web/lib/data-version';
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

/** A file can come at any time, so the page keeps asking while a folder is watched. */
export const folderQuery = queryOptions({
  ...featureQuery({
    queryKey: ['imports', 'folder'],
    dependsOn: [],
    queryFn: () => send(api.imports.folder.$get()),
  }),
  refetchInterval: ({ state }) => (state.data?.path ? 5000 : false),
});

/** Loads the rest again when a file from the folder was read or saved since. */
export function useFolderNews(folder: ImportFolderStatus | undefined) {
  const client = useQueryClient();
  const changedAt = folder?.changedAt;
  const before = useRef(changedAt);
  useEffect(() => {
    if (before.current !== undefined && changedAt) void refresh(client);
    before.current = changedAt;
  }, [client, changedAt]);
}

export function useSaveFolder() {
  const client = useQueryClient();
  return useMutation({
    scope: { id: 'imports.folder' },
    /** Only what the owner changed. The rest is as the change before it left it. */
    mutationFn: async (change: Partial<ImportFolder>) => {
      // Looking it up can take until others are restored, for which this change is not meant.
      const records = recordsNow();
      const latest = await client.ensureQueryData(folderQuery);
      const { path, autoSave, moveDone } = { ...latest, ...change };
      return send(api.imports.folder.$put({ json: { path, autoSave, moveDone } }, records));
    },
    onSuccess: async (folder) => {
      // An answer that is still on its way is older than this one.
      await client.cancelQueries({ queryKey: folderQuery.queryKey });
      client.setQueryData(folderQuery.queryKey, folder);
    },
  });
}

export const batchQuery = (id: string) =>
  featureQuery({
    queryKey: ['imports', 'detail', id],
    dependsOn: compared,
    queryFn: (): Promise<SavedImport | ImportPreview> =>
      send(api.imports[':id'].$get({ param: { id } })),
  });

export const isPreview = (batch: SavedImport | ImportPreview): batch is ImportPreview =>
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

/** The rows that cannot be read, to show what a question about them is about. */
export const unreadQuery = (id: string) =>
  featureQuery({
    queryKey: ['imports', 'rows', id, 'unread'],
    dependsOn: compared,
    queryFn: () => {
      const query = { proposal: 'invalid' as const, limit: '1000' };
      return send(api.imports[':id'].rows.$get({ param: { id }, query }));
    },
  });

export const rulesQuery = featureQuery({
  queryKey: ['rules', 'names'],
  dependsOn: [],
  queryFn: () => send(api.rules.$get()),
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
 * The rows of a waiting import. Every page names the plan it is of. `plan` is that of the first, and
 * `isCurrent` says that all are those of the preview on screen.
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
    plan: data?.pages[0]?.plan ?? '',
    isCurrent: data?.pages.every((page) => page.plan === plan) ?? false,
  };
}

const showError = (error: Error) => toast.error(error.message);

const show = (client: QueryClient, batch: SavedImport | ImportPreview) =>
  client.setQueryData(batchQuery(batch.id).queryKey, batch);

/** The imports of which the page was not opened yet since they were uploaded. */
const uploaded = new Set<string>();

export function useUpload() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ file, accountId }: { file: File; accountId: string | null }) =>
      send(api.imports.$post({ form: { file, ...(accountId && { accountId }) } })),
    onSuccess: (preview) => {
      uploaded.add(preview.id);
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
export type SetupChange = (latest: ImportPreview) => Omit<ImportSetup, 'expect'>;
export type Decision = Omit<ImportDecision, 'expect'>;
/** `seen` is the plan that the owner had in view: of the preview, or of the rows for a decision. */
type Change = { seen: string } & ({ setup: SetupChange } | { decision: Decision } | typeof again);
/** Works the preview out again, with nothing changed by the owner. */
const again = { setup: (): ReturnType<SetupChange> => ({}), isAgain: true };

/** Plans that the owner's own changes led to, each with the one before. The latest leads nowhere. */
class Steps {
  private readonly next = new Map<string, string>();

  add(from: string, to: string) {
    this.next.set(from, to);
    // They can come back to an earlier plan, by taking a change back.
    this.arrive(to);
  }
  /** This plan is the one that counts now, however it came about. */
  arrive(plan: string) {
    this.next.delete(plan);
  }
  follow(plan: string): string {
    const next = this.next.get(plan);
    return next === undefined ? plan : this.follow(next);
  }
  forget() {
    this.next.clear();
  }
}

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

/**
 * Changes how a waiting import is read or what happens to its rows, one change after another. Each
 * names the plan the owner had in view, and the server refuses it when that is no longer the plan.
 * What their own changes did in between is no surprise, with one exception: a decision about rows
 * that were read another way since is not about those that are there now.
 */
export function useChangePreview(preview: ImportPreview) {
  const { id } = preview;
  const client = useQueryClient();
  const mutationKey = ['imports', 'change', id];
  const { queryKey } = batchQuery(id);
  const all = useRef(new Steps());
  const decisions = useRef(new Steps());
  const { mutate } = useMutation({
    mutationKey,
    scope: { id: `imports.${id}` },
    mutationFn: (change: Change) => {
      const latest = client.getQueryData(queryKey);
      if (!latest || !isPreview(latest)) throw new Error('This import is no longer waiting');
      if ('decision' in change) {
        const json = { ...change.decision, expect: decisions.current.follow(change.seen) };
        return send(api.imports[':id'].rows.$patch({ param: { id }, json }));
      }
      const json = { ...change.setup(latest), expect: all.current.follow(change.seen) };
      if (json.mapping?.format === 'csv' && missingHalf(json.mapping)) {
        throw new Error('The file is read another way by now. Choose the columns again.');
      }
      return send(api.imports[':id'].setup.$put({ param: { id }, json }));
    },
    onSuccess: async (next, change) => {
      all.current.add(all.current.follow(change.seen), next.plan);
      if ('setup' in change) decisions.current.forget();
      else decisions.current.add(decisions.current.follow(change.seen), next.plan);
      // An answer that is still on its way is older than this one.
      await client.cancelQueries({ queryKey });
      show(client, next);
      if ('isAgain' in change && next.plan === change.seen) return;
      void client.invalidateQueries({ queryKey: ['imports', 'rows', id] });
    },
    onError: (error) => showRefusal(client, id, error),
  });
  const pending = useMutationState({
    filters: { mutationKey, status: 'pending' },
    select: ({ state }) => state.variables as Change,
  });
  const { plan } = preview;
  const change = useCallback(
    (made: Change) => {
      // Nothing is on its way, so what is on screen is what there is.
      if (
        made.seen === plan &&
        client.isMutating({ mutationKey: ['imports', 'change', id] }) === 0
      ) {
        for (const steps of [all, decisions]) steps.current.arrive(plan);
      }
      mutate(made);
    },
    [client, id, mutate, plan],
  );
  return {
    catchUp: useCallback(() => change({ ...again, seen: plan }), [change, plan]),
    setUp: useCallback((setup: SetupChange) => change({ setup, seen: plan }), [change, plan]),
    /** `seen` is the plan of the rows that the decision is about. */
    decide: useCallback((decision: Decision, seen: string) => change({ decision, seen }), [change]),
    /** With what is on its way to the server, so that a choice shows at once. */
    shown: pending.reduce(withChange, preview),
    isPending: pending.length > 0,
  };
}

/**
 * Has a waiting import worked out again when somebody comes back to it. The rules run when a file is
 * read, so one that was added or changed since would be left out without a word. `isFresh` says that
 * the preview is the one of now, as the server refuses a change to an older one.
 */
export function useCatchUp({ id, mapping }: ImportPreview, isFresh: boolean, catchUp: () => void) {
  const isDone = useRef(false);
  useEffect(() => {
    if (!isFresh || isDone.current) return;
    isDone.current = true;
    if (!uploaded.delete(id) && mapping) catchUp();
  }, [id, isFresh, mapping, catchUp]);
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

type UndoChoice = { id: string; json: ImportUndo };

/** `onEdited` is called when transactions were changed after the owner was asked about them. */
export function useUndoImport({ onDone, onEdited }: { onDone: () => void; onEdited: () => void }) {
  const client = useQueryClient();
  const mutationKey = ['imports', 'undo'];
  const { mutate, isPending } = useMutation({
    mutationKey,
    mutationFn: ({ id, json }: UndoChoice) =>
      send(api.imports[':id'].undo.$post({ param: { id }, json })),
    onSuccess: (batch) => {
      show(client, batch);
      toast.success('The import is undone');
      void refresh(client);
      onDone();
    },
    onError: (error) => {
      showError(error);
      if (error instanceof ApiError && error.code === 'edited_since') onEdited();
    },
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
