import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { TransferRejection, TransferUndo } from '@/shared/transfers';
import { api, send } from '@/web/lib/api';
import type { Records } from '@/web/lib/data-version';
import { featureQuery, invalidate } from '@/web/lib/invalidation';
import { undoTime } from '../transactions/queries';

const dependsOn = ['transactions', 'accounts', 'categories', 'payees'] as const;

export const suggestionsQuery = () =>
  featureQuery({
    queryKey: ['transfers', 'suggestions'],
    dependsOn,
    queryFn: ({ signal }) => send(api.transfers.suggestions.$get({}, { init: { signal } })),
  });

/** The line that needs another side, as far as it is filled in. */
export interface OwnSide {
  /** Null while it is not stored. */
  lineId: string | null;
  accountId: string | null;
  amount: number | null;
  date: string | null;
}

/** Nothing is asked while something is missing: then nothing could be the other side. */
const isComplete = ({ accountId, amount, date }: OwnSide, otherId: string | null) =>
  !!otherId && !!accountId && !!amount && !!date && otherId !== accountId;

const queryOf = ({ lineId, accountId, amount, date }: OwnSide, otherId: string | null) => ({
  accountId: otherId ?? '',
  ownAccountId: accountId ?? '',
  amount: String(amount ?? 0),
  date: date ?? '',
  ...(lineId && { lineId }),
});
const askCandidates = (
  own: OwnSide,
  otherId: string | null,
  options: Records | { init: { signal: AbortSignal } },
) => send(api.transfers.candidates.$get({ query: queryOf(own, otherId) }, options));

/** What is there already in another account that could be the other side. */
export const candidatesQuery = (own: OwnSide, otherId: string | null) =>
  featureQuery({
    queryKey: ['transfers', 'candidates', queryOf(own, otherId)],
    dependsOn,
    enabled: isComplete(own, otherId),
    queryFn: ({ signal }) => askCandidates(own, otherId, { init: { signal } }),
  });

/**
 * Asks again, because what the form shows may be of a moment before the last change, and shows the
 * answer. Not through the query, whose request ends when the form moves on to another question.
 */
export async function readCandidates(
  client: QueryClient,
  own: OwnSide,
  otherId: string | null,
  records: Records,
) {
  if (!isComplete(own, otherId)) return;
  const found = await askCandidates(own, otherId, records);
  client.setQueryData(candidatesQuery(own, otherId).queryKey, found);
}

const refresh = (client: QueryClient) => invalidate(client, 'transfers', 'transactions');

/** Offers for a moment to take back what was done to a pair. */
const offerUndo = (
  client: QueryClient,
  onUndo: (() => void) | undefined,
  undo: () => Promise<unknown>,
) => {
  // The button can still be pressed while the message goes away.
  let isDone = false;
  return {
    duration: undoTime,
    action: {
      label: 'Undo',
      async onClick() {
        if (isDone) return;
        isDone = true;
        onUndo?.();
        try {
          await undo();
        } catch (error) {
          toast.error((error as Error).message);
        }
        await refresh(client);
      },
    },
  };
};

interface PairCallbacks {
  /** Names the pair in the message, for where several can be meant. */
  name?: string;
  /** Runs when the owner takes it back, before that is saved. */
  onUndo?: () => void;
}

/** Links two lines that are there already. It is done once every list shows the result. */
export function useLinkLines() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ lineIds }: PairCallbacks & { lineIds: [string, string] }) =>
      send(api.transfers.$post({ json: { lineIds } })),
    async onSuccess(before: TransferUndo, { name, onUndo }) {
      const undo = () => send(api.transfers.undo.$post({ json: before }));
      toast.success('Linked as a transfer', {
        description: name,
        ...offerUndo(client, onUndo, undo),
      });
      await refresh(client);
    },
    onError: (error) => toast.error(error.message),
  });
}

export function useUnlink() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: { id: string; onSaved: () => void }) =>
      send(api.transfers[':id'].$delete({ param: { id } })),
    onSuccess(_, { onSaved }) {
      toast('Unlinked. Both sides are still transfers, and each can change by itself.');
      onSaved();
      void refresh(client);
    },
    onError: (error) => toast.error(error.message),
  });
}

/** Turns a suggestion down for good. It is done once every list shows the result. */
export function useRejectPair() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ pair }: PairCallbacks & { pair: TransferRejection }) =>
      send(api.transfers.rejections.$post({ json: pair })),
    async onSuccess(_, { pair, name, onUndo }) {
      const undo = () => send(api.transfers.rejections.undo.$post({ json: pair }));
      toast('These two will not be suggested again', {
        description: name,
        ...offerUndo(client, onUndo, undo),
      });
      await refresh(client);
    },
    onError: (error) => toast.error(error.message),
  });
}
