import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ClientResponse } from 'hono/client';
import { type Attachment, attachmentUploadType, maxAttachmentBytes } from '@/shared/attachments';
import { ApiError, api, send } from '@/web/lib/api';
import { fetchData, type Records, recordsNow } from '@/web/lib/data-version';
import { featureQuery, invalidate } from '@/web/lib/invalidation';

export const attachmentsQuery = (transactionId: string) =>
  featureQuery({
    queryKey: ['attachments', transactionId],
    dependsOn: [],
    queryFn: () => send(api.attachments.$get({ query: { transaction: transactionId } })),
  });

function upload(transactionId: string, file: File, { headers }: Records): Promise<Attachment> {
  // The server would refuse it too, but only after all of it was sent.
  if (file.size > maxAttachmentBytes) {
    throw new ApiError(413, 'too_large', 'This file is too large. Files can have 20 MB.');
  }
  const query = new URLSearchParams({ transaction: transactionId, name: file.name });
  // The typed client only sends JSON and forms.
  const request = fetchData(`/api/attachments?${query}`, {
    method: 'POST',
    headers: { ...headers, 'content-type': attachmentUploadType },
    body: file,
  });
  return send(request as Promise<ClientResponse<Attachment, 201, 'json'>>);
}

/** Attaches files one after another. One that is refused does not stop the others. */
export function useAttach(transactionId: string, onRefused: (refused: string[]) => void) {
  const client = useQueryClient();
  return useMutation({
    async mutationFn(files: File[]) {
      const records = recordsNow();
      const refused: string[] = [];
      for (const file of files) {
        try {
          await upload(transactionId, file, records);
        } catch (error) {
          refused.push(`${file.name}: ${(error as Error).message}`);
        }
      }
      return refused;
    },
    onSuccess: (refused) => {
      if (refused.length > 0) onRefused(refused);
    },
    onSettled: () => invalidate(client, 'attachments'),
  });
}

export function useDeleteAttachment(onDeleted: () => void, onFailed: (message: string) => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => send(api.attachments[':id'].$delete({ param: { id } })),
    onSuccess: onDeleted,
    onError: ({ message }) => onFailed(message),
    onSettled: () => invalidate(client, 'attachments'),
  });
}
