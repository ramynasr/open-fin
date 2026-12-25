import { useQuery } from '@tanstack/react-query';
import { useEffect, useEffectEvent } from 'react';
import type { Transaction } from '@/shared/transactions';
import { Button } from '@/web/components/ui/button';
import { ApiError, api, send } from '@/web/lib/api';

interface LinkedTransactionProps {
  id: string;
  onFound: (transaction: Transaction) => void;
  onDismiss: () => void;
}

/**
 * Opens the transaction that a link to the register names, which may be in no list. It is asked for
 * each time: one that was deleted has to show as missing, whatever is still in memory.
 */
export function LinkedTransaction({ id, onFound, onDismiss }: LinkedTransactionProps) {
  const { data, error, refetch } = useQuery({
    // Not under the name of a feature: a change to the transaction must not open it once more.
    queryKey: ['linked-transaction', id],
    queryFn: ({ signal }) =>
      send(api.transactions[':id'].$get({ param: { id } }, { init: { signal } })),
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const found = useEffectEvent(onFound);
  useEffect(() => {
    if (data) found(data);
  }, [data]);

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
