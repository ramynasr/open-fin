import { api, send } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';
import { holders } from '../records/changes';

export const payeesQuery = featureQuery({
  queryKey: ['payees', 'list'],
  dependsOn: holders,
  queryFn: () => send(api.payees.$get()),
});

/** Of those without transactions. `usedIds` are the ones that something else uses. */
export const deletePayees = (ids: string[], usedIds: string[]) => {
  const onlyUnused = usedIds.length === 0;
  const json = { ids, onlyUnused, ...(!onlyUnused && { usedIds }) };
  return send(api.payees.delete.$post({ json }));
};

export const mergePayees = (fromIds: string[], toId: string) =>
  send(api.payees.merge.$post({ json: { fromIds, toId } }));
