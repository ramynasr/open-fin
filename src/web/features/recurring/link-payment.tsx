import { useQuery } from '@tanstack/react-query';
import type { Occurrence } from '@/shared/recurring';
import { FormDialog } from '@/web/components/form-dialog';
import { TransactionChoice, useTransactionSearch } from '@/web/components/transaction-choice';
import { formatDate } from '@/web/lib/date-text';
import { FormFields } from '../accounts/form-field';
import type { DialogState } from './dialogs';
import { paymentsQuery, useLink } from './queries';

/** Links an occurrence to a transaction that is there already. */
export function LinkPaymentDialog({
  occurrence,
  ...dialog
}: DialogState & { occurrence: Occurrence }) {
  const { id, name, dueDate, currency } = occurrence;
  const search = useTransactionSearch();
  const payments = useQuery({ ...paymentsQuery(id, search.text), enabled: dialog.open });
  const link = useLink(name);
  const found = payments.data ?? [];
  const payment = search.chosenOf(found);

  return (
    <FormDialog
      {...dialog}
      title={`Link a transaction to ${name}`}
      description={`For what is due on ${formatDate(dueDate)}. Its own category and amount stay as they are.`}
      submitLabel="Link"
      submitDisabled={!payment}
      pending={link.isPending}
      errors={link.error ? [link.error.message] : []}
      onSubmit={() => {
        if (!payment) return;
        const onSuccess = () => dialog.onOpenChange(false);
        link.mutate({ id, transactionId: payment.id }, { onSuccess });
      }}
    >
      <FormFields locked={link.isPending}>
        <TransactionChoice
          search={search}
          hint="Every account in the same currency"
          label="Transactions"
          source={payments}
          found={found}
          currency={currency}
          empty={search.text ? 'No transaction matches.' : 'No transaction is free to link.'}
        />
      </FormFields>
    </FormDialog>
  );
}
