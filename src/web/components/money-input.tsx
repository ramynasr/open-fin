import { Minus, Plus } from 'lucide-react';
import { useEffect, useEffectEvent, useState } from 'react';
import { flushSync } from 'react-dom';
import { type Currency, defaultCurrency, formatMoney, parseMoney } from '@/shared/money';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
} from '@/web/components/ui/input-group';
import { type TypedFieldProps, useTypedValue } from '@/web/lib/use-typed-value';
import { hiddenAmount, useAmountsHidden } from './money';

interface MoneyInputProps extends TypedFieldProps {
  /** Minor units; negative is money out. Null when empty, or when the text is not an amount. */
  value: number | null;
  onChange: (value: number | null) => void;
  /** Shown after the amount. An amount typed in another currency is refused. */
  currency?: Currency;
  /** Off for sizes that have no direction, such as a credit limit or a filter. */
  signed?: boolean;
  /** The direction of an amount typed without a sign, until the button changes it. */
  defaultDirection?: Direction;
  /** Told the direction at first and when it changes, also while there is no amount. */
  onDirectionChange?: (direction: Direction) => void;
}
export type Direction = 'out' | 'in';

/** The amount without sign or currency, which have their own places in the field. */
const format = (amount: number) =>
  formatMoney(amount, defaultCurrency, { sign: 'never' }).replaceAll(/[^\d.,]/g, '');

/**
 * An amount of money. A button in front says whether it goes out or comes in; typing a sign does
 * the same.
 */
export function MoneyInput({
  value,
  onChange,
  currency,
  signed = true,
  defaultDirection = 'out',
  onDirectionChange,
  ...props
}: MoneyInputProps) {
  const directionOf = (amount: number | null) =>
    amount ? (amount < 0 ? 'out' : 'in') : defaultDirection;
  // Outlives the amount, so that an amount typed over another one goes the same way.
  const [direction, setDirection] = useState(() => directionOf(value));
  const tellDirection = useEffectEvent((next: Direction) => onDirectionChange?.(next));
  useEffect(() => {
    tellDirection(direction);
  }, [direction]);

  const example = `${currency ? ` in ${currency}` : ''}${signed ? '' : ' without a sign'}, such as 12.50`;
  const field = useTypedValue(
    {
      value,
      onChange(next) {
        if (next) setDirection(directionOf(next));
        onChange(next);
      },
      onReplace: (next) => setDirection(directionOf(next)),
      format,
      parse(text) {
        const amount = parseMoney(text, currency);
        if (!amount) return amount;
        if (!signed) return amount < 0 ? null : amount;
        return amount < 0 || text.includes('+') || direction === 'in' ? amount : -amount;
      },
      rule: `${currency} ${signed}`,
      hint: `Enter an amount${example}`,
    },
    props,
  );

  // To change an amount one has to see it, so it shows while the field has the focus.
  const [hasFocus, setHasFocus] = useState(false);
  const isMasked = useAmountsHidden() && !hasFocus && field.input.value !== '';

  function flip() {
    setDirection(direction === 'out' ? 'in' : 'out');
    if (field.current) field.set(-field.current);
  }

  return (
    <InputGroup>
      {signed && (
        <InputGroupAddon>
          <InputGroupButton
            variant="secondary"
            className="w-13 justify-start"
            aria-label={direction === 'out' ? 'Money out, change to in' : 'Money in, change to out'}
            disabled={props.disabled || props.readOnly}
            onClick={flip}
          >
            {direction === 'out' ? <Minus aria-hidden /> : <Plus aria-hidden />}
            {direction === 'out' ? 'Out' : 'In'}
          </InputGroupButton>
        </InputGroupAddon>
      )}
      <InputGroupInput
        inputMode="decimal"
        autoComplete="off"
        placeholder="0.00"
        {...field.input}
        value={isMasked ? hiddenAmount : field.input.value}
        onFocus={(event) => {
          // The amount takes the place of the dots, and is selected as they were: typing replaces it.
          flushSync(() => setHasFocus(true));
          if (isMasked) event.currentTarget.select();
          props.onFocus?.(event);
        }}
        onBlur={(event) => {
          setHasFocus(false);
          field.input.onBlur(event);
        }}
      />
      {currency && (
        <InputGroupAddon align="inline-end">
          <InputGroupText>{currency}</InputGroupText>
        </InputGroupAddon>
      )}
    </InputGroup>
  );
}
