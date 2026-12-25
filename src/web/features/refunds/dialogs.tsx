import { useCallback, useRef, useState } from 'react';
import type { Refund } from '@/shared/refunds';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { menuId } from '../recurring/labels';
import { LinkCreditDialog } from './link-credit';
import { refundName, useDeleteRefund } from './queries';
import { RefundForm } from './refund-form';

type Asked = { name: 'add' } | { name: 'edit' | 'link' | 'delete'; refund: Refund };
export type Ask = (asked: Asked) => void;

/** What every dialog here takes. */
export interface DialogState {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  finalFocus?: () => HTMLElement | null;
}

/** The dialogs of the page, outside its table: a row can leave the list while a form is open. */
export function useRefundDialogs(restingPlace: () => HTMLElement | null) {
  // Counts openings: the forms start anew each time.
  const [state, setState] = useState<{ asked: Asked; isOpen: boolean; count: number }>();
  /** The button to add one, which is another one once there is a first refund. */
  const opener = useRef<Element>(null);
  const ask: Ask = useCallback((asked) => {
    opener.current = document.activeElement;
    setState((last) => ({ asked, isOpen: true, count: (last?.count ?? 0) + 1 }));
  }, []);

  function draw({ asked, isOpen, count }: NonNullable<typeof state>) {
    const dialog = {
      open: isOpen,
      onOpenChange: (open: boolean) => setState({ asked, count, isOpen: open }),
      finalFocus: () => {
        if (asked.name === 'add') {
          const isThere = opener.current instanceof HTMLElement && opener.current.isConnected;
          return isThere ? (opener.current as HTMLElement) : restingPlace();
        }
        // Null is where it was before: in the table, or on the button of the menu that led here.
        return document.getElementById(menuId(asked.refund.id)) ? null : restingPlace();
      },
    };
    switch (asked.name) {
      case 'add':
        return <RefundForm key={count} {...dialog} />;
      case 'edit':
        return <RefundForm key={count} {...dialog} refund={asked.refund} />;
      case 'link':
        return (
          <LinkCreditDialog
            key={count}
            {...dialog}
            refund={asked.refund}
            focusOnceLinked={restingPlace}
          />
        );
      case 'delete':
        return <DeleteDialog key={count} {...dialog} refund={asked.refund} />;
    }
  }
  return { ask, dialogs: state && draw(state) };
}

function DeleteDialog({ refund, ...dialog }: DialogState & { refund: Refund }) {
  const remove = useDeleteRefund(refund);
  return (
    <ConfirmDialog
      {...dialog}
      title={`Delete the refund from ${refundName(refund)}?`}
      description={
        refund.status === 'received'
          ? 'This removes it from the list for good. The transaction it came with stays.'
          : 'This removes it for good, and the calendar no longer counts on it.'
      }
      confirmLabel="Delete refund"
      destructive
      pending={remove.isPending}
      onConfirm={() => remove.mutate(undefined, { onSettled: () => dialog.onOpenChange(false) })}
    />
  );
}
