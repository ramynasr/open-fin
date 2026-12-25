import type { CategoryKind } from '@/shared/lists';

/** What the app calls each kind of category. */
export const kindLabels: Record<CategoryKind, string> = {
  income: 'Income',
  expense: 'Spending',
  transfer: 'Transfer',
};
