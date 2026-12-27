import { cn } from 'cn';
import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Currency } from '@/shared/money';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/web/components/ui/input-group';
import { formatDate } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { Choices, type ChoicesProps } from './choices';
import { Field } from './field';
import { Money } from './money';

const pause = 250;

/** What a `TransactionChoice` searches for, and what is chosen in it. */
export function useTransactionSearch() {
  const [typed, setTyped] = useState('');
  const [text, setText] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setText(typed.trim()), pause);
    return () => clearTimeout(timer);
  }, [typed]);
  return {
    typed,
    /** What to ask the server for. It follows what is typed after a pause. */
    text,
    /** What is typed is not asked for yet, so the list is that of an earlier search. */
    isAhead: typed.trim() !== text,
    /** Until the new answer is here, the list still shows the earlier one, so nothing stays chosen. */
    type(next: string) {
      setTyped(next);
      setChosen(null);
    },
    choose: setChosen,
    /** The one that is chosen, unless it is no longer among those that were found. */
    chosenOf: <T extends { id: string }>(found: readonly T[]) =>
      found.find(({ id }) => id === chosen),
  };
}

interface FoundTransaction {
  id: string;
  date: string;
  amount: number;
  accountId: string;
  name: string | null;
}

interface TransactionChoiceProps extends Pick<ChoicesProps, 'label' | 'empty'> {
  /** The query for `search.text`. The rows it keeps from an earlier search cannot be chosen. */
  source: ChoicesProps['source'] & { isPlaceholderData: boolean };
  search: ReturnType<typeof useTransactionSearch>;
  hint: string;
  found: readonly FoundTransaction[];
  currency: Currency;
}

/** Chooses the transaction to link something to, out of those that a search finds. */
export function TransactionChoice({
  search,
  source,
  hint,
  found,
  currency,
  ...list
}: TransactionChoiceProps) {
  const { data } = useReference();
  const accountName = (id: string) =>
    data?.accounts.find((account) => account.id === id)?.name ?? '';
  const isStale = search.isAhead || source.isPlaceholderData;
  return (
    <>
      <Field label="Search" hint={hint}>
        {(props) => (
          <InputGroup>
            <InputGroupAddon>
              <Search aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              placeholder="Payees and notes"
              value={search.typed}
              maxLength={200}
              onChange={(event) => search.type(event.target.value)}
              {...props}
            />
          </InputGroup>
        )}
      </Field>
      <div inert={isStale} aria-busy={isStale} className={cn(isStale && 'opacity-60')}>
        <Choices
          {...list}
          source={source}
          value={search.chosenOf(found)?.id ?? null}
          onChange={search.choose}
          choices={found.map(({ id, date, amount, accountId, name }) => ({
            value: id,
            label: `${name ?? 'No payee'}, ${formatDate(date)}`,
            title: name ?? 'No payee',
            detail: formatDate(date),
            account: accountName(accountId),
            amount: <Money amount={amount} currency={currency} tone="direction" />,
          }))}
        />
      </div>
    </>
  );
}
