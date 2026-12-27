import { z } from 'zod';
import { idSchema } from './ids.ts';
import { accountTypes } from './lists.ts';
import type { Currency } from './money.ts';
import { recordName } from './records.ts';

/** `mock` is a bank that does not exist, for tests, the demo data and development. */
export const syncProviderIds = ['simplefin', 'mock'] as const;
export type SyncProviderId = (typeof syncProviderIds)[number];

export const notAToken =
  'This is not a setup token. Copy all of it from your provider, without anything before or after it.';

/** What the owner pastes. It never comes back in an answer or a message. */
export const credential = z.string().trim().min(1, 'Paste the token first').max(4000, notAToken);

export const connectionCreate = z.strictObject({ provider: z.enum(syncProviderIds), credential });
export const connectionRelink = z.strictObject({ credential });

/** Where the rows of an account at the bank go. */
export const linkMapping = z.discriminatedUnion('to', [
  z.strictObject({ to: z.literal('none') }),
  z.strictObject({ to: z.literal('account'), accountId: idSchema }),
  z.strictObject({ to: z.literal('new'), name: recordName, type: z.enum(accountTypes) }),
]);
export type LinkMapping = z.infer<typeof linkMapping>;

export const linkUpdate = z
  .strictObject({
    /** The bank reports what is owed as a positive balance. */
    invertBalance: z.boolean(),
    /**
     * Whether the bank writes money out above zero, in what this host sends. Open Fin never guesses it.
     * A change does not touch what was imported.
     */
    amounts: z.strictObject({ host: z.string().min(1).max(300), isInverted: z.boolean() }),
    /** The owner agrees with the rows and the balance they saw: the `reading` of `WaitingRows`. */
    checkedFor: z.string().min(1).max(10_000),
  })
  .partial();
export type LinkUpdate = z.infer<typeof linkUpdate>;

/** What can be wrong. The web app shows the message, and acts on some of the codes. */
export const syncErrorCodes = [
  /** What was pasted is no token. */
  'credential',
  /** The token was used before. */
  'claimed',
  /** Access was taken away: a new token is needed. */
  'auth',
  /** The bank wants the owner to sign in again at the provider. The access itself still works. */
  'reauth',
  'payment',
  /** The address is not one that Open Fin will call. */
  'address',
  'redirected',
  'unreachable',
  'timeout',
  'unavailable',
  'too_large',
  'unreadable',
  /** The answer repeats the secret. */
  'leaked',
  'budget',
  'demo_only',
  'interrupted',
  'unexpected',
  /** Those below come with an answer, and are about some of it. */
  'missing',
  /** The bank says another currency than the account here has. */
  'currency',
  'incomplete',
  /** The bank corrected a transaction that is no longer what it sent. */
  'changed',
  'bank',
  'notice',
] as const;
export type SyncErrorCode = (typeof syncErrorCodes)[number];

export interface SyncProblem {
  code: SyncErrorCode;
  message: string;
  /** The account at the bank it is about, when it is about one. */
  remoteId?: string;
}

/** A row as the bank has it, on its way to the import. */
export interface SyncRow {
  /**
   * The provider's id, unique within the account at the bank. Once stored it begins with the host and
   * that account, and is unique everywhere.
   */
  externalId: string;
  /** The day the bank posted it; for a pending row, the day it was made. */
  date: string;
  /** Minor units, negative for money out. */
  amount: number;
  /** The bank's text. */
  description: string;
  /** Who it was, when the provider says so apart from the text. */
  payee: string | null;
  pending: boolean;
}

export interface SyncRun {
  id: string;
  trigger: 'manual' | 'daily';
  status: 'running' | 'succeeded' | 'partial' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  requests: number;
  /** How many of the rows it brought still wait. */
  waiting: number;
  /** How many were imported: as new transactions, and as ones that were here already. */
  added: number;
  matched: number;
  /** Pending transactions that went, because the bank no longer has them. */
  removed: number;
  errors: SyncProblem[];
}

