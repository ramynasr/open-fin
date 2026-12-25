import {
  keepPreviousData,
  type QueryClient,
  type UseMutationResult,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import type {
  DetectedSeries,
  Occurrence,
  OccurrenceList,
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

/** What a transaction pays, or could pay. */
export const linksQuery = (transactionId: string) =>
  featureQuery({
    queryKey: ['recurring', 'links', transactionId],
    dependsOn,
    queryFn: () => send(api.recurring.transactions[':id'].$get({ param: { id: transactionId } })),
  });

/** What seems to repeat and is no series yet. */
export const detectedQuery = featureQuery({
  queryKey: ['recurring', 'detected'],
  dependsOn,
  queryFn: () => send(api.recurring.detected.$get()),
});

/** Links belong to the transactions as much as to the series. What they add up to follows. */
const refresh = (client: QueryClient) => invalidate(client, 'recurring', 'transactions');

/** What the server refuses is usually not what the page shows any more. */
const useRefresh = () => {
  const client = useQueryClient();
  return () => void refresh(client);
};

/** For a dialog that closes when it is sent, and so has no place for the message. */
function useFailure() {
  const refresh = useRefresh();
  return (error: Error) => {
    toast.error(error.message);
    refresh();
  };
}

/** How long a message with a way back stays, in milliseconds. */
const undoTime = 10_000;

function offerUndo(client: QueryClient, message: string, undo: () => Promise<unknown>) {
  // The button can still be pressed while the message fades out.
  let isUsed = false;
  async function run() {
    if (isUsed) return;
    isUsed = true;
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

/**
 * For a form or a question that is sent once. A mutation only says a moment later that it has begun,
 * and until then another press would send it again, and Escape would close what is on its way.
 */
export function useSendOnce<Answer, Values>(
  mutation: UseMutationResult<Answer, Error, Values, unknown>,
) {
  // The first holds back a press in the same moment, and the second is for what is drawn.
  const wasSent = useRef(false);
  const [isSent, setSent] = useState(false);
  function send(
    values: Values,
    { onSuccess, onSettled }: { onSuccess?: () => void; onSettled?: () => void } = {},
  ) {
    if (wasSent.current) return;
    wasSent.current = true;
    setSent(true);
    mutation.mutate(values, {
      onSuccess,
      onSettled() {
        wasSent.current = false;
        setSent(false);
        onSettled?.();
      },
    });
  }
  return { isSending: isSent || mutation.isPending, error: mutation.error, send };
}

const one = api.recurring.occurrences[':id'];
const link = (id: string, transactionId: string) =>
  send(one.link.$post({ param: { id }, json: { transactionId } }));
/** Refused when something else pays it by now. */
const unlink = (id: string, transactionId: string | undefined) =>
  send(one.unlink.$post({ param: { id }, query: { transactionId } }));
const restore = (id: string) => send(one.restore.$post({ param: { id } }));

/*
 * A dialog does not wait until the lists are up to date: it would stay locked for as long. What is
 * done in a list does, so that nothing is done twice to a row that shows what it was.
 */

/** Adds what pays an occurrence. Undoing it deletes that, and leaves what was there as it was. */
export function usePay({ id, name }: Occurrence) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (json: OccurrencePayment) => send(one.pay.$post({ param: { id }, json })),
    onSuccess({ transaction, undo: { addedIds, linked } }) {
      offerUndo(client, `${name} is marked as paid`, async () => {
        if (linked) await send(api.transfers.undo.$post({ json: linked }));
        const ids = [...(transaction ? [transaction.id] : []), ...addedIds];
        await send(api.transactions.bulk.delete.$post({ json: { target: { kind: 'rows', ids } } }));
      });
      void refresh(client);
    },
    onError: useRefresh(),
  });
}

/** Links a transaction to an occurrence, whichever of the two the owner started from. */
export function useLink() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, transactionId }: { id: string; transactionId: string }) =>
      link(id, transactionId),
    onSuccess({ id, name }, { transactionId }) {
      offerUndo(client, `The transaction is linked to ${name}`, () => unlink(id, transactionId));
      void refresh(client);
    },
    onError: useRefresh(),
  });
}

