import { useQuery } from '@tanstack/react-query';
import { useRef } from 'react';
import { api, send } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';
import { plural } from '@/web/lib/plural';

export const categoriesQuery = featureQuery({
  queryKey: ['categories', 'list'],
  dependsOn: ['transactions', 'rules', 'payees'],
  queryFn: () => send(api.categories.$get()),
});

/**
 * `merge` moves everything of a category to another one. Before that, `planNote` says that the plan has
 * something for it, which then covers all of `kept`. It is undefined when the plan has nothing.
 *
 * Once a merge is sent nothing asks for the category any more: it is gone when the pages are refreshed,
 * and its dialog is still there then.
 */
export function useMerge({ id, name }: { id: string; name: string }, isAsked: boolean) {
  // Not a state: the answer can be there, and refresh everything, before the dialog is drawn again.
  const isSent = useRef(false);
  const { data } = useQuery({
    ...featureQuery({
      queryKey: ['categories', 'in-plan', id],
      dependsOn: ['plan'],
      queryFn: () => send(api.categories[':id'].usage.$get({ param: { id } })),
    }),
    enabled: () => isAsked && !isSent.current,
  });
  const items =
    data?.planned && plural(data.planned, 'item in your plan is', 'items in your plan are');
  return {
    merge(toId: string) {
      isSent.current = true;
      return send(api.categories[':id'].merge.$post({ param: { id }, json: { toId } }));
    },
    planNote: items
      ? (kept: string) => `${items} for ${name}, and will cover all spending of ${kept}.`
      : undefined,
  };
}
