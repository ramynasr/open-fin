import { changeFrom } from '@/shared/comparison';
import { type Currency, formatMoney } from '@/shared/money';
import type { DeltaBadgeProps } from '@/web/components/delta-badge';
import { hiddenAmount, useAmountsHidden } from '@/web/components/money';
import { shareText } from './report-table';

/**
 * What `DeltaBadge` needs for a figure and the one it is compared with. More is bad news, as it is for
 * spending, unless `goodWhen` says otherwise. With `isPartly`, the records cover only a part of
 * either period, and there is no percentage. `marksNew` says "new" where there was nothing before,
 * though never with `isPartly`.
 */
export function useChange(currency: Currency, isPartly: boolean, { marksNew = false } = {}) {
  const isHidden = useAmountsHidden();
  return (
    amount: number,
    before: number | null,
    goodWhen: DeltaBadgeProps['goodWhen'] = 'down',
  ): DeltaBadgeProps => {
    const change = changeFrom(amount, before, { isPartly });
    const share =
      change?.share != null
        ? shareText(Math.abs(change.share))
        : marksNew && !isPartly && before === 0 && amount > 0 && 'new';
    return {
      change: change?.amount ?? null,
      formatValue: (value) => (isHidden ? hiddenAmount : formatMoney(value, currency)),
      goodWhen,
      context: share && change?.amount !== 0 ? `(${share})` : undefined,
    };
  };
}
