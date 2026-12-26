import { hashKey, useQueries, useQuery } from '@tanstack/react-query';
import {
  type ReactNode,
  type Ref,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from 'react';
import { none } from '@/shared/filters';
import type { Currency } from '@/shared/money';
import type { TransferCandidate } from '@/shared/transfers';
import { AccountPicker } from '@/web/components/account-picker';
import { EditButton } from '@/web/components/edit-button';
import { Field } from '@/web/components/field';
import { Money } from '@/web/components/money';
import { type Direction, MoneyInput } from '@/web/components/money-input';
import { formatDate } from '@/web/lib/date-text';
import { useDefaultCurrency } from '@/web/lib/preferences';
import { useReference } from '@/web/lib/reference';
import { candidatesQuery, type OwnSide } from './api';
import {
  chosenLines,
  type FormSide,
  noTransfer,
  type TransferKind,
  type TransferProblem,
  type TransferValues,
} from './transfer-values';

/** What `readTransfer` found wrong, as an error of the form. */
const messages: Record<TransferProblem, string> = {
  needs_amount: 'Enter an amount',
  check_line: 'This is there already. Check whether it is the other side, then save again.',
};
export const transferError = (type: TransferProblem) => ({ type, message: messages[type] });

/** What a part of a split can be linked to beside the other parts. */
export interface PartLine {
  lineId: string | null;
  /** What the owner chose for other parts, which is not offered here. */
  taken: string[];
}

/** The line that each part of a split will be linked to, as far as the server has answered. */
export function usePartLines(sides: FormSide[]): PartLine[] {
  const accounts = useReference().data?.accounts ?? [];
  const queryOf = ({ own, value }: FormSide) => candidatesQuery(own, value.accountId);
  const keyOf = (side: FormSide) => hashKey(queryOf(side).queryKey);
  // Two equal parts have the same question.
  const asked = new Map(
    sides.filter(({ value }) => value.accountId).map((side) => [keyOf(side), queryOf(side)]),
  );
  const answers = useQueries({ queries: [...asked.values()] });
  const keys = [...asked.keys()];
  const lines = chosenLines(sides, (side) => answers[keys.indexOf(keyOf(side))]?.data, accounts);
  const byOwner = lines.map((lineId, index) => lineId === sides[index]?.value.lineId && lineId);
  return lines.map((lineId, index) => ({
    lineId,
    taken: byOwner.toSpliced(index, 1).filter((id) => typeof id === 'string'),
  }));
}

interface TransferFieldsProps {
  own: OwnSide;
  /** Which way the money goes on this side, also while it has no amount. */
  direction: Direction;
  value: TransferValues;
  onChange: (value: TransferValues) => void;
  /** For a part of a split, from `usePartLines`. */
  part?: PartLine;
  /** Follows the labels, for example "of part 2". */
  suffix?: string;
  /** From `transferError`. What it is about gets the focus. */
  error?: { type: string; message?: string };
  /** Told when another account makes this a card payment, or no longer one. */
  onKindChange: (kind: TransferKind) => void;
  /** The account picker. */
  ref?: Ref<HTMLButtonElement>;
}

/** Where the money of a transfer goes, or comes from, and what to do about the other side. */
export function TransferFields({
  own,
  direction,
  value,
  onChange,
  part,
  suffix,
  error,
  onKindChange,
  ref,
}: TransferFieldsProps) {
  const accounts = useReference().data?.accounts ?? [];
  const usualCurrency = useDefaultCurrency();
  const other = accounts.find(({ id }) => id === value.accountId);
  const ownAccount = accounts.find(({ id }) => id === own.accountId);
  const currency = ownAccount?.currency ?? usualCurrency;
  const { data = [], isLoading } = useQuery(candidatesQuery(own, value.accountId));
  const candidates = data.filter(({ id }) => !part?.taken.includes(id));
  const [chosen = null] = chosenLines([{ own, value }], () => candidates, accounts);
  const lineId = part ? part.lineId : chosen;
  const named = (label: string) => (suffix ? `${label} ${suffix}` : label);
  const label = direction === 'in' ? 'Transfer from' : 'Transfer to';
  const isOneCurrency = other?.currency === currency;
  const needsAmount = !!other && !isOneCurrency && lineId === null;
  const hasChoice = !!other && candidates.length > 0;

  const receiver = direction === 'in' ? ownAccount : other;
  const kind = other && (receiver?.kind === 'credit' ? 'card_payment' : 'transfer');
  const tellKind = useEffectEvent((next: TransferKind) => onKindChange(next));
  // Not at first, when the category may be one that the owner went back to.
  const toldKind = useRef(kind);
  useEffect(() => {
    if (kind && kind !== toldKind.current) tellKind(kind);
    toldKind.current = kind;
  }, [kind]);

  // A line to check is about the amount, day and accounts it was found for, and not about new ones.
  const question = JSON.stringify([own, value.accountId]);
  const [asked, setAsked] = useState({ error, question });
  if (asked.error !== error) setAsked({ error, question });
  const isToCheck = error?.type === 'check_line' && asked.question === question;

  const amountRef = useRef<HTMLInputElement>(null);
  const choiceRef = useRef<HTMLFieldSetElement>(null);
  // Once for each error: the owner may be typing elsewhere when these come back after a change.
  useEffect(() => {
    if (error?.type === 'needs_amount') amountRef.current?.focus();
    if (error?.type === 'check_line') {
      choiceRef.current?.querySelector<HTMLElement>('input:checked')?.focus();
    }
  }, [error]);

  let hint: ReactNode = 'Leave this empty for an account that is not in Open Fin.';
  if (other && isLoading) hint = `Looking for the other side in ${other.name}…`;
  else if (other) {
    const rule = isOneCurrency ? ' From then on both change together.' : '';
    hint = lineId === null && `Adds the other side to ${other.name}.${rule}`;
  }

  return (
    <div className="space-y-3">
      <Field
        label={label}
        hint={hint}
        error={
          isToCheck &&
          !hasChoice &&
          'What was there is no longer free. Save again to add the other side.'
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
            <EditButton
              variant="ghost"
              size="sm"
              aria-label={named('Leave out the account')}
              onClick={() => onChange(noTransfer)}
            >
              Clear
            </EditButton>
          )}
        </div>
      </Field>
      {other && hasChoice && (
        <Choice
          ref={choiceRef}
          error={isToCheck ? error.message : undefined}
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
          error={error?.type === 'needs_amount' && error.message}
          hint="The two amounts are in two currencies, so a change to one never changes the other. The date they share."
        >
          {(props) => (
            <MoneyInput
              {...props}
              ref={amountRef}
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
  ref: Ref<HTMLFieldSetElement>;
  error: string | undefined;
  legend: string;
  candidates: TransferCandidate[];
  currency: Currency;
  lineId: string | null;
  onChange: (lineId: string | null) => void;
}

/** Links to what is there already, or adds the other side. */
function Choice({ ref, error, legend, candidates, currency, lineId, onChange }: ChoiceProps) {
  const name = useId();
  const option = (id: string | null, content: ReactNode) => (
    <label key={id ?? none} className="flex min-h-9 tap-high items-center gap-2.5">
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
    <fieldset ref={ref} className="rounded-lg border px-3 pt-1 pb-1.5">
      <legend className="px-1 font-medium">{legend}</legend>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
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
