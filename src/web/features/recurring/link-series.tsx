import { useQuery } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import type { TransactionRow } from '@/shared/transactions';
import { FormDialog } from '@/web/components/form-dialog';
import { Money } from '@/web/components/money';
import { formatDate } from '@/web/lib/date-text';
import { FormFields } from '../accounts/form-field';
import type { DialogState } from './dialogs';
import { Choices } from './link-payment';
import { linksQuery, useLink, useOccurrenceActions, useSendOnce } from './queries';

/**
 * For the register: `open` shows what a row pays or could pay, in `dialog`, drawn once beside it.
 * Closing it gives the focus to `finalFocus`.
 */
export function useLinkSeries(finalFocus: () => HTMLElement | null) {
  const [state, setState] = useState<{ row: TransactionRow; isOpen: boolean; count: number }>();
  const open = useCallback(
    (row: TransactionRow) =>
      setState((last) => ({ row, isOpen: true, count: (last?.count ?? 0) + 1 })),
    [],
  );
  return {
    open,
    dialog: state && (
      <LinkTransactionDialog
        key={state.count}
        row={state.row}
        open={state.isOpen}
        finalFocus={finalFocus}
        onOpenChange={(isOpen) => setState({ ...state, isOpen })}
      />
    ),
  };
}

/** Links a transaction of the register to something that repeats, or takes that link away. */
function LinkTransactionDialog({ row, ...dialog }: DialogState & { row: TransactionRow }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const links = useQuery({ ...linksQuery(row.id), enabled: dialog.open });
  const link = useSendOnce(
    useLink(links.data?.open.find(({ id }) => id === chosen)?.name ?? 'a series'),
  );
  const { unlink } = useOccurrenceActions();
  const paid = links.data?.paid;
  const close = () => dialog.onOpenChange(false);
  const payee = row.payeeName ?? row.originalDescription ?? 'This transaction';

  if (paid) {
    return (
      <FormDialog
        {...dialog}
        title={`Linked to ${paid.name}`}
        description={`${payee} of ${formatDate(row.date)} pays what is due on ${formatDate(paid.dueDate)}.`}
        submitLabel="Remove the link"
        onSubmit={() => {
          unlink(paid);
          close();
        }}
      >
        <p>
          Without the link this date is open again, and the transaction will not be matched to it by
          itself.
        </p>
      </FormDialog>
    );
  }
  return (
    <FormDialog
      {...dialog}
      title="Link to a recurring series"
      description={`Choose what ${payee} of ${formatDate(row.date)} pays. Of each series you see the open date that is nearest.`}
      submitLabel="Link"
      submitDisabled={chosen === null}
      pending={link.isSending}
      errors={link.error ? [link.error.message] : []}
      onSubmit={() => {
        if (chosen) link.send({ id: chosen, transactionId: row.id }, { onSuccess: close });
      }}
    >
      <FormFields locked={link.isSending}>
        <Choices
          label="Series"
          source={links}
          empty="No series in this currency and direction has an open date. Add one on the Recurring page."
          value={chosen}
          onChange={setChosen}
          choices={(links.data?.open ?? []).map((each) => ({
            value: each.id,
            label: `${each.name}, due ${formatDate(each.dueDate)}`,
            title: each.name,
            detail: `Due ${formatDate(each.dueDate)}`,
            amount: <Money amount={each.expected} currency={each.currency} tone="direction" />,
          }))}
        />
      </FormFields>
    </FormDialog>
  );
}
