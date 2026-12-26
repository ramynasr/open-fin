import type { Usage } from '@/shared/records';
import { api, send } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';
import { holders } from '../records/changes';
import type { ToldOfMany } from '../records/dialogs';

export const payeesQuery = featureQuery({
  queryKey: ['payees', 'list'],
  dependsOn: holders,
  queryFn: () => send(api.payees.$get()),
});

/** `inBin` is how many transactions in the bin the owner was told of. */
export const deletePayee = (id: string, { inBin = 0 }: Usage) => {
  const query = inBin > 0 ? { inBin: `${inBin}` } : {};
  return send(api.payees[':id'].$delete({ param: { id }, query }));
};

/** Of those without transactions. */
export const deletePayees = (ids: string[], { usedIds, inBin }: ToldOfMany) => {
  const onlyUnused = usedIds.length === 0;
  const json = { ids, onlyUnused, ...(!onlyUnused && { usedIds }), ...(inBin > 0 && { inBin }) };
  return send(api.payees.delete.$post({ json }));
};

export const mergePayees = (fromIds: string[], toId: string) =>
  send(api.payees.merge.$post({ json: { fromIds, toId } }));
