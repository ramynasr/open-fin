/**
 * The features of the API, by the name each router is mounted under in `src/server/app.ts`. Web
 * queries use the same names to say whose records they show.
 */
export const features = [
  'access',
  'reference',
  'accounts',
  'categories',
  'tags',
  'payees',
  'transactions',
  'transfers',
  'attachments',
  'imports',
  'rules',
  'reports',
  'spending',
  'trackers',
  'overview',
  'sync',
  'recurring',
  'calendar',
  'goals',
  'plan',
  'notifications',
  'data',
  'refunds',
  'net-worth',
] as const;
export type Feature = (typeof features)[number];
