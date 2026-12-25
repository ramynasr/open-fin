import { useRef, useState } from 'react';
import { toast } from 'sonner';
import type { Transaction } from '@/shared/transactions';
import { api, send } from '@/web/lib/api';
import { TransactionDialog, type TransactionDialogProps } from './transaction-dialog';

/** The dialog for one page: render `dialog` once, and open it with `add` or `edit`. */
export function useTransactionEditor() {
  const [{ opened, ...props }, setState] = useState<
    Pick<TransactionDialogProps, 'open' | 'row' | 'accountId'> & { opened: number }
  >({ open: false, opened: 0 });
  /** Counts what is opened, closed and asked for, so that a late answer can tell it is late. */
  const turn = useRef(0);
  function show(start: Pick<TransactionDialogProps, 'row' | 'accountId'>) {
    turn.current += 1;
    setState((state) => ({ ...start, open: true, opened: state.opened + 1 }));
  }

  /**
   * Asks the server for it, so for one that may be in no list, or has changed since. By then, the
   * form that asked may be in use: `mayReplace` says whether it can go.
   */
  async function open(id: string, mayReplace: () => boolean) {
    turn.current += 1;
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
    /** For a list of something else. Not when another dialog was opened before the answer came. */
    open: (id: string) => void open(id, () => !document.querySelector('[role$=dialog]')),
    dialog: (
      <TransactionDialog
        {...props}
        key={opened}
        onOpen={(id, mayReplace) => void open(id, mayReplace)}
        onOpenChange={(open) => {
          turn.current += 1;
          setState((state) => ({ ...state, open }));
        }}
      />
    ),
  };
}
