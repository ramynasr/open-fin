import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { Transaction } from '@/shared/transactions';
import { api, send } from '@/web/lib/api';
import { TransactionDialog, type TransactionDialogProps } from './transaction-dialog';

/** The dialog for one page: render `dialog` once, and open it with `add`, `edit` or `open`. */
export function useTransactionEditor({
  finalFocus,
}: Pick<TransactionDialogProps, 'finalFocus'> = {}) {
  const [{ opened, ...props }, setState] = useState<
    Pick<TransactionDialogProps, 'open' | 'row' | 'accountId'> & { opened: number }
  >({ open: false, opened: 0 });
  /** Counts what is opened, closed and asked for, so that a late answer can tell it is late. */
  const turn = useRef(0);
  const forget = useCallback(() => {
    turn.current += 1;
  }, []);
  // Whoever has left the page has no use for an answer, nor for what went wrong with it.
  useEffect(() => forget, [forget]);
  function show(start: Pick<TransactionDialogProps, 'row' | 'accountId'>) {
    forget();
    setState((state) => ({ ...start, open: true, opened: state.opened + 1 }));
  }

  /**
   * Asks the server for it, so for one that may be in no list, or has changed since. By then, the
   * form that asked may be in use: `mayReplace` says whether it can go.
   */
  async function open(id: string, mayReplace = () => true) {
    forget();
    const asked = turn.current;
    try {
      const row = await send(api.transactions[':id'].$get({ param: { id } }));
      if (turn.current === asked && mayReplace()) show({ row });
    } catch (error) {
      if (turn.current === asked) toast.error((error as Error).message);
    }
  }

  return {
    add: (accountId?: string) => show({ accountId }),
    edit: (row: Transaction) => show({ row }),
    /**
     * For a page that knows only the id of a transaction. `mayReplace` says when the answer is here
     * whether it can still be shown, for a page with dialogs of its own.
     */
    open: (id: string, mayReplace?: () => boolean) => void open(id, mayReplace),
    /** Drops what `open` still waits for, for when the place it was asked from is closed. */
    forget,
    isOpen: props.open,
    dialog: (
      <TransactionDialog
        {...props}
        key={opened}
        finalFocus={finalFocus}
        onOpen={(id, mayReplace) => void open(id, mayReplace)}
        onOpenChange={(open) => {
          forget();
          setState((state) => ({ ...state, open }));
        }}
      />
    ),
  };
}
