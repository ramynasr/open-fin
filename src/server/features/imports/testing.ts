import { readFileSync } from 'node:fs';
import { expect } from 'vitest';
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

/**
 * Runs something and expects it to take less than so many milliseconds of work. Counts the time of
 * this thread only, so that a busy machine does not fail the test.
 */
export function withinTime<T>(limit: number, run: () => T): T {
  const start = process.threadCpuUsage();
  const result = run();
  const { user, system } = process.threadCpuUsage(start);
  expect((user + system) / 1000).toBeLessThan(limit);
  return result;
}
