import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { TransactionRow } from '@/shared/transactions';
import { Choices } from '@/web/components/choices';
import { FormDialog } from '@/web/components/form-dialog';
import { Money } from '@/web/components/money';
import { formatDate } from '@/web/lib/date-text';
import { FormFields } from '../accounts/form-field';
import type { DialogState } from './dialogs';
import { linksQuery, useLink, useOccurrenceActions } from './queries';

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

const firstChoiceIn = (box: HTMLElement | null) => box?.querySelector<HTMLElement>('input');

/** Links a transaction of the register to something that repeats, or takes that link away. */
function LinkTransactionDialog({ row, ...dialog }: DialogState & { row: TransactionRow }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const links = useQuery({ ...linksQuery(row.id), enabled: dialog.open });
  const link = useLink(links.data?.open.find(({ id }) => id === chosen)?.name ?? 'a series');
  const { unlink } = useOccurrenceActions();
  const paid = links.data?.paid;
  const close = () => dialog.onOpenChange(false);
  // Not on "Cancel", which is all there is to press while the list loads.
  const box = useRef<HTMLDivElement>(null);
  const hasChoices = !paid && (links.data?.open.length ?? 0) > 0;
  useEffect(() => {
    if (hasChoices && document.activeElement === box.current) firstChoiceIn(box.current)?.focus();
  }, [hasChoices]);
  const focus = { initialFocus: () => firstChoiceIn(box.current) ?? box.current };
  const payee = row.payeeName ?? row.originalDescription ?? 'This transaction';

  if (paid) {
    return (
      <FormDialog
        {...dialog}
        {...focus}
        title={`Linked to ${paid.name}`}
        description={`${payee} of ${formatDate(row.date)} pays what is due on ${formatDate(paid.dueDate)}.`}
        submitLabel="Remove the link"
        onSubmit={() => {
          unlink(paid);
          close();
        }}
      >
        <div ref={box} tabIndex={-1} className="outline-none">
          Without the link this date is open again, and the transaction will not be matched to it by
          itself.
        </div>
      </FormDialog>
    );
  }
  return (
    <FormDialog
      {...dialog}
      {...focus}
      title="Link to a recurring series"
      description={`Choose what ${payee} of ${formatDate(row.date)} pays. Of each series you see the open date that is nearest.`}
      submitLabel="Link"
      submitDisabled={chosen === null}
      pending={link.isPending}
      errors={link.error ? [link.error.message] : []}
      onSubmit={() => {
        if (chosen) link.mutate({ id: chosen, transactionId: row.id }, { onSuccess: close });
      }}
    >
      <div ref={box} tabIndex={-1} className="outline-none">
        <FormFields locked={link.isPending}>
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
      </div>
    </FormDialog>
  );
}
