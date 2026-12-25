import { useQuery } from '@tanstack/react-query';
import { api, send } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';
import { plural } from '../records/parts';

export const categoriesQuery = featureQuery({
  queryKey: ['categories', 'list'],
  dependsOn: ['transactions'],
  queryFn: () => send(api.categories.$get()),
});

export const mergeCategory = (id: string, toId: string) =>
  send(api.categories[':id'].merge.$post({ param: { id }, json: { toId } }));

/**
 * Says before a merge that the plan has something for the category, which then covers all of `kept`.
 * Undefined when it has nothing.
 */
export function usePlanNote({ id, name }: { id: string; name: string }, isAsked = true) {
  const { data } = useQuery({
    ...featureQuery({
      queryKey: ['categories', 'in-plan', id],
      dependsOn: ['plan'],
      queryFn: () => send(api.categories[':id'].usage.$get({ param: { id } })),
    }),
    enabled: isAsked,
  });
  if (!data?.planned) return undefined;
  const items = plural(data.planned, 'item in your plan is', 'items in your plan are');
  return (kept: string) => `${items} for ${name}, and will cover all spending of ${kept}.`;
}
