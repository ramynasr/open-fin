import { api, send } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';

export const categoriesQuery = featureQuery({
  queryKey: ['categories', 'list'],
  dependsOn: ['transactions'],
  queryFn: () => send(api.categories.$get()),
});

export const mergeCategory = (id: string, toId: string) =>
  send(api.categories[':id'].merge.$post({ param: { id }, json: { toId } }));
