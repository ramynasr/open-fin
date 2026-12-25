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

/** A byte-order mark, without which Excel reads "Épicerie" as "Ã‰picerie". Every file starts with it. */
export const csvStart = '\uFEFF';

/** One row, for a file that is written bit by bit. It ends with CRLF, as RFC 4180 has it. */
export const csvLine = (row: readonly CsvCell[]): string => `${row.map(write).join(',')}\r\n`;

/**
 * Rows as a CSV file for spreadsheets. Amounts have a dot and no thousands separator, whatever the
 * language of the reader.
 */
export const toCsv = (rows: readonly (readonly CsvCell[])[]): string =>
  csvStart + rows.map(csvLine).join('');
