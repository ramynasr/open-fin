import { useQueryClient } from '@tanstack/react-query';
import type { ClientResponse } from 'hono/client';
import { toast } from 'sonner';
import { send } from '@/web/lib/api';
import { invalidate } from '@/web/lib/invalidation';

/**
 * Creates a tag for a `TagPicker`. It stands in for the hook of the tags feature, whose endpoint
 * the typed client does not know yet; use that one here once it is there.
 */
export function useCreateTag() {
  const client = useQueryClient();
  return async (name: string): Promise<string | null> => {
    try {
      const request = fetch('/api/tags', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const tag = await send(request as Promise<ClientResponse<{ id: string }, 201, 'json'>>);
      await invalidate(client, 'tags');
      return tag.id;
    } catch (error) {
      toast.error((error as Error).message);
      return null;
    }
  };
}
