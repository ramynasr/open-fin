import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';
import { clashIn } from '../records/changes';

export const tagsQuery = featureQuery({
  queryKey: ['tags', 'list'],
  dependsOn: ['transactions'],
  queryFn: () => send(api.tags.$get()),
});

export const mergeTags = (fromIds: string[], toId: string) =>
  send(api.tags.merge.$post({ json: { fromIds, toId } }));

/**
 * For `onCreate` of `TagPicker`: creates a tag and gives its id once the pickers know it, or null
 * when that failed, which it tells the owner. A name that differs from that of another tag only by
 * case or accents gives that tag.
 */
export function useCreateTag() {
  const client = useQueryClient();
  return async (name: string): Promise<string | null> => {
    try {
      const { id } = await send(api.tags.$post({ json: { name } }));
      await invalidate(client, 'tags', 'reference');
      return id;
    } catch (error) {
      const existing = clashIn(error as Error);
      if (existing) {
        // It can be new to this page, for example when it was made in another tab.
        await invalidate(client, 'tags', 'reference');
        return existing.id;
      }
      toast.error((error as Error).message);
      return null;
    }
  };
}
