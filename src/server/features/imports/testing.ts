import { readFileSync } from 'node:fs';
import { expect } from 'vitest';
import type {
  CsvMapping,
  ImportAction,
  ImportBatch,
  ImportBlocker,
  ImportCounts,
  ImportMapping,
  ImportPreview,
  ImportRow,
  SavedImport,
  UndoPlan,
} from '../../../shared/imports.ts';
import type { testApp } from '../../lib/testing.ts';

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
  accountName: null,
  negate: false,
  idsUnstable: false,
  memoAsPayee: false,
  ...values,
});

/** Whether a file of a bank is read with its amounts turned round. */
export const negates = (mapping: ImportMapping | null) =>
  mapping !== null && mapping.format !== 'open-fin' && mapping.negate;

export const nothing: ImportCounts = {
  ...{ added: 0, restored: 0, matched: 0, duplicate: 0, deleted: 0, skipped: 0, invalid: 0 },
};

const questionsOf = (blockers: ImportBlocker[]) =>
  blockers.flatMap(({ about, reason, account }) =>
    about === 'account' || reason === 'missing' ? [] : [{ about, reason, account }],
  );

/** What is still open, as `<about> <reason>`. */
export const openIn = ({ blockers }: Pick<ImportPreview, 'blockers'>) =>
  blockers.map(({ about, reason }) => `${about} ${reason}`);

interface Refusal {
  error: { code: string; message: string; details?: unknown };
}

/** Calls to the API of the app that a test uses at the time, with its usual account. */
export function importCalls(
  current: () => { app: ReturnType<typeof testApp>['app']; accountId: string },
) {
  async function call<T>(method: string, path: string, json?: object, status = 200): Promise<T> {
    const response = await current().app.request(`/api/imports${path}`, {
      method,
      headers: json && { 'content-type': 'application/json' },
      body: json && JSON.stringify(json),
    });
    const text = await response.text();
    expect(response.status, text).toBe(status);
    return JSON.parse(text || 'null');
  }
  async function send(content: Uint8Array<ArrayBuffer>, name: string, account: string | null) {
    const body = new FormData();
    body.set('file', new File([content], name));
    if (account) body.set('accountId', account);
    return current().app.request('/api/imports', { method: 'POST', body });
  }
  /** Uploads a fixture, lines of CSV or the text of an OFX file. */
  async function upload(
    file: string,
    account: string | null = current().accountId,
  ): Promise<ImportPreview> {
    const name = file.startsWith('<') ? 'own.ofx' : file.includes('\n') ? 'own.csv' : file;
    const response = await send(name === file ? fixture(file) : bytes(file), name, account);
    expect(response.status).toBe(201);
    return (await response.json()) as ImportPreview;
  }
  const rowsOf = async (id: string, query = '') =>
    (await call<{ items: ImportRow[] }>('GET', `/${id}/rows${query}`)).items;
  const planOf = async (id: string) => (await call<ImportPreview>('GET', `/${id}`)).plan;
  /** Undoes an import, and does with edited transactions what it says, as they are now. */
  const undo = async (id: string, edited?: 'keep' | 'remove') => {
    const { editedPlan } = await call<UndoPlan>('GET', `/${id}/undo`);
    const choice = edited ? { edited, expect: editedPlan } : {};
    return call<SavedImport>('POST', `/${id}/undo`, choice);
  };
  /** The change that somebody makes who sees the preview as it is now. */
  const seen = async (id: string, change: object) => ({ expect: await planOf(id), ...change });
  const setUp = async (id: string, setup: object) =>
    call<ImportPreview>('PUT', `/${id}/setup`, await seen(id, setup));
  const decide = async (id: string, decision: { action: ImportAction; rows: object }) =>
    call<ImportPreview>('PATCH', `/${id}/rows`, await seen(id, decision));
  /**
   * Changes how the file is read, if at all, and agrees to all that is asked about that. The signs
   * are looked at once more when the rest is settled.
   */
  const confirm = async (id: string, setup = {}) => {
    let preview = await setUp(id, setup);
    for (let round = 0; round < 2; round++) {
      const answers = questionsOf(preview.blockers);
      if (answers.length > 0) preview = await setUp(id, { answers });
    }
    return preview;
  };
  /** Saves what the preview says now, and agrees to all that is still asked. */
  const commit = async (id: string, options = {}) => {
    const { blockers, plan } = await call<ImportPreview>('GET', `/${id}`);
    const isOpen = questionsOf(blockers).length > 0;
    const expect = isOpen ? (await confirm(id)).plan : plan;
    return call<ImportBatch>('POST', `/${id}/commit`, { expect, ...options });
  };
  const importFile = async (file: string, account?: string | null) =>
    commit((await upload(file, account)).id);
  /** The change is one to the preview as it is now, unless it says what it expects. */
  const refused = async (method: string, path: string, json = {}, status = 422) => {
    const [, id] = /^\/(.*)\/(?:setup|rows)$/.exec(path) ?? [];
    const { error } = await call<Refusal>(method, path, id ? await seen(id, json) : json, status);
    return error;
  };
  return {
    ...{ call, send, upload, rowsOf, planOf, seen, setUp, decide, commit, undo, confirm },
    ...{ importFile, refused },
  };
}

/** An OFX statement: rows of id, day, amount and name, and the balance on 31 March 2026. */
export function statement(
  rows: [id: string, day: string, amount: string, name: string][],
  { account = '00-1', balance }: { account?: string; balance?: string } = {},
): string {
  const day = (date: string) => date.replaceAll('-', '');
  const list = rows.map(
    ([id, date, amount, name]) =>
      `<STMTTRN><DTPOSTED>${day(date)}<TRNAMT>${amount}<FITID>${id}<NAME>${name}</STMTTRN>`,
  );
  const known = balance ? `<LEDGERBAL><BALAMT>${balance}<DTASOF>20260331</LEDGERBAL>` : '';
  return `<OFX><STMTRS><CURDEF>CAD<BANKACCTFROM><ACCTID>${account}</BANKACCTFROM><BANKTRANLIST><DTSTART>20260301<DTEND>20260331${list.join('')}</BANKTRANLIST>${known}</STMTRS></OFX>`;
}

/**
 * How many milliseconds of work something takes. Counts the time of this thread only, so that it is
 * the same on a busy machine. A slow core still needs more of it.
 */
export function workOf<T>(run: () => T): { result: T; time: number } {
  const start = process.threadCpuUsage();
  const result = run();
  const { user, system } = process.threadCpuUsage(start);
  return { result, time: (user + system) / 1000 };
}

/** Runs something and expects it to take less than so many milliseconds of work. */
export function withinTime<T>(limit: number, run: () => T): T {
  const { result, time } = workOf(run);
  expect(time).toBeLessThan(limit);
  return result;
}