export function useChangeOccurrence({ id, name }: Occurrence) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (json: OccurrenceUpdate) => send(one.$patch({ param: { id }, json })),
    onSuccess() {
      toast(`${name} is changed for this date only`);
      void refresh(client);
    },
    onError: useRefresh(),
  });
}

/** What an occurrence does at once, without asking. Each can be undone. */
export function useOccurrenceActions() {
  const client = useQueryClient();
  const onError = useFailure();
  /** The ones something is being done to, until the lists show it. */
  const busy = useRef(new Set<string>());
  const onSettled = (_: unknown, __: unknown, { id }: Occurrence) => void busy.current.delete(id);
  const dismiss = useMutation({
    mutationFn: ({ id }: Occurrence) => send(one.dismiss.$post({ param: { id } })),
    onSuccess({ id, name }) {
      offerUndo(client, `${name} is dismissed for this date`, () => restore(id));
      return refresh(client);
    },
    onError,
    onSettled,
  }).mutate;
  const bringBack = useMutation({
    mutationFn: ({ id }: Occurrence) => restore(id),
    onSuccess: () => refresh(client),
    onError,
    onSettled,
  }).mutate;
  const release = useMutation({
    mutationFn: ({ id, transaction }: Occurrence) => unlink(id, transaction?.id),
    onSuccess(_, { id, name, transaction }) {
      offerUndo(client, `The transaction is no longer linked to ${name}`, async () => {
        if (transaction) await link(id, transaction.id);
      });
      return refresh(client);
    },
    onError,
    onSettled,
  }).mutate;
  const start = useCallback((mutate: (occurrence: Occurrence) => void, occurrence: Occurrence) => {
    if (busy.current.has(occurrence.id)) return;
    busy.current.add(occurrence.id);
    mutate(occurrence);
  }, []);
  return {
    dismiss: useCallback((each: Occurrence) => start(dismiss, each), [start, dismiss]),
    restore: useCallback((each: Occurrence) => start(bringBack, each), [start, bringBack]),
    unlink: useCallback((each: Occurrence) => start(release, each), [start, release]),
  };
}

/** What was dismissed is not found again, unless that is undone. */
export function useDismissDetected() {
  const client = useQueryClient();
  const again = () => invalidate(client, 'recurring');
  const busy = useRef(new Set<string>());
  const { mutate } = useMutation({
    mutationFn: ({ key }: DetectedSeries) =>
      send(api.recurring.detected.dismiss.$post({ json: { key } })),
    onSuccess(_, { key, payeeName }) {
      offerUndo(client, `${payeeName} is not proposed again`, () =>
        send(api.recurring.detected.restore.$post({ json: { key } })),
      );
      return again();
    },
    onError(error) {
      toast.error(error.message);
      void again();
    },
    onSettled: (_, __, { key }) => void busy.current.delete(key),
  });
  return useCallback(
    (found: DetectedSeries) => {
      if (busy.current.has(found.key)) return;
      busy.current.add(found.key);
      mutate(found);
    },
    [mutate],
  );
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
      void invalidate(client, 'recurring', 'transactions', 'payees');
    },
    onError: useRefresh(),
  });
}

export function useEndSeries({ id, name }: Series) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => send(api.recurring[':id'].end.$post({ param: { id } })),
    onSuccess() {
      toast.success(`${name} has ended`);
      void refresh(client);
    },
    onError: useFailure(),
  });
}

export function useDeleteSeries({ id, name }: Series, onDeleted?: () => Promise<void>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => send(api.recurring[':id'].$delete({ param: { id } })),
    async onSuccess() {
      toast.success(`${name} is deleted`);
      // First away from its page, which would say that there is no such series.
      await onDeleted?.();
      // Whoever goes back to it before the lists are here again must not find it.
      client.setQueryData(
        seriesQuery.queryKey,
        (list) => list && { ...list, series: list.series.filter((each) => each.id !== id) },
      );
      client.setQueriesData<OccurrenceList>(
        { queryKey: ['recurring', 'occurrences'] },
        (list) =>
          list && {
            ...list,
            occurrences: list.occurrences.filter(({ seriesId }) => seriesId !== id),
          },
      );
      void refresh(client);
    },
    onError: useFailure(),
  });
}
