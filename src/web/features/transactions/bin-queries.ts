import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { DeletedTransaction } from '@/shared/transactions';
import { api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';
import { countRows, nameOf, restoreAll } from './queries';

/** Everything in the bin, the last deleted first. */
export const deletedQuery = featureQuery({
  queryKey: ['transactions', 'deleted'],
  dependsOn: ['accounts', 'payees', 'attachments'],
  queryFn: () => send(api.transactions.deleted.$get()),
});

const idsOf = (rows: DeletedTransaction[]) => rows.map(({ id }) => id);

/** Names one within a sentence, and counts several. */
export function describeRows(rows: DeletedTransaction[]): string {
  const [row] = rows;
  if (!row || rows.length > 1) return countRows(rows.length);
  return row.payeeName ?? row.originalDescription ?? 'this transaction';
}

/** Brings these back. It is done once the bin no longer shows them. */
export function useRestoreDeleted() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (rows: DeletedTransaction[]) => restoreAll(idsOf(rows)),
    async onSuccess({ changed, note }, rows) {
      if (changed === 0) toast(note);
      else {
        const [row] = rows;
        const what = row && rows.length === 1 ? nameOf(row) : countRows(changed);
        toast(`${what} ${changed === 1 ? 'is' : 'are'} restored`, { description: note });
      }
      await invalidate(client, 'transactions');
    },
    onError: ({ message }) => void toast.error(message),
  });
}

/** Deletes these for good. It is done once the bin no longer shows them. */
export function usePurge() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (rows: DeletedTransaction[]) =>
      send(api.transactions.deleted.purge.$post({ json: { ids: idsOf(rows) } })),
    async onSuccess({ purged, kept }) {
      const description =
        kept > 0
          ? `${countRows(kept)} ${kept === 1 ? 'stays' : 'stay'}, because your bank may have posted ${kept === 1 ? 'it' : 'them'} since. Decide about that first, under Settings, Connections.`
          : undefined;
      const title = purged > 0 ? `${countRows(purged)} deleted for good` : 'Nothing was deleted';
      toast(title, { description });
      await invalidate(client, 'transactions', 'attachments');
    },
    onError: ({ message }) => void toast.error(message),
  });
}
