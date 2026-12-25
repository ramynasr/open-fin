import { eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { accounts, settings } from '../../../db/schema/index.ts';
import type { Account, AccountKind } from '../../../shared/accounts.ts';
import { addDays } from '../../../shared/dates.ts';
import { fail } from '../../lib/errors.ts';
import { csvProfiles } from './bank-profiles.ts';
import { isAt } from './banks.ts';

/** What is taken for a bank of which it is not known how far back a download goes. */
const usualDaysBack = 90;
/** How long before days get lost the owner hears of it. */
const daysBefore = 14;

/**
 * How far an account is imported, and until when a new file can still join up with that. A closed one
 * gets no more files. `dismissed` is the last day imported when the owner dismissed the reminder: it
 * stays away until an import covers a later one.
 */
export function readProgress(
  account: {
    importedThrough: string | null;
    institution: string | null;
    kind: AccountKind;
    closedAt: string | null;
  },
  today: string,
  dismissed?: string,
): Account['imported'] {
  const { importedThrough: through, institution, kind, closedAt } = account;
  if (!through) return null;
  const bank = csvProfiles.find((profile) => isAt(profile, [institution]));
  const daysBack = bank?.daysBack?.[kind] ?? usualDaysBack;
  const until = addDays(through, daysBack);
  const isLate = today > until;
  const isSoon = today > addDays(until, -daysBefore);
  const isQuiet = closedAt !== null || (dismissed !== undefined && through <= dismissed);
  const state = isQuiet || !isSoon ? 'fine' : isLate ? 'late' : 'soon';
  return { through, until, daysBack, state };
}

const dismissedKey = 'imports.dismissedReminders';

/** The last day imported at the time the reminder was dismissed, by the id of the account. */
export function readDismissed(db: Db): Record<string, string> {
  const stored = db.select().from(settings).where(eq(settings.key, dismissedKey)).get()?.value;
  return (stored as Record<string, string> | undefined) ?? {};
}

/** Dismisses the reminder of an account that was shown while `through` was the last day imported. */
export function dismissReminder(db: Db, accountId: string, through: string) {
  db.transaction((tx) => {
    const all = tx.select().from(accounts).all();
    const account = all.find(({ id }) => id === accountId) ?? fail(404, 'No such account');
    const known = readDismissed(tx);
    // Nobody was reminded of a day that no import covers yet.
    const shown = [through, account.importedThrough ?? through].sort()[0] ?? through;
    const others = Object.entries(known).filter(([id]) => all.some((one) => one.id === id));
    const latest = [shown, known[accountId] ?? shown].sort().at(-1) ?? shown;
    const value = { ...Object.fromEntries(others), [accountId]: latest };
    tx.insert(settings)
      .values({ key: dismissedKey, value })
      .onConflictDoUpdate({ target: settings.key, set: { value } })
      .run();
  });
}
