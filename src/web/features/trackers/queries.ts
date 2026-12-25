import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { today } from '@/shared/dates';
import type { Tracker, TrackerCreate, TrackerUpdate } from '@/shared/trackers';
import { api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';

const dependsOn = [
  'transactions',
  'accounts',
  'categories',
  'tags',
  'payees',
  'attachments',
] as const;

/** Every tracker with its figures of this month. The day is in the key, because they move with it. */
export const trackersQuery = () =>
  featureQuery({
    queryKey: ['trackers', 'list', today()],
    dependsOn,
    queryFn: () => send(api.trackers.$get()),
  });

export const trackerQuery = (id: string) =>
  featureQuery({
    queryKey: ['trackers', 'detail', id, today()],
    dependsOn,
    queryFn: () => send(api.trackers[':id'].$get({ param: { id } })),
  });

/** Adds a tracker, or changes the one with this id. */
export function useSaveTracker(id: string | undefined, onSaved: () => void) {
  const client = useQueryClient();
  return useMutation({
    // A changed form sends less, but always a name.
    mutationFn: async ({ json }: { json: TrackerCreate | TrackerUpdate; name: string }) => {
      if (id) await send(api.trackers[':id'].$patch({ param: { id }, json }));
      else await send(api.trackers.$post({ json: json as TrackerCreate }));
    },
    onSuccess: (_, { name }) => {
      toast.success(`${name} is ${id ? 'saved' : 'added'}`);
      onSaved();
      return invalidate(client, 'trackers');
    },
  });
}

/** `onDeleted` leaves a page about the tracker, before that page would ask for it again. */
export function useDeleteTracker(
  { id, name }: Pick<Tracker, 'id' | 'name'>,
  onDeleted: () => Promise<void>,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => send(api.trackers[':id'].$delete({ param: { id } })),
    onSuccess: async () => {
      toast.success(`${name} is deleted`);
      await onDeleted();
      // Back must not show it once more.
      client.removeQueries({ queryKey: ['trackers', 'detail', id] });
      void client.invalidateQueries({ queryKey: trackersQuery().queryKey });
    },
    onError: ({ message }) => toast.error(message),
  });
}

/** `onMoved` is called once the trackers are in their new order on the page. */
export function useMoveTracker(onMoved: (id: string) => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, to }: { id: string; to: 'earlier' | 'later' }) =>
      send(api.trackers[':id'].move.$post({ param: { id }, json: { to } })),
    onSuccess: async (_, { id }) => {
      await invalidate(client, 'trackers');
      onMoved(id);
    },
    onError: ({ message }) => toast.error(message),
  });
}
