import { useQuery } from '@tanstack/react-query';
import { type ReactNode, type Ref, useId } from 'react';
import { none } from '@/shared/filters';
import { type Currency, defaultCurrency } from '@/shared/money';
import type { TransferSide } from '@/shared/transfers';
import { AccountPicker } from '@/web/components/account-picker';
import { Field } from '@/web/components/field';
import { Money } from '@/web/components/money';
import { type Direction, MoneyInput } from '@/web/components/money-input';
import { Button } from '@/web/components/ui/button';
import { formatDate } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { candidatesQuery, type OwnSide } from './api';
import { chosenLine, noTransfer, type TransferValues } from './transfer-values';

interface TransferFieldsProps {
  own: OwnSide;
  /** Which way the money goes on this side, also while it has no amount. */
  direction: Direction;
  value: TransferValues;
  onChange: (value: TransferValues) => void;
  /** Follows the labels, for example "of part 2". */
  suffix?: string;
  error?: string;
  /** The account picker. */
  ref?: Ref<HTMLButtonElement>;
}

/** Where the money of a transfer goes, or comes from, and what to do about the other side. */
export function TransferFields({
  own,
  direction,
  value,
  onChange,
  suffix,
  error,
  ref,
}: TransferFieldsProps) {
  const accounts = useReference().data?.accounts ?? [];
  const other = accounts.find(({ id }) => id === value.accountId);
  const currency = accounts.find(({ id }) => id === own.accountId)?.currency ?? defaultCurrency;
  const { data: candidates = [] } = useQuery(candidatesQuery(own, value.accountId));
  const lineId = chosenLine(value, candidates, own);
  const named = (label: string) => (suffix ? `${label} ${suffix}` : label);
  const label = direction === 'in' ? 'Transfer from' : 'Transfer to';
  const isOneCurrency = other?.currency === currency;
  const needsAmount = !!other && !isOneCurrency && lineId === null;

  return (
    <div className="space-y-3">
      <Field
        label={label}
        hint={
          other
            ? lineId === null &&
              `Adds the other side to ${other.name}.${isOneCurrency ? ' From then on both change together.' : ''}`
            : 'Leave this empty for an account that is not in Open Fin.'
        }
      >
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <AccountPicker
              ref={ref}
              label={named(label)}
              placeholder="Choose an account"
              offers={({ id }) => id !== own.accountId}
              value={value.accountId}
              onChange={(accountId) => onChange({ ...noTransfer, accountId })}
            />
          </div>
          {other && (
            <Button
              variant="ghost"
              size="sm"
              aria-label={named('Leave out the account')}
              onClick={() => onChange(noTransfer)}
            >
              Clear
            </Button>
          )}
        </div>
      </Field>
      {other && candidates.length > 0 && (
        <Choice
          candidates={candidates}
          currency={other.currency}
          lineId={lineId}
          onChange={(next) => onChange({ ...value, lineId: next })}
          legend={`Is it already in ${other.name}?`}
        />
      )}
      {needsAmount && (
        <Field
          label={named(`Amount in ${other.currency}`)}
          error={error}
          hint="The two amounts are in two currencies, so a change to one never changes the other. The date they share."
        >
          {(props) => (
            <MoneyInput
              {...props}
              currency={other.currency}
              // It goes the other way than this side, whatever that turns out to be.
              signed={false}
              value={value.amount}
              onChange={(amount) => onChange({ ...value, amount })}
            />
          )}
        </Field>
      )}
    </div>
  );
}

interface ChoiceProps {
  legend: string;
  candidates: TransferSide[];
  currency: Currency;
  lineId: string | null;
  onChange: (lineId: string | null) => void;
}

/** Links to what is there already, or adds the other side. */
function Choice({ legend, candidates, currency, lineId, onChange }: ChoiceProps) {
  const name = useId();
  const option = (id: string | null, content: ReactNode) => (
    <label key={id ?? none} className="flex min-h-9 items-center gap-2.5">
      <input
        type="radio"
        name={name}
        className="size-4 shrink-0 accent-primary"
        checked={lineId === id}
        onChange={() => onChange(id)}
      />
      {content}
    </label>
  );
  return (
    <fieldset className="rounded-lg border px-3 pt-1 pb-1.5">
      <legend className="px-1 font-medium">{legend}</legend>
      {candidates.map(({ id, date, name: payee, amount }) =>
        option(
          id,
          <span className="flex min-w-0 flex-1 flex-wrap justify-between gap-x-3">
            <span className="min-w-0 truncate">
              {formatDate(date)} {payee}
            </span>
            <Money amount={amount} currency={currency} />
          </span>,
        ),
      )}
      {option(null, 'No, add it')}
    </fieldset>
  );
}
