import { api, send } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';

export const payeesQuery = featureQuery({
  queryKey: ['payees', 'list'],
  dependsOn: ['transactions', 'categories'],
  queryFn: () => send(api.payees.$get()),
});

export const mergePayees = (fromIds: string[], toId: string) =>
  send(api.payees.merge.$post({ json: { fromIds, toId } }));
