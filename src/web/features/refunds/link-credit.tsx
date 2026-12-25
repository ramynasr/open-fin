import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { Refund } from '@/shared/refunds';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { Money } from '@/web/components/money';
import { Checkbox } from '@/web/components/ui/checkbox';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/web/components/ui/input-group';
import { ApiError } from '@/web/lib/api';
import { formatDate } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { FormFields } from '../accounts/form-field';
import { Choices } from '../recurring/link-payment';
import type { DialogState } from './dialogs';
import { creditsQuery, refundName, useLinkCredit, whyRefused } from './queries';

const pause = 250;

interface LinkCreditDialogProps extends DialogState {
  refund: Refund;
  /** The button that opened it goes once the refund is received. */
  focusOnceLinked: () => HTMLElement | null;
}

/** Links a refund to the transaction it came with. The owner chooses it, also when only one fits. */
export function LinkCreditDialog({ refund, focusOnceLinked, ...dialog }: LinkCreditDialogProps) {
  const { id, amount, currency, expectedDate, categoryId } = refund;
  const reference = useReference().data;
  const accountName = (accountId: string) =>
    reference?.accounts.find((account) => account.id === accountId)?.name ?? '';
  const category = reference?.categories.find((each) => each.id === categoryId);
  const [typed, setTyped] = useState('');
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const [isFiled, setIsFiled] = useState(true);
  const checkId = useId();
  const isLinked = useRef(false);
  useEffect(() => {
    const timer = setTimeout(() => setText(typed.trim()), pause);
    return () => clearTimeout(timer);
  }, [typed]);
  const credits = useQuery({ ...creditsQuery(id, text), enabled: dialog.open });
  const link = useLinkCredit(refund);
  // Once the refund is gone, what was found for it before is no choice any more.
  const isGone = credits.error instanceof ApiError && credits.error.status === 404;
  const found = isGone ? [] : (credits.data ?? []);
  // What was chosen may not be among what a new search finds.
  const credit = found.find((each) => each.id === chosen);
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
        <Field label="Search" hint={`Money in, in every account in ${currency}`}>
          {(props) => (
            <InputGroup>
              <InputGroupAddon>
                <Search aria-hidden />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                placeholder="Payees and notes"
                value={typed}
                maxLength={200}
                onChange={(event) => setTyped(event.target.value)}
                {...props}
              />
            </InputGroup>
          )}
        </Field>
        <Choices
          label={text ? 'Transactions found' : 'Transactions that could be it'}
          source={credits}
          empty={
            text
              ? 'No transaction matches.'
              : 'None of the same payee or amount has come in. Search for it if it is there under another name.'
          }
          value={credit?.id ?? null}
          onChange={setChosen}
          choices={found.map((each) => {
            const name = each.payeeName ?? each.originalDescription ?? 'No payee';
            return {
              value: each.id,
              label: `${name}, ${formatDate(each.date)}`,
              title: name,
              detail: `${formatDate(each.date)} · ${accountName(each.accountId)}`,
              amount: <Money amount={each.amount} currency={currency} tone="direction" />,
            };
          })}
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
