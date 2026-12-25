import { useState } from 'react';
import { toast } from 'sonner';
import type { Transaction } from '@/shared/transactions';
import { api, send } from '@/web/lib/api';
import { TransactionDialog, type TransactionDialogProps } from './transaction-dialog';

/** The dialog for one page: render `dialog` once, and open it with `add` or `edit`. */
export function useTransactionEditor() {
  const [{ opened, ...props }, setState] = useState<
    Pick<TransactionDialogProps, 'open' | 'row' | 'accountId'> & { opened: number }
  >({ open: false, opened: 0 });
  const show = (start: Pick<TransactionDialogProps, 'row' | 'accountId'>) =>
    setState((state) => ({ ...start, open: true, opened: state.opened + 1 }));

  /** Asks the server for it, so for one that may be in no list, or has changed since. */
  async function open(id: string) {
    try {
      show({ row: await send(api.transactions[':id'].$get({ param: { id } })) });
    } catch (error) {
      toast.error((error as Error).message);
    }
  }

  return {
    add: (accountId?: string) => show({ accountId }),
    edit: (row: Transaction) => show({ row }),
    dialog: (
      <TransactionDialog
        {...props}
        key={opened}
        onOpen={(id) => void open(id)}
        onOpenChange={(open) => setState((state) => ({ ...state, open }))}
      />
    ),
  };
}
