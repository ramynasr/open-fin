import type { Currency } from '@/shared/money';
import type { DeltaBadgeProps } from '@/web/components/delta-badge';
import { useChange } from '@/web/features/reports/use-change';

interface ChangeOptions {
  /** Which way is good news. Without it, neither is. */
  goodWhen?: DeltaBadgeProps['goodWhen'];
  /** What it is compared with, for example "since May 1, 2026". */
  since?: string;
}

/** `useChange` for what is held and owed. With `isPartly` there is no percentage. */
export function useNetWorthChange(currency: Currency, isPartly: boolean) {
  const change = useChange(currency, isPartly);
  return (amount: number, before: number, { goodWhen, since }: ChangeOptions = {}) => {
    const badge = change(amount, before);
    const context = [badge.context, since].filter(Boolean).join(' ') || undefined;
    return { ...badge, goodWhen, context };
  };
}
