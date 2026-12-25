import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import type { Occurrence } from '@/shared/recurring';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { Money } from '@/web/components/money';
import { RadioTiles } from '@/web/components/radio-tiles';
import { ErrorState, LoadingState } from '@/web/components/states';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/web/components/ui/input-group';
import { formatDate } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { FormFields } from '../accounts/form-field';
import type { DialogState } from './dialogs';
import { paymentsQuery, useLink, useSendOnce } from './queries';

function useAccountName() {
  const { data } = useReference();
  return (id: string) => data?.accounts.find((account) => account.id === id)?.name ?? '';
}

interface Choice {
  value: string;
  label: string;
  title: ReactNode;
  detail: ReactNode;
  amount: ReactNode;
}

interface ChoicesProps {
  label: string;
  source: { isPending: boolean; error: Error | null; refetch: () => unknown };
  choices: Choice[];
  empty: string;
  value: string | null;
  onChange: (value: string) => void;
}

/** What can be linked, one row each, of which one is chosen. */
export function Choices({ label, source, choices, empty, value, onChange }: ChoicesProps) {
  if (source.isPending) return <LoadingState />;
  if (source.error && choices.length === 0) {
    return (
      <ErrorState
        title="The list could not load"
        description={source.error.message}
        onRetry={() => void source.refetch()}
      />
    );
  }
  if (choices.length === 0) return <p className="text-muted-foreground">{empty}</p>;
  return (
    <RadioTiles
      label={label}
      value={value}
      onChange={onChange}
      className="grid gap-1"
      tileClassName="flex rounded-lg border px-3 py-2 hover:bg-muted has-checked:border-primary has-checked:bg-primary/10 has-focus-visible:ring-inset"
      options={choices.map(({ value, label, title, detail, amount }) => ({
        value,
        label,
        content: (
          <span className="flex w-full min-w-0 items-center justify-between gap-3">
            <span className="min-w-0">
              <span className="block truncate font-medium">{title}</span>
              <span className="block truncate text-xs text-muted-foreground">{detail}</span>
            </span>
            {amount}
          </span>
        ),
      }))}
    />
  );
}

const pause = 250;

/** Links an occurrence to a transaction that is there already. */
export function LinkPaymentDialog({
  occurrence,
  ...dialog
}: DialogState & { occurrence: Occurrence }) {
  const { id, name, dueDate, currency } = occurrence;
  const accountName = useAccountName();
  const [typed, setTyped] = useState('');
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setText(typed.trim()), pause);
    return () => clearTimeout(timer);
  }, [typed]);
  const payments = useQuery({ ...paymentsQuery(id, text), enabled: dialog.open });
  const link = useSendOnce(useLink(name));
  // What was chosen may not be among what a new search finds.
  const transactionId = payments.data?.some((each) => each.id === chosen) ? chosen : null;

  return (
    <FormDialog
      {...dialog}
      title={`Link a transaction to ${name}`}
      description={`For what is due on ${formatDate(dueDate)}. Its own category and amount stay as they are.`}
      submitLabel="Link"
      submitDisabled={transactionId === null}
      pending={link.isSending}
      errors={link.error ? [link.error.message] : []}
      onSubmit={() => {
        if (!transactionId) return;
        link.send({ id, transactionId }, { onSuccess: () => dialog.onOpenChange(false) });
      }}
    >
      <FormFields locked={link.isSending}>
        <Field label="Search" hint="Every account in the same currency">
          {(props) => (
            <InputGroup>
              <InputGroupAddon>
                <Search aria-hidden />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                placeholder="Payees and notes"
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                {...props}
              />
            </InputGroup>
          )}
        </Field>
        <Choices
          label="Transactions"
          source={payments}
          empty={text ? 'No transaction matches.' : 'No transaction is free to link.'}
          value={transactionId}
          onChange={setChosen}
          choices={(payments.data ?? []).map((each) => ({
            value: each.id,
            label: `${each.name ?? 'No payee'}, ${formatDate(each.date)}`,
            title: each.name ?? 'No payee',
            detail: `${formatDate(each.date)} · ${accountName(each.accountId)}`,
            amount: <Money amount={each.amount} currency={currency} tone="direction" />,
          }))}
        />
      </FormFields>
    </FormDialog>
  );
}