/** An account at the bank, and the account here that it belongs to. */
export interface SyncLink {
  id: string;
  name: string;
  institution: string | null;
  /** As the provider writes it, which may be one that Open Fin does not have. */
  currency: string | null;
  account: { id: string; name: string } | null;
  /**
   * What the owner has to look at: the bank says another currency than the account here has, or the
   * ids are those of another provider since the connection was linked again.
   */
  problem: 'currency' | 'provider' | null;
  /** Rows that wait to be imported. */
  waiting: number;
  /** Those of them that an earlier provider sent. Another account here does not get them. */
  waitingFromBefore: number;
  /** The owner has not yet agreed with what came for this account. */
  needsCheck: boolean;
  /** Pending transactions that the bank no longer has and that the owner has worked on. */
  vanished: VanishedRow[];
  /** Whether the bank writes money out above zero, in what the present host sends. Null until asked. */
  invertAmounts: boolean | null;
  /** Imports still in place from before the owner changed that, newest first. */
  importedOtherwise: OtherwiseImport[];
  /** Undone imports whose rows of this account a change of that would bring back, newest first. */
  undoneImports: UndoneImport[];
  /** What posted after the owner had deleted it as pending. It is in no figure until they decide. */
  posted: PostedRow[];
  /**
   * What the bank posted or corrected for a transaction that is in an account of another currency by
   * now. That one is left alone, and the row is in no figure until the owner decides.
   */
  otherCurrency: PostedRow[];
  lastSyncedAt: string | null;
}

export interface OtherwiseImport {
  id: string;
  committedAt: string | null;
}

/** `hasOthers`: it had rows of other accounts too, which stay away. */
export interface UndoneImport extends OtherwiseImport {
  hasOthers: boolean;
}

export interface VanishedRow {
  id: string;
  date: string;
  name: string;
  amount: number;
}

/** `POST /api/sync/links/:id/vanished`: what becomes of one of them. */
export const vanishedUpdate = z.object({
  transactionId: idSchema,
  action: z.enum(['remove', 'keep']),
});
export type VanishedUpdate = z.infer<typeof vanishedUpdate>;

/** `id` is that of the transaction here. All else is what the bank sent. */
export type PostedRow = VanishedRow;

/**
 * `POST /api/sync/links/:id/posted`: whether one comes back, or stays deleted. For one of
 * `otherCurrency`: whether the row is added as another transaction, or left out.
 */
export const postedUpdate = z.object({ transactionId: idSchema, action: z.enum(['add', 'leave']) });
export type PostedUpdate = z.infer<typeof postedUpdate>;

export interface SyncBudget {
  /** Requests that syncs by hand may use in 24 hours. */
  limit: number;
  left: number;
  /** When there is one again. Null while there is. */
  freeAt: string | null;
}

export interface SyncConnection {
  id: string;
  provider: SyncProviderId;
  /** All that is ever told about the provider's address. */
  host: string;
  status: 'active' | 'needs_relink' | 'paused';
  /** Of the last attempt. Null when that went well. */
  lastError: string | null;
  lastSyncedAt: string | null;
  budget: SyncBudget;
  links: SyncLink[];
  /** The latest ones, newest first. */
  runs: SyncRun[];
}

export interface SyncOverview {
  /** Where a new connection can be made. */
  offers: SyncProviderId[];
  connections: SyncConnection[];
}

/** What waits for one account, to look through before it is imported. */
export interface WaitingRows {
  currency: Currency;
  /** The latest day first. `from` is the host of an earlier provider, or null for the present one. */
  rows: (SyncRow & { from: string | null })[];
  /**
   * The first day that the present provider sent too. Once the owner agrees, what an earlier one sent
   * from then on goes. Null while there is nothing to replace.
   */
  replacesFrom: string | null;
  /** How many rows go then, also those of earlier days that the present provider sent before. */
  replaced: number;
  /** The latest one the bank gave, next to what Open Fin has for that day. */
  balance: { date: string; bank: number; local: number | null } | null;
  invertBalance: boolean;
  /**
   * For each host that sent some of the rows, the present one first: whether it writes money out above
   * zero. Null until the owner said so: its rows are as the bank sent them then, and nobody can agree
   * with them. Else they are as Open Fin adds them.
   */
  signs: { host: string; isInverted: boolean | null }[];
  needsCheck: boolean;
  /** How all this was read. Agree with it by sending it back as `checkedFor`. */
  reading: string;
}
