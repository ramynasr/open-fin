import { infiniteQueryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { Feature } from '@/shared/features';
import type { KindUpdate } from '@/shared/notifications';
import { ApiError, api, send } from '@/web/lib/api';
import { recordsNow } from '@/web/lib/data-version';
import { featureQuery, invalidate } from '@/web/lib/invalidation';
import { useOnePress } from '@/web/lib/use-one-press';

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
  isBackground: true,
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
 * A double press sends one request. `onRefused` is for a form, which says itself why it failed.
 */
function useChange<Variables>(
  change: (variables: Variables) => Promise<unknown>,
  onRefused: (error: Error) => void = (error) => toast.error(error.message),
) {
  const client = useQueryClient();
  const { press } = useOnePress();
  const mutation = useMutation({
    mutationFn: change,
    onError: onRefused,
    onSettled: () => invalidate(client, 'notifications'),
  });
  const mutate: typeof mutation.mutate = (...change) => press(() => mutation.mutate(...change));
  return { ...mutation, mutate };
}

export const useMarkNotice = () =>
  useChange(({ id, isRead }: { id: string; isRead: boolean }) =>
    send(api.notifications[':id'].$patch({ param: { id }, json: { isRead } })),
  );

/**
 * Marks the notices on the page and all before them, so none that came in since and was not seen.
 * Old ones are cleared away now and then. When the newest on the page is among them, the next one
 * that is still there takes its place.
 */
export const useMarkAllRead = () =>
  useChange(async (seen: string[]) => {
    const [newest] = seen;
    if (newest === undefined) return;
    const records = recordsNow();
    const mark = (upTo: string) => send(api.notifications.read.$post({ json: { upTo } }, records));
    try {
      await mark(newest);
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) throw error;
      const { items } = await send(api.notifications.$get({ query: { limit: '200' } }, records));
      const next = items.find(({ id }) => seen.includes(id));
      if (next) await mark(next.id);
    }
  });

export const usePause = () =>
  useChange((isPaused: boolean) => send(api.notifications.settings.$patch({ json: { isPaused } })));

/** Whether a change was refused because the settings are no longer as they were shown. */
export const isOutdated = (error: Error | null) =>
  error instanceof ApiError && error.code === 'settings_outdated';

export const useKindUpdate = (onRefused?: (error: Error) => void) =>
  useChange(
    ({ kind, json }: { kind: string; json: KindUpdate }) =>
      send(api.notifications.settings[':kind'].$patch({ param: { kind }, json })),
    onRefused,
  );
