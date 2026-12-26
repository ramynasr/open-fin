import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ClientResponse } from 'hono/client';
import { toast } from 'sonner';
import { backupType, type CheckedBackup } from '@/shared/data';
import { api, send } from '@/web/lib/api';
import { fetchData } from '@/web/lib/data-version';
import { featureQuery, invalidate } from '@/web/lib/invalidation';

export const replacedQuery = featureQuery({
  queryKey: ['data', 'replaced'],
  dependsOn: [],
  queryFn: () => send(api.data.replaced.$get()),
  // These are files and not records, so nothing tells that they changed elsewhere.
  refetchOnWindowFocus: true,
});

export const attachmentUsageQuery = featureQuery({
  queryKey: ['attachments', 'usage'],
  dependsOn: ['transactions', 'imports'],
  queryFn: () => send(api.attachments.usage.$get()),
});

export function useDeleteFilesOfDeleted(onDeleted: () => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => send(api.attachments['of-deleted'].$delete()),
    onSuccess: () => {
      toast.success('The files of deleted transactions are deleted');
      onDeleted();
    },
    onError: (error) => toast.error(error.message),
    onSettled: () => invalidate(client, 'attachments'),
  });
}

/** Where the records to check come from: a file, or the ones an earlier restore replaced. */
export type Source = { file: File } | { replacedId: string };

/** Has the server check records that are to be restored. Nothing is replaced yet. */
export const useCheckBackup = () =>
  useMutation({
    mutationFn: (source: Source): Promise<CheckedBackup> => {
      if ('replacedId' in source) {
        const param = { id: source.replacedId };
        return send(api.data.replaced[':id'].check.$post({ param }));
      }
      // The typed client only sends JSON and forms.
      const request = fetchData('/api/data/restore', {
        method: 'POST',
        headers: { 'content-type': backupType },
        body: source.file,
      });
      return send(request as Promise<ClientResponse<CheckedBackup, 201, 'json'>>);
    },
  });

/** When a restore was done from this page, for as long as it is open. Never asked for: `useRestore` says it. */
export const restoredQuery = featureQuery({
  queryKey: ['data', 'restored'],
  dependsOn: [],
  queryFn: (): Date | null => null,
  enabled: false,
  gcTime: Number.POSITIVE_INFINITY,
});

/** The answer comes from the restored records, on which `useReplacements` loads every page anew. */
export function useRestore() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => send(api.data.restore[':id'].$post({ param: { id } })),
    onSuccess: () => void client.setQueryData(restoredQuery.queryKey, new Date()),
    onError: (error) => toast.error(error.message),
  });
}

/** Has the server delete the copy it checked. It would do so by itself before the next one. */
export const giveUpRestore = () => void send(api.data.restore.$delete()).catch(() => {});

export function useDeleteReplaced(onDeleted: () => void) {
  const client = useQueryClient();
  return useMutation({
    async mutationFn(id: string) {
      await send(api.data.replaced[':id'].$delete({ param: { id } }));
      return { id };
    },
    onSuccess: () => {
      toast.success('The replaced records are deleted');
      onDeleted();
    },
    onError: (error) => toast.error(error.message),
    onSettled: () => invalidate(client, 'data'),
  });
}
