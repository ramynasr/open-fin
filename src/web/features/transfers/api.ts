import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { TransferRejection } from '@/shared/transfers';
import { api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';

const dependsOn = ['transactions', 'accounts', 'categories', 'payees'] as const;

export const suggestionsQuery = () =>
  featureQuery({
    queryKey: ['transfers', 'suggestions'],
    dependsOn,
    queryFn: ({ signal }) => send(api.transfers.suggestions.$get({}, { init: { signal } })),
  });

/** The line that needs another side, as far as it is filled in. */
export interface OwnSide {
  accountId: string | null;
  amount: number | null;
  date: string | null;
}

/** What is there already in another account that could be the other side. */
export const candidatesQuery = ({ accountId, amount, date }: OwnSide, otherId: string | null) => {
  const query = {
    accountId: otherId ?? '',
    ownAccountId: accountId ?? '',
    amount: String(amount ?? 0),
    date: date ?? '',
  };
  return featureQuery({
    queryKey: ['transfers', 'candidates', query],
    dependsOn,
    enabled: !!otherId && !!accountId && !!amount && !!date && otherId !== accountId,
    queryFn: ({ signal }) => send(api.transfers.candidates.$get({ query }, { init: { signal } })),
  });
};

const refresh = (client: QueryClient) => invalidate(client, 'transfers', 'transactions');

interface Callbacks {
  onSaved?: () => void;
}

/** Links two lines that are there already. */
export function useLinkLines() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ lineIds }: Callbacks & { lineIds: [string, string] }) =>
      send(api.transfers.$post({ json: { lineIds } })),
    async onSuccess(_, { onSaved }) {
      toast.success('Linked as a transfer');
      onSaved?.();
      await refresh(client);
    },
    onError: (error) => toast.error(error.message),
  });
}

export function useUnlink() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: Callbacks & { id: string }) =>
      send(api.transfers[':id'].$delete({ param: { id } })),
    onSuccess(_, { onSaved }) {
      toast('Unlinked. Both sides are still transfers, and each can change by itself.');
      onSaved?.();
      void refresh(client);
    },
    onError: (error) => toast.error(error.message),
  });
}

/** Turns a suggestion down for good, and offers to take that back for a moment. */
export function useRejectPair() {
  const client = useQueryClient();
  const undo = async (json: TransferRejection) => {
    try {
      await send(api.transfers.rejections.undo.$post({ json }));
    } catch (error) {
      toast.error((error as Error).message);
    }
    await refresh(client);
  };
  return useMutation({
    mutationFn: ({ pair }: Callbacks & { pair: TransferRejection }) =>
      send(api.transfers.rejections.$post({ json: pair })),
    async onSuccess(_, { pair, onSaved }) {
      toast('These two will not be suggested again', {
        action: { label: 'Undo', onClick: () => void undo(pair) },
      });
      onSaved?.();
      await refresh(client);
    },
    onError: (error) => toast.error(error.message),
  });
}
