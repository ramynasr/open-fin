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
   * Call it when a transaction is asked for. `show` then opens the answer, unless it comes late:
   * something else was opened, closed or asked for since, or `mayReplace` says that it cannot be shown.
   * It says whether it did.
   */
  function expect(mayReplace = () => true) {
    forget();
    const asked = turn.current;
    const isCurrent = () => turn.current === asked;
    return {
      isCurrent,
      show(row: Transaction) {
        const isWanted = isCurrent() && mayReplace();
        if (isWanted) show({ row });
        return isWanted;
      },
    };
  }

  /**
   * Asks the server for it, so for one that may be in no list, or has changed since. By then, the
   * form that asked may be in use: `mayReplace` says whether it can go.
   */
  async function open(id: string, mayReplace?: () => boolean) {
    const answer = expect(mayReplace);
    try {
      answer.show(await send(api.transactions[':id'].$get({ param: { id } })));
    } catch (error) {
      if (answer.isCurrent()) toast.error((error as Error).message);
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
    /** For a page that asks for the transaction itself. */
    expect,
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
