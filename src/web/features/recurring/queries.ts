import {
  keepPreviousData,
  type QueryClient,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  Occurrence,
  OccurrencePayment,
  OccurrenceQuery,
  OccurrenceUpdate,
  Series,
  SeriesCreate,
  SeriesUpdate,
} from '@/shared/recurring';
import { api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';

const dependsOn = ['transactions', 'accounts', 'payees', 'categories'] as const;

/** Every series, with the totals. */
export const seriesQuery = featureQuery({
  queryKey: ['recurring', 'series'],
  dependsOn,
  queryFn: () => send(api.recurring.$get()),
});

export const occurrencesQuery = (query: OccurrenceQuery) =>
  featureQuery({
    queryKey: ['recurring', 'occurrences', query],
    dependsOn,
    queryFn: () => send(api.recurring.occurrences.$get({ query })),
    placeholderData: keepPreviousData,
  });

/** The transactions that could pay an occurrence. */
export const paymentsQuery = (id: string, text: string) =>
  featureQuery({
    queryKey: ['recurring', 'payments', id, text],
    dependsOn,
    queryFn: () =>
      send(
        api.recurring.occurrences[':id'].payments.$get({
          param: { id },
          query: text ? { text } : {},
        }),
      ),
    placeholderData: keepPreviousData,
  });

/** Links belong to the transactions as much as to the series. What they add up to follows. */
const refresh = (client: QueryClient) => invalidate(client, 'recurring', 'transactions');

/** How long a message with a way back stays, in milliseconds. */
const undoTime = 10_000;

function offerUndo(client: QueryClient, message: string, undo: () => Promise<unknown>) {
  async function run() {
    try {
      await undo();
    } catch (error) {
      toast.error((error as Error).message);
    }
    await refresh(client);
  }
  toast(message, {
    duration: undoTime,
    action: { label: 'Undo', onClick: () => void run() },
  });
}

const one = api.recurring.occurrences[':id'];
const link = (id: string, transactionId: string) =>
  send(one.link.$post({ param: { id }, json: { transactionId } }));
const unlink = (id: string) => send(one.unlink.$post({ param: { id } }));
const restore = (id: string) => send(one.restore.$post({ param: { id } }));

/** Adds the transaction that pays an occurrence. Undoing it deletes that transaction. */
export function usePay({ id, name }: Occurrence) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (json: OccurrencePayment) => send(one.pay.$post({ param: { id }, json })),
    onSuccess({ transaction }) {
      offerUndo(client, `${name} is marked as paid`, async () => {
        if (transaction) {
          await send(api.transactions[':id'].$delete({ param: { id: transaction.id } }));
        }
      });
      return refresh(client);
    },
  });
}

/** Links a transaction to an occurrence, whichever of the two the owner started from. */
export function useLink() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, transactionId }: { id: string; transactionId: string }) =>
      link(id, transactionId),
    onSuccess({ id, name }) {
      offerUndo(client, `The transaction is linked to ${name}`, () => unlink(id));
      return refresh(client);
    },
  });
}

export function useChangeOccurrence({ id, name }: Occurrence) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (json: OccurrenceUpdate) => send(one.$patch({ param: { id }, json })),
    onSuccess() {
      toast(`${name} is changed for this date only`);
      return refresh(client);
    },
  });
}

/** What an occurrence does at once, without asking. Each can be undone. */
export function useOccurrenceActions() {
  const client = useQueryClient();
  const onError = (error: Error) => {
    toast.error(error.message);
    // It is not what the page shows any more.
    void refresh(client);
  };
  const dismiss = useMutation({
    mutationFn: ({ id }: Occurrence) => send(one.dismiss.$post({ param: { id } })),
    onSuccess({ id, name }) {
      offerUndo(client, `${name} is dismissed for this date`, () => restore(id));
      return refresh(client);
    },
    onError,
  });
  const bringBack = useMutation({
    mutationFn: ({ id }: Occurrence) => restore(id),
    onSuccess: () => refresh(client),
    onError,
  });
  const release = useMutation({
    mutationFn: ({ id }: Occurrence) => unlink(id),
    onSuccess(_, { id, name, transaction }) {
      offerUndo(client, `The transaction is no longer linked to ${name}`, async () => {
        if (transaction) await link(id, transaction.id);
      });
      return refresh(client);
    },
    onError,
  });
  return { dismiss: dismiss.mutate, restore: bringBack.mutate, unlink: release.mutate };
}

/** Adds a series, or changes the one with this id. */
export function useSaveSeries(id: string | undefined) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (json: SeriesCreate | SeriesUpdate) =>
      id
        ? send(api.recurring[':id'].$patch({ param: { id }, json }))
        : send(api.recurring.$post({ json: json as SeriesCreate })),
    onSuccess(saved) {
      toast.success(`${saved.name} is ${id ? 'changed' : 'added'}`);
      // It may have added a payee, and linked transactions.
      return invalidate(client, 'recurring', 'transactions', 'payees');
    },
  });
}

export function useEndSeries({ id, name }: Series) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => send(api.recurring[':id'].end.$post({ param: { id } })),
    onSuccess() {
      toast.success(`${name} has ended`);
      return refresh(client);
    },
  });
}

export function useDeleteSeries({ id, name }: Series, onDeleted?: () => Promise<void>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => send(api.recurring[':id'].$delete({ param: { id } })),
    async onSuccess() {
      toast.success(`${name} is deleted`);
      // First away from its page, which could not load it again.
      await onDeleted?.();
      return refresh(client);
    },
  });
}
