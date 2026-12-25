import { cn } from 'cn';
import { createContext, type ReactNode, useContext } from 'react';
import { type Currency, type FormatMoneyOptions, formatMoney } from '@/shared/money';

const HiddenContext = createContext(false);

/** Hides every amount under it while `hidden` is set, for using the app where others can see it. */
export function PrivacyProvider({ hidden, children }: { hidden: boolean; children: ReactNode }) {
  return <HiddenContext value={hidden}>{children}</HiddenContext>;
}

/** Whether amounts are hidden, for amounts that `Money` cannot show, such as those in charts. */
export const useAmountsHidden = () => useContext(HiddenContext);

interface MoneyProps extends Pick<FormatMoneyOptions, 'cents' | 'sign'> {
  /** Minor units; negative is money out. */
  amount: number;
  currency: Currency;
  /** `direction` colours money in, and leaves money out in ink. */
  tone?: 'plain' | 'direction';
  className?: string;
}

/** An amount, for example in a table cell or a total. */
export function Money({ amount, currency, tone = 'plain', className, ...options }: MoneyProps) {
  if (useAmountsHidden()) {
    return (
      <span className={cn('whitespace-nowrap', className)}>
        <span aria-hidden>••••</span>
        <span className="sr-only">Amount hidden</span>
      </span>
    );
  }
  const isIn = tone === 'direction' && amount > 0;
  return (
    <span className={cn('whitespace-nowrap tabular-nums', isIn && 'text-money-in', className)}>
      {formatMoney(amount, currency, options)}
    </span>
  );
}
