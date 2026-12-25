import type { Account, AccountKind } from '../../../shared/accounts.ts';
import { addDays } from '../../../shared/dates.ts';
import { csvProfiles } from './bank-profiles.ts';
import { isAt } from './banks.ts';

/** What is taken for a bank of which it is not known how far back a download goes. */
const usualDaysBack = 90;
/** How long before days get lost the owner hears of it. */
const daysBefore = 14;

/**
 * How far an account is imported, and until when a new file can still join up with that. A closed one
 * gets no more files.
 */
export function readProgress(
  account: {
    importedThrough: string | null;
    institution: string | null;
    kind: AccountKind;
    closedAt: string | null;
  },
  today: string,
): Account['imported'] {
  const { importedThrough: through, institution, kind, closedAt } = account;
  if (!through) return null;
  const bank = csvProfiles.find((profile) => isAt(profile, [institution]));
  const daysBack = bank?.daysBack?.[kind] ?? usualDaysBack;
  const until = addDays(through, daysBack);
  const isLate = today > until;
  const isSoon = today > addDays(until, -daysBefore);
  const state = closedAt || !isSoon ? 'fine' : isLate ? 'late' : 'soon';
  return { through, until, daysBack, state };
}
