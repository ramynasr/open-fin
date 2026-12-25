/** Fixed choices used by the database, the API and the web app alike. */

export const accountTypes = [
  'chequing',
  'savings',
  'cash',
  'credit_card',
  'line_of_credit',
  'mortgage',
  'loan',
] as const;

export const categoryKinds = ['income', 'expense', 'transfer'] as const;
export type CategoryKind = (typeof categoryKinds)[number];

export const transactionStatuses = ['pending', 'cleared'] as const;
export const transactionFlags = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const;

export const exclusionFields = ['excludeFromPlan', 'excludeFromReports'] as const;
export type ExclusionField = (typeof exclusionFields)[number];

/** Parts of a transaction the owner can set by hand, which rules and imports then leave alone. */
export const manualFields = [
  'payee',
  'category',
  'tags',
  'notes',
  ...exclusionFields,
  'reviewed',
] as const;
export type ManualField = (typeof manualFields)[number];

/** Stored colours are names; the web app maps each to a theme token, so dark mode works. */
export const colourNames = [
  'blue',
  'green',
  'amber',
  'rose',
  'violet',
  'copper',
  'teal',
  'olive',
] as const;
