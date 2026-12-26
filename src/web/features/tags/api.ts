import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { Usage } from '@/shared/records';
import { api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';
import { clashIn } from '../records/changes';

export const tagsQuery = featureQuery({
  queryKey: ['tags', 'list'],
  dependsOn: ['transactions'],
  queryFn: () => send(api.tags.$get()),
});

/** `inBin` is how many transactions in the bin the owner was told of. */
export const deleteTag = (id: string, { inBin }: Usage) =>
  send(api.tags[':id'].$delete({ param: { id }, query: { inBin: `${inBin}` } }));

export const mergeTags = (fromIds: string[], toId: string) =>
  send(api.tags.merge.$post({ json: { fromIds, toId } }));

const createTagKey = ['tags', 'create'];

/**
 * For `onCreate` of `TagPicker`: creates a tag and gives its id once the pickers know it, or null
 * when that failed, which it tells the owner. A name that differs from that of another tag only by
 * case or accents gives that tag.
 */
export function useCreateTag() {
  const client = useQueryClient();
  const { mutateAsync } = useMutation({
    mutationKey: createTagKey,
    async mutationFn(name: string): Promise<string | null> {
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
    },
  });
  return mutateAsync;
}

/**
 * Whether a tag is still being made. A picker has it once that is done, so a form with one waits:
 * `submitDisabled={useIsCreatingTag()}`. Saved before, the record would go without the tag.
 */
export const useIsCreatingTag = () => useIsMutating({ mutationKey: createTagKey }) > 0;
