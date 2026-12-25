import type { Currency } from '@/shared/money';
import type { MatchMode, SeriesKind } from '@/shared/recurring';

/** For one, and for a group of them. */
export const kindLabels: Record<SeriesKind, [one: string, more: string]> = {
  income: ['Income', 'Income'],
  bill: ['Bill', 'Bills'],
  subscription: ['Subscription', 'Subscriptions'],
  transfer: ['Transfer', 'Transfers'],
};

export const matchLabels: Record<MatchMode, string> = {
  auto: 'Close to this amount',
  any: 'Any amount',
  exact: 'Exactly this amount',
  range: 'Up to 15% more or less',
};

/** What adds up to one sum per currency, in the order the currencies come. */
export function sumByCurrency(items: readonly { amount: number; currency: Currency }[]) {
  const sums = new Map<Currency, number>();
  for (const { amount, currency } of items) sums.set(currency, (sums.get(currency) ?? 0) + amount);
  return [...sums].map(([currency, amount]) => ({ currency, amount }));
}

/** The button that opens the menu of a record, wherever its row is drawn by now. */
export const menuId = (id: string) => `actions-${id}`;

/**
 * Where the focus goes when the menu of a record or a dialog opened from it closes: to the table, whose
 * keys then work on, or to the button when it is not in one. Null when the record is gone.
 */
export function focusAfter(id: string): HTMLElement | null {
  const button = document.getElementById(menuId(id));
  return button?.closest('table') ?? button;
}
