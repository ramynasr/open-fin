import { useState } from 'react';
import type { Transaction } from '@/shared/transactions';
import { TransactionDialog, type TransactionDialogProps } from './transaction-dialog';

/** The dialog for one page: render `dialog` once, and open it with `add` or `edit`. */
export function useTransactionEditor() {
  const [{ opened, ...props }, setState] = useState<
    Pick<TransactionDialogProps, 'open' | 'row' | 'accountId'> & { opened: number }
  >({ open: false, opened: 0 });
  const show = (start: Pick<TransactionDialogProps, 'row' | 'accountId'>) =>
    setState((state) => ({ ...start, open: true, opened: state.opened + 1 }));

  return {
    add: (accountId?: string) => show({ accountId }),
    edit: (row: Transaction) => show({ row }),
    dialog: (
      <TransactionDialog
        {...props}
        key={opened}
        onOpenChange={(open) => setState((state) => ({ ...state, open }))}
      />
    ),
  };
}
