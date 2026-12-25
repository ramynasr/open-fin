import type { CategoryKind } from '@/shared/lists';
import type { Currency } from '@/shared/money';

/** What the app calls each kind of category. */
export const kindLabels: Record<CategoryKind, string> = {
  income: 'Income',
  expense: 'Spending',
  transfer: 'Transfer',
};

export const currencyLabels: Record<Currency, string> = {
  CAD: 'Canadian dollar (CAD)',
  USD: 'US dollar (USD)',
};
