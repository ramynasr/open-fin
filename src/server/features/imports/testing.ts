import { readFileSync } from 'node:fs';
import type { CsvMapping } from '../../../shared/imports.ts';

/** The files in fixtures/imports. Everything in them is invented. */
export const fixture = (name: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(readFileSync(new URL(`../../../../fixtures/imports/${name}`, import.meta.url)));

export const bytes = (text: string) => new TextEncoder().encode(text);

/** A mapping of date, description and signed amount, in that order. */
export const simpleMapping = (values: Partial<CsvMapping> = {}): CsvMapping => ({
  format: 'csv',
  delimiter: ',',
  skipRows: 0,
  hasHeader: true,
  date: 0,
  dateOrder: 'YMD',
  decimal: '.',
  amount: { kind: 'signed', column: 2 },
  payee: [1],
  memo: [],
  category: null,
  tags: null,
  notes: null,
  externalId: null,
  checkNumber: null,
  status: null,
  balance: null,
  currency: null,
  accountKey: [],
  negate: false,
  idsUnstable: false,
  memoAsPayee: false,
  ...values,
});
