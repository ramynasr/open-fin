import { z } from 'zod';
import { currencySchema, defaultCurrency } from './money.ts';

/** On every answer, and on every change a page sends: which set of records it is about. */
export const dataVersionHeader = 'Open-Fin-Data';
/** What a change is refused with that is meant for the records from before a restore. */
export const dataReplaced = {
  status: 409,
  code: 'data_replaced',
  message: 'Other records were restored since this page was opened. Nothing was changed.',
} as const;

/**
 * On every answer but those that need no sign-in: up to which change of the records it is, as a word
 * that only stands for itself. After a request that changed something by itself comes a second one, for
 * the state it left.
 */
export const changesHeader = 'Open-Fin-Changes';
/** In place of a state, when other work ran during the request. It fits none, and not itself either. */
export const unsureState = 'unsure';

export const weekStarts = ['sunday', 'monday', 'saturday'] as const;
export type WeekStart = (typeof weekStarts)[number];
/** As a `Date` numbers the days of the week. */
export const weekStartDay = { sunday: 0, monday: 1, saturday: 6 } as const satisfies Record<
  WeekStart,
  number
>;
export const themeChoices = ['system', 'light', 'dark'] as const;
export type ThemeChoice = (typeof themeChoices)[number];

/** `GET /api/data/preferences`. A stored value that no longer fits counts as not chosen. */
export const preferencesSchema = z.object({
  /** Of a new account. Where there are figures in several currencies, it comes first. */
  currency: currencySchema.catch(defaultCurrency),
  weekStart: z.enum(weekStarts).catch('sunday'),
  theme: z.enum(themeChoices).catch('system'),
  /** Shows dots in place of every amount. */
  hideAmounts: z.boolean().catch(false),
});
export type Preferences = z.infer<typeof preferencesSchema>;
export const initialPreferences: Preferences = preferencesSchema.parse({});

/** Send only what changes. */
export const preferencesUpdate = z
  .strictObject({
    currency: currencySchema,
    weekStart: z.enum(weekStarts),
    theme: z.enum(themeChoices),
    hideAmounts: z.boolean(),
  })
  .partial();
export type PreferencesUpdate = z.infer<typeof preferencesUpdate>;

/** What a backup is sent as. A form of another site cannot send this type. */
export const backupType = 'application/octet-stream';

/** A backup that was checked and can take the place of the current records. */
export interface CheckedBackup {
  id: string;
  /** When it was made. Null for a bare database file, which does not say. */
  createdAt: string | null;
  accounts: number;
  transactions: number;
  /** The first and last date of its transactions. Null without any. */
  from: string | null;
  to: string | null;
  /** It came from an older version of the app and was brought up to date. */
  isUpgraded: boolean;
  /** The files attached to its transactions, and how many of them are neither in it nor here. */
  files: number;
  missingFiles: number;
}

/** The records that a restore replaced, kept in a file beside the database. */
export interface ReplacedDatabase {
  id: string;
  replacedAt: string;
  bytes: number;
}
