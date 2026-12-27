import { useQuery } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useRef } from 'react';
import type { Transaction } from '@/shared/transactions';
import { Button } from '@/web/components/ui/button';
import { ApiError, api, send } from '@/web/lib/api';
import { focusPage } from '../accounts/use-kept-focus';
import type { useTransactionEditor } from './use-transaction-editor';

interface LinkedTransactionProps {
  id: string;
  editor: Pick<ReturnType<typeof useTransactionEditor>, 'expect' | 'isOpen'>;
  /** It is found, or nobody waits for it any more. */
  onDone: () => void;
  onDismiss: () => void;
}

/** One that fades out is as good as gone, and a popover, which has the same role, is no form to lose. */
const hasNoDialog = () =>
  !document.querySelector('[role$=dialog][data-open]:not([data-slot=popover-content])');

/**
 * Opens the transaction that a link to the register names, which may be in no list. It is asked for
 * each time: one that was deleted has to show as missing, whatever is still in memory. Whoever opens
 * something else meanwhile keeps that: the link is dropped.
 */
export function LinkedTransaction({ id, editor, onDone, onDismiss }: LinkedTransactionProps) {
  const { data, error, isFetching, refetch } = useQuery({
    // Not under the name of a feature: a change to the transaction must not open it once more.
    queryKey: ['linked-transaction', id],
    queryFn: ({ signal }) =>
      send(api.transactions[':id'].$get({ param: { id } }, { init: { signal } })),
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const answer = useRef<ReturnType<typeof editor.expect>>(null);
  const ask = useEffectEvent(() => {
    answer.current = editor.expect(hasNoDialog);
  });
  // Also when it is tried again.
  useEffect(() => {
    if (isFetching) ask();
  }, [isFetching]);
  const show = useEffectEvent((found: Transaction) => {
    // Whoever closes the dialog goes on from the page, because what they pressed is gone.
    if (answer.current?.show(found)) focusPage();
    onDone();
  });
  useEffect(() => {
    if (data) show(data);
  }, [data]);
  const isInterrupted = editor.isOpen && isFetching;
  const drop = useEffectEvent(onDone);
  useEffect(() => {
    if (isInterrupted) drop();
  }, [isInterrupted]);

  if (!error) {
    return (
      <p role="status" className="mb-3 text-muted-foreground">
        Opening the transaction…
      </p>
    );
  }
  const isGone = error instanceof ApiError && error.status === 404;
  return (
    <div
      role="alert"
      className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-destructive/50 bg-card px-4 py-3"
    >
      {isGone
        ? 'The transaction this link is about is no longer there. It was deleted.'
        : `The transaction could not be opened. ${error.message}.`}
      {!isGone && (
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          Try again
        </Button>
      )}
      <Button variant="outline" size="sm" onClick={onDismiss}>
        Dismiss
      </Button>
    </div>
  );
}
