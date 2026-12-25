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

/** What a type belongs to, in the order the app lists them. */
export const accountKinds = ['cash', 'credit', 'loan'] as const;

export const categoryKinds = ['income', 'expense', 'transfer'] as const;
export type CategoryKind = (typeof categoryKinds)[number];
/** Which way money went. An amount of zero is `out`, so that `in` is all that a refund can be. */
export const directions = ['in', 'out'] as const;
/** The two totals a line can add to. */
export const countedSides = ['income', 'expense'] as const satisfies CategoryKind[];

/** Categories the app itself relies on. */
export const systemCategories = ['transfer', 'card_payment', 'balance_adjustment'] as const;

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
