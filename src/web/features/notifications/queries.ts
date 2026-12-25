import { infiniteQueryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { Feature } from '@/shared/features';
import type { KindUpdate } from '@/shared/notifications';
import { api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';

/** The features whose changes can cause a notice. One that adds a kind of notice joins them. */
const causes = [
  ...(['transactions', 'transfers', 'accounts', 'categories', 'imports', 'rules'] as const),
  ...(['trackers', 'sync', 'recurring', 'goals', 'plan', 'refunds', 'data'] as const),
] satisfies Feature[];

/** For what the server finds by itself, such as in its daily look. */
const refetchInterval = 5 * 60_000;

/** The number on the bell, which every page has: one small request. */
export const unreadQuery = featureQuery({
  queryKey: ['notifications', 'unread'],
  dependsOn: causes,
  queryFn: ({ signal }) => send(api.notifications.unread.$get({}, { init: { signal } })),
  refetchInterval,
});

/** Newest first, a page at a time. */
export const noticesQuery = infiniteQueryOptions({
  queryKey: ['notifications', 'list'],
  queryFn: ({ pageParam, signal }) =>
    send(
      api.notifications.$get(
        { query: pageParam ? { cursor: pageParam } : {} },
        { init: { signal } },
      ),
    ),
  initialPageParam: null as string | null,
  getNextPageParam: (page) => page.nextCursor,
  refetchInterval,
  meta: { dependsOn: causes },
});

/** Which kinds there are, and how each is set. */
export const noticeSettingsQuery = featureQuery({
  queryKey: ['notifications', 'settings'],
  dependsOn: ['accounts'],
  queryFn: ({ signal }) => send(api.notifications.settings.$get({}, { init: { signal } })),
});

/**
 * Sends a change and is pending until what the pages show has caught up, so that nothing looks done
 * before it is. After a failure they are asked for again too: it may be down to what they showed.
 */
function useChange<Variables>(change: (variables: Variables) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: change,
    onError: (error) => toast.error(error.message),
    onSettled: () => invalidate(client, 'notifications'),
  });
}

export const useMarkNotice = () =>
  useChange(({ id, isRead }: { id: string; isRead: boolean }) =>
    send(api.notifications[':id'].$patch({ param: { id }, json: { isRead } })),
  );

/** Marks the notice and all before it, so none that came in since and was not seen. */
export const useMarkAllRead = () =>
  useChange((upTo: string) => send(api.notifications.read.$post({ json: { upTo } })));

export const usePause = () =>
  useChange((isPaused: boolean) => send(api.notifications.settings.$patch({ json: { isPaused } })));

export const useKindUpdate = () =>
  useChange(({ kind, json }: { kind: string; json: KindUpdate }) =>
    send(api.notifications.settings[':kind'].$patch({ param: { kind }, json })),
  );
