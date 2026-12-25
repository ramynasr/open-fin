import {
  keepPreviousData,
  type QueryClient,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  Refund,
  RefundCreate,
  RefundLink,
  RefundUnlink,
  RefundUpdate,
} from '@/shared/refunds';
import { ApiError, api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';

const dependsOn = ['transactions', 'accounts', 'payees', 'categories'] as const;

export const refundsQuery = featureQuery({
  queryKey: ['refunds', 'list'],
  dependsOn,
  queryFn: () => send(api.refunds.$get()),
});

/** The credits that could be a refund: what is suggested, or everything with this text. */
export const creditsQuery = (id: string, text: string) =>
  featureQuery({
    queryKey: ['refunds', 'credits', id, text],
    dependsOn,
    queryFn: () =>
      text
        ? send(api.refunds[':id'].credits.$get({ param: { id }, query: { text } }))
        : send(api.refunds[':id'].suggestions.$get({ param: { id } })),
    placeholderData: keepPreviousData,
  });

/** What a refund goes by. */
export const refundName = ({ payeeName }: Pick<Refund, 'payeeName'>) => payeeName ?? 'No payee';

const one = api.refunds[':id'];
const link = (id: string, json: RefundLink) => send(one.link.$post({ param: { id }, json }));
const unlink = (id: string, json: RefundUnlink) => send(one.unlink.$post({ param: { id }, json }));

/** Says in a dialog why a change was refused, and what to do when it shows the refund as it was. */
export const whyRefused = (error: Error): string =>
  error instanceof ApiError && error.code === 'refund_changed'
    ? `${error.message}. Close this and open it again to see how it is now.`
    : error.message;

/** A link can file the credit, so what shows transactions is out of date as well. */
const refresh = (client: QueryClient) => invalidate(client, 'refunds', 'transactions', 'payees');

/** How long a message that the owner has to act on stays, in milliseconds. */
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

/** Adds a refund, or changes the one that is given, as it was shown. */
export function useSaveRefund(refund?: Refund) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (json: RefundCreate | Omit<RefundUpdate, 'version'>) =>
      refund
        ? send(one.$patch({ param: { id: refund.id }, json: { ...json, version: refund.version } }))
        : send(api.refunds.$post({ json: json as RefundCreate })),
    onSuccess(saved) {
      toast.success(`The refund from ${refundName(saved)} is ${refund ? 'changed' : 'added'}`);
      void refresh(client);
    },
    // What was refused is usually not what the page shows any more. The form says why.
    onError: () => void refresh(client),
  });
}

export function useDeleteRefund({ id, version, payeeName }: Refund) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => send(one.$delete({ param: { id }, json: { version } })),
    onSuccess: () => {
      toast.success(`The refund from ${refundName({ payeeName })} is deleted`);
      void refresh(client);
    },
    onError(error) {
      toast.error(error.message);
      void refresh(client);
    },
  });
}

export function useLinkCredit({ id, version, payeeName }: Refund) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (json: Pick<RefundLink, 'transactionId' | 'fileCredit'>) =>
      link(id, { ...json, version }),
    onSuccess(received) {
      offerUndo(client, `The refund from ${refundName({ payeeName })} is received`, () =>
        unlink(id, { version: received.version, isUndo: true }),
      );
      void refresh(client);
    },
    onError: () => void refresh(client),
  });
}

export function useUnlinkCredit() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, version }: Refund) => unlink(id, { version, isUndo: false }),
    onSuccess({ version }, { id, credit, payeeName }) {
      offerUndo(
        client,
        `The refund from ${refundName({ payeeName })} is expected again`,
        async () => {
          if (credit) await link(id, { transactionId: credit.id, version, fileCredit: false });
        },
      );
      return refresh(client);
    },
    onError(error) {
      toast.error(error.message);
      void refresh(client);
    },
  });
}
