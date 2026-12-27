import { useQuery } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import type { Refund } from '@/shared/refunds';
import { FormDialog } from '@/web/components/form-dialog';
import { Money } from '@/web/components/money';
import { TransactionChoice, useTransactionSearch } from '@/web/components/transaction-choice';
import { Checkbox } from '@/web/components/ui/checkbox';
import { ApiError } from '@/web/lib/api';
import { formatDate } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { FormFields } from '../accounts/form-field';
import type { DialogState } from './dialogs';
import { creditsQuery, refundName, useLinkCredit, whyRefused } from './queries';

interface LinkCreditDialogProps extends DialogState {
  refund: Refund;
  /** The button that opened it goes once the refund is received. */
  focusOnceLinked: () => HTMLElement | null;
}

/** Links a refund to the transaction it came with. The owner chooses it, also when only one fits. */
export function LinkCreditDialog({ refund, focusOnceLinked, ...dialog }: LinkCreditDialogProps) {
  const { id, amount, currency, expectedDate, categoryId } = refund;
  const reference = useReference().data;
  const category = reference?.categories.find((each) => each.id === categoryId);
  const search = useTransactionSearch();
  const [isFiled, setIsFiled] = useState(true);
  const checkId = useId();
  const isLinked = useRef(false);
  const credits = useQuery({ ...creditsQuery(id, search.text), enabled: dialog.open });
  const link = useLinkCredit(refund);
  // Once the refund is gone, what was found for it before is no choice any more.
  const isGone = credits.error instanceof ApiError && credits.error.status === 404;
  const found = isGone ? [] : (credits.data ?? []);
  const credit = search.chosenOf(found);
  const canFile = credit && !credit.categoryId && !credit.isSplit && category;

  return (
    <FormDialog
      {...dialog}
      finalFocus={() => (isLinked.current ? focusOnceLinked() : (dialog.finalFocus?.() ?? null))}
      title={`Link the refund from ${refundName(refund)}`}
      description={
        <>
          You expect <Money amount={amount} currency={currency} /> by {formatDate(expectedDate)}.
          The transaction keeps its own payee and amount, and settles the whole refund, also when
          the amounts differ.
        </>
      }
      submitLabel="Link"
      submitDisabled={!credit}
      pending={link.isPending}
      errors={link.error ? [whyRefused(link.error)] : []}
      onSubmit={() => {
        if (!credit) return;
        const json = { transactionId: credit.id, fileCredit: Boolean(canFile) && isFiled };
        link.mutate(json, {
          onSuccess: () => {
            isLinked.current = true;
            dialog.onOpenChange(false);
          },
        });
      }}
    >
      <FormFields locked={link.isPending}>
        <TransactionChoice
          search={search}
          hint={`Money in, in every account in ${currency}`}
          label={search.text ? 'Transactions found' : 'Transactions that could be it'}
          source={credits}
          found={found.map((each) => ({
            ...each,
            name: each.payeeName ?? each.originalDescription,
          }))}
          currency={currency}
          empty={
            search.text
              ? 'No transaction matches.'
              : 'None of the same payee or amount has come in. Search for it if it is there under another name.'
          }
        />
        {canFile && (
          <span className="flex min-h-8 items-center gap-2">
            <Checkbox id={checkId} checked={isFiled} onCheckedChange={setIsFiled} />
            <label htmlFor={checkId}>Also file this credit under {category.name}</label>
          </span>
        )}
      </FormFields>
    </FormDialog>
  );
}
