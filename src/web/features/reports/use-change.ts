import { changeFrom } from '@/shared/comparison';
import { type Currency, formatMoney } from '@/shared/money';
import type { DeltaBadgeProps } from '@/web/components/delta-badge';
import { useAmountsHidden } from '@/web/components/money';
import { shareText } from './report-table';

export interface ChangeOptions {
  /** Which way is good news. */
  goodWhen?: DeltaBadgeProps['goodWhen'];
  /** What to say in place of a percentage when it was nothing before, for example "new". */
  fromNothing?: string;
  /** What it is compared with, for example "since May 1, 2026". */
  since?: string;
}

/**
 * What `DeltaBadge` needs for an amount and the one it is compared with. With `isPartly`, records of
 * the other one are not complete, and there is no percentage.
 */
export function useChangeBadge(currency: Currency, isPartly: boolean) {
  const isHidden = useAmountsHidden();
  return (
    amount: number,
    before: number | null,
    { goodWhen, fromNothing, since }: ChangeOptions = {},
  ): DeltaBadgeProps => {
    const change = changeFrom(amount, before, { isPartly });
    const share =
      change?.share != null
        ? shareText(Math.abs(change.share))
        : !isPartly && before === 0 && amount > 0 && fromNothing;
    return {
      change: change?.amount ?? null,
      formatValue: (value) => (isHidden ? '••••' : formatMoney(value, currency)),
      goodWhen,
      context:
        [change?.amount && share && `(${share})`, since].filter(Boolean).join(' ') || undefined,
    };
  };
}
