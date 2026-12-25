import { changeFrom } from '@/shared/comparison';
import { type Currency, formatMoney } from '@/shared/money';
import type { DeltaBadgeProps } from '@/web/components/delta-badge';
import { useAmountsHidden } from '@/web/components/money';
import { shareText } from '@/web/features/reports/report-table';

interface ChangeOptions {
  /** Which way is good news: up for what is held, down for what is owed. */
  goodWhen?: DeltaBadgeProps['goodWhen'];
  /** What it is compared with, for example "since May 1, 2026". */
  since?: string;
}

/** What `DeltaBadge` needs for an amount at the end of a range and the one at its start. */
export function useChange(currency: Currency) {
  const isHidden = useAmountsHidden();
  return (end: number, start: number, { goodWhen, since }: ChangeOptions = {}): DeltaBadgeProps => {
    const change = changeFrom(end, start);
    const share = change?.amount && change.share !== null && shareText(Math.abs(change.share));
    return {
      change: change?.amount ?? null,
      formatValue: (value) => (isHidden ? '••••' : formatMoney(value, currency)),
      goodWhen,
      context: [share && `(${share})`, since].filter(Boolean).join(' ') || undefined,
    };
  };
}
