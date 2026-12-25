import { closeDatabase, openDatabase } from '../src/db/client';
import { ledgerLines } from '../src/server/lib/ledger';
import type { LedgerLine } from '../src/shared/ledger';
import type { Currency } from '../src/shared/money';

/** The lines that count in reports, straight from the database and not through the reports API. */
export function readLines(databasePath: string, range: { from: string; to: string }): LedgerLine[] {
  const db = openDatabase(databasePath);
  try {
    return ledgerLines(db, { scope: 'reports', ...range });
  } finally {
    closeDatabase(db);
  }
}
export const spent = (lines: LedgerLine[]) =>
  lines.reduce((sum, { amount, countsAs }) => (countsAs === 'expense' ? sum - amount : sum), 0);
export const earned = (lines: LedgerLine[]) =>
  lines.reduce((sum, { amount, countsAs }) => (countsAs === 'income' ? sum + amount : sum), 0);
export const inCurrency = (lines: LedgerLine[], currency: Currency) =>
  lines.filter((line) => line.currency === currency);
/** What was spent for each key a line has, largest first. */
export function spentBy(lines: LedgerLine[], keysOf: (line: LedgerLine) => string[]) {
  const keys = [...new Set(lines.flatMap(keysOf))];
  return keys
    .map((key) => ({ key, amount: spent(lines.filter((line) => keysOf(line).includes(key))) }))
    .sort((a, b) => b.amount - a.amount);
}
