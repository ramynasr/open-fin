import { toDecimal } from './money.ts';

/** Text, a plain number, an amount in minor units, or nothing. */
export type CsvCell = string | number | { amount: number } | null;

/**
 * A spreadsheet runs a cell that starts like this as a formula, and a payee's name can come from
 * anywhere. An apostrophe in front keeps it text. The cost: a spreadsheet or program that reads the file
 * keeps the apostrophe, so a payee called "-Fees" comes back as "'-Fees".
 */
const startsLikeFormula = /^[=+\-@\t\r\n]/;

function write(cell: CsvCell): string {
  if (cell === null) return '';
  if (typeof cell === 'number') return String(cell);
  if (typeof cell === 'object') return toDecimal(cell.amount);
  const text = startsLikeFormula.test(cell) ? `'${cell}` : cell;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * Rows as a CSV file for spreadsheets. It starts with a byte-order mark, without which Excel reads
 * "Épicerie" as "Ã‰picerie", and ends each line with CRLF as RFC 4180 has it. Amounts have a dot and
 * no thousands separator, whatever the language of the reader.
 */
export const toCsv = (rows: readonly (readonly CsvCell[])[]): string =>
  `\uFEFF${rows.map((row) => `${row.map(write).join(',')}\r\n`).join('')}`;
