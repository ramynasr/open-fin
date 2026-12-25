import { Minus, Plus } from 'lucide-react';
import { type ComponentProps, useState } from 'react';
import { type Currency, defaultCurrency, formatMoney, parseMoney } from '@/shared/money';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
} from '@/web/components/ui/input-group';
import { useTypedValue } from '@/web/lib/use-typed-value';

interface MoneyInputProps
  extends Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'onBlur' | 'ref' | 'type'> {
  /** Minor units; negative is money out. Null when empty, or when the text is not an amount. */
  value: number | null;
  onChange: (value: number | null) => void;
  /** Shown after the amount. */
  currency?: Currency;
  /** Off for sizes that have no direction, such as a credit limit or a filter. */
  signed?: boolean;
  /** The direction of an amount typed without a sign, until the button changes it. */
  defaultDirection?: 'out' | 'in';
}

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
  ...props
}: MoneyInputProps) {
  const [chosen, setChosen] = useState(defaultDirection);
  const direction = value ? (value < 0 ? 'out' : 'in') : chosen;

  const field = useTypedValue({
    value,
    onChange(next) {
      if (next) setChosen(next < 0 ? 'out' : 'in');
      onChange(next);
    },
    format,
    parse(text) {
      const amount = parseMoney(text);
      if (!amount) return amount;
      if (!signed) return amount < 0 ? null : amount;
      return amount < 0 || text.includes('+') || direction === 'in' ? amount : -amount;
    },
    hint: signed
      ? 'Enter an amount, such as 12.50'
      : 'Enter an amount without a sign, such as 12.50',
  });

  function flip() {
    setChosen(direction === 'out' ? 'in' : 'out');
    if (value) onChange(-value);
  }

  return (
    <InputGroup>
      {signed && (
        <InputGroupAddon>
          <InputGroupButton
            variant="secondary"
            className="w-13 justify-start"
            aria-label={direction === 'out' ? 'Money out, change to in' : 'Money in, change to out'}
            disabled={props.disabled}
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
        {...props}
        {...field}
      />
      {currency && (
        <InputGroupAddon align="inline-end">
          <InputGroupText>{currency}</InputGroupText>
        </InputGroupAddon>
      )}
    </InputGroup>
  );
}
