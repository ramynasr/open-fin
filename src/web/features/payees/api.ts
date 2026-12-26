import { api, send } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';
import { holders } from '../records/changes';

export const payeesQuery = featureQuery({
  queryKey: ['payees', 'list'],
  dependsOn: holders,
  queryFn: () => send(api.payees.$get()),
});

/** Of those without transactions. */
export const deletePayees = (ids: string[], onlyUnused: boolean) =>
  send(api.payees.delete.$post({ json: { ids, onlyUnused } }));

export const mergePayees = (fromIds: string[], toId: string) =>
  send(api.payees.merge.$post({ json: { fromIds, toId } }));
