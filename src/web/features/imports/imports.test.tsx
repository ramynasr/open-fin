import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CsvMapping,
  ImportBatch,
  ImportBlocker,
  ImportPreview,
  ImportRow,
  ImportSetup,
  UndoPlan,
} from '@/shared/imports';
import { PrivacyProvider } from '@/web/components/money';
import { choose, openPage, press, refusal } from '@/web/features/records/testing';
import { renderWithReference, testId } from '@/web/lib/testing';
import { Reading } from './setup';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const counts = {
  ...{ added: 1, restored: 0, matched: 1, duplicate: 1, deleted: 0, skipped: 0, invalid: 0 },
};
const batch: ImportBatch = {
  ...{ id: testId(90), status: 'committed', source: 'file', fileName: 'march.csv', counts },
  ...{ accountIds: [testId(1)], firstDate: '2026-03-02', lastDate: '2026-03-16' },
  ...{ createdAt: '2026-03-20T15:00:00.000Z', committedAt: '2026-03-20T15:01:00.000Z' },
  undoneAt: null,
};
const mapping: CsvMapping = {
  ...{ format: 'csv', delimiter: ',', skipRows: 0, hasHeader: true, date: 0, dateOrder: 'YMD' },
  ...{ decimal: '.', amount: { kind: 'signed', column: 2 }, payee: [1], memo: [] },
  ...{ category: null, tags: null, notes: null, externalId: null, checkNumber: null },
  ...{ status: null, balance: null, currency: null, accountKey: [], accountName: null },
  ...{ negate: false, idsUnstable: false, memoAsPayee: false },
};
const column = (index: number, name: string, sample: string, words: string[] = []) => ({
  ...{ index, name, samples: [sample], words },
});
const preview: ImportPreview = {
  ...{ ...batch, status: 'preview', committedAt: null, mapping, blockers: [], plan: 'plan 0' },
  ...{ mappingFrom: 'detected', profileName: null, profileAccountId: null, lapsed: 0 },
  ...{ bank: null, categories: [], newTags: [] },
  columns: [
    column(0, 'Date', '2026-03-02'),
    column(1, 'Description', 'TINY KETTLE'),
    column(2, 'Amount', '-4.75'),
    column(3, 'Other', '9.00'),
    column(4, 'Kind', 'Achat', ['Achat', 'Dépôt', 'Frais']),
  ],
  routes: [{ key: '', name: null, currency: null, rows: 3, accountId: testId(1) }],
  balances: [{ accountId: testId(1), date: '2026-03-16', balance: 507_873, kept: false }],
  sums: [{ currency: 'CAD', moneyIn: 0, moneyOut: -475 }],
  proposed: { new: 1, match: 1, duplicate: 1, deleted: 0, invalid: 0 },
  ...{ linesLeftOut: 1, hasInvestments: false, balanceDisagrees: false, importedBefore: null },
};
const blocker = (
  about: ImportBlocker['about'],
  reason: ImportBlocker['reason'],
  lines = [2],
): ImportBlocker => ({ about, reason, lines, rows: 3 });

const row = (line: number, payeeName: string, rest: Partial<ImportRow> = {}): ImportRow => ({
  ...{ line, payeeName, accountId: testId(1), date: '2026-03-05', amount: -475 },
  ...{ description: payeeName.toUpperCase(), categoryId: null, newCategory: null, tags: [] },
  ...{ notes: null, pending: false, proposal: 'new', action: 'add', actions: ['add', 'skip'] },
  ...{ problem: null, rowNotes: [], existing: null, ...rest },
});
const existing = {
  ...{ id: testId(80), date: '2026-03-04', amount: -400, payeeName: 'Bistro' },
  ...{ pending: true, byHand: false },
};
const rows = [
  row(2, 'Tiny Kettle'),
  row(3, 'Bistro', {
    ...{ proposal: 'match', action: 'match', actions: ['match', 'add', 'skip'], existing },
    rowNotes: ['amount_changed'],
  }),
  row(4, 'Grocer', { proposal: 'duplicate', action: 'skip', actions: ['skip', 'add'], existing }),
];

type Shown = ImportPreview | ImportBatch;
type Request = Parameters<Parameters<typeof openPage>[1]>[0];

/**
 * Opens an import on a server that remembers what it said last. `answer` says what comes of a change,
 * or of a request for rows; without one, all stays as it is.
 */
function open(start: Shown, answer: (request: Request, now: Shown) => unknown = () => undefined) {
  let now = start;
  return openPage(`/settings/import/${batch.id}`, async (request) => {
    const { method, path, query } = request;
    const own = await answer(request, now);
    if (method === 'GET') {
      if (own !== undefined || path.endsWith('/undo')) return own;
      if (!path.endsWith('/rows')) return now;
      const after = rows.filter(({ line }) => line > Number(query.get('cursor') ?? 0));
      return { items: after, nextCursor: null, plan: 'plan' in now ? now.plan : '' };
    }
    if (own instanceof Response) return own;
    now = (own as Shown | undefined) ?? now;
    return now;
  });
}
/** An answer that waits until it is let go. */
function gate() {
  let release = () => {};
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { opened, release: () => release() };
}
const isRows = ({ method, path }: Request) => method === 'GET' && path.endsWith('/rows');
const isPage = (request: Request) => isRows(request) && !request.query.has('limit');

const importButton = () => screen.findByRole('button', { name: /^(Import|Finish)/ });
/** What the list next to the button says is still open. */
const stillOpen = () =>
  within(screen.getByRole('list', { name: 'Still open' }))
    .getAllByRole('button')
    .map((button) => button.textContent);
const isHeld = async () => (await importButton()).getAttribute('aria-disabled') === 'true';
const canImport = () => waitFor(async () => expect(await isHeld()).toBe(false));
/** The card of the question with this text. */
const question = async (text: RegExp) => within(await screen.findByRole('region', { name: text }));

const option = async (menu: string | RegExp, name: string | RegExp) => {
  fireEvent.click(await screen.findByRole('combobox', { name: menu }));
  const item = await screen.findByRole('option', { name });
  // The list only takes a click that began on it.
  fireEvent.pointerDown(item);
  fireEvent.click(item);
};
const body = (changes: { body: unknown }[]) => changes.at(-1)?.body;

describe('a waiting import', () => {
  it('says what will happen, to every row and in all', async () => {
    open(preview);
    const table = within(
      await screen.findByRole('grid', { name: 'Rows of the file' }, { timeout: 15_000 }),
    );
    expect(await table.findByText(/It was pending: Bistro/)).toBeTruthy();
    expect(table.getByText(/The amount changes from/).textContent).toContain('-$4.00 to -$4.75');
    const totals = screen.getByRole('region', { name: 'What will happen' });
    expect(totals.textContent).toMatch(/Added1.*\$4\.75 out.*Matched1.*Left out1/);
    expect(totals.textContent).toContain('Everyday held $5,078.73');
    expect(screen.getByText(/1 line without a date was left out/)).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Already here 1' })).toBeTruthy();
  }, 20_000);

  it('changes one row, or all of a kind', async () => {
    const changes = open(preview);
    await option('What to do with Tiny Kettle, line 2', 'Leave out');
    await waitFor(() => expect(body(changes)).toEqual({ action: 'skip', rows: { lines: [2] } }));
    fireEvent.click(screen.getByRole('radio', { name: 'New 1' }));
    const all = await screen.findByText('For all of these:');
    fireEvent.click(within(all.parentElement as HTMLElement).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(body(changes)).toEqual({ action: 'add', rows: { proposal: 'new', except: [] } }),
    );
  });

  it('sends each account of the file to one here, or leaves it out', async () => {
    const routes = [
      { key: '00-1', name: null, currency: 'CAD', rows: 2 },
      { key: '00-2', name: null, currency: 'USD', rows: 1 },
    ];
    const changes = open({ ...preview, routes, blockers: [blocker('account', 'missing', [])] });
    await waitFor(() => expect(stillOpen()).toEqual(['Choose an account']));
    fireEvent.click(await screen.findByRole('combobox', { name: /^Account for Account 00-2/ }));
    await screen.findByRole('option', { name: /Travel card/ });
    expect(screen.queryByRole('option', { name: /Everyday/ }), 'another currency').toBeNull();
    fireEvent.click(screen.getByRole('option', { name: /Travel card/ }));
    const usd = { key: '00-2', currency: 'USD' };
    await waitFor(() =>
      expect(body(changes)).toEqual({ routes: [{ ...usd, accountId: testId(3) }] }),
    );
    await waitFor(() => expect(changes).toHaveLength(1));
    press('Leave out Account 00-2');
    await waitFor(() => expect(body(changes)).toEqual({ routes: [{ ...usd, accountId: null }] }));
  });

  it('finds, chooses and adds categories', async () => {
    const other = { rows: 1, categoryId: null, create: false, canCreate: true };
    const categories = [
      { ...other, path: 'Food', categoryId: testId(10) },
      { ...other, path: 'Kites' },
      { ...other, path: 'Boats' },
    ];
    const changes = open({ ...preview, categories });
    fireEvent.click(await screen.findByRole('button', { name: 'Add the 2 missing ones' }));
    await waitFor(() =>
      expect(body(changes)).toEqual({
        categories: [
          { path: 'Food', categoryId: testId(10), create: false },
          { path: 'Kites', categoryId: null, create: true },
          { path: 'Boats', categoryId: null, create: true },
        ],
      }),
    );
    await choose(/^Category for Kites/, /^Fuel/);
    await waitFor(() =>
      expect(body(changes)).toMatchObject({
        categories: [{}, { path: 'Kites', categoryId: testId(14), create: false }, {}],
      }),
    );
  });

  it('is saved as it is on screen, and once, however often the button is pressed', async () => {
    const { opened, release } = gate();
    const changes = open(preview, async ({ method }) => {
      if (method !== 'POST') return;
      await opened;
      return batch;
    });
    await canImport();
    const button = await importButton();
    expect(button.textContent).toBe('Import 2 transactions');
    act(() => {
      button.click();
      button.click();
    });
    release();
    expect(await screen.findByRole('heading', { name: 'Imported on Mar 20, 2026' })).toBeTruthy();
    expect(changes.map(({ body }) => body)).toEqual([{ expect: 'plan 0' }]);
    const link = screen.getByRole('link', { name: 'See them in Everyday' });
    expect(link.getAttribute('href')).toBe(
      `/transactions?account=${testId(1)}&date=2026-03-02..2026-03-16`,
    );
  });

  it('gives its way of reading a name, which has to be one', async () => {
    const changes = open(preview, ({ method }) => (method === 'POST' ? batch : undefined));
    await canImport();
    fireEvent.click(screen.getByRole('checkbox', { name: /Give this way to read a file a name/ }));
    const name = screen.getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: '   ' } });
    press('Import 2 transactions');
    expect((await screen.findByRole('alert')).textContent).toBe('Give it a name');
    expect(document.activeElement).toBe(name);
    expect(changes).toEqual([]);
    fireEvent.change(name, { target: { value: ' Chequing ' } });
    press('Import 2 transactions');
    await waitFor(() =>
      expect(body(changes)).toEqual({ expect: 'plan 0', profileName: 'Chequing' }),
    );
  });

  it('shows what is true now when that is something else by the time it is saved', async () => {
    const next = { ...preview, plan: 'plan 1', counts: { ...counts, added: 0, duplicate: 2 } };
    let hasChanged = false;
    open(preview, ({ method, path }) => {
      if (method === 'POST') {
        hasChanged = true;
        return refusal(409, 'preview_changed', 'Look at the preview again.', next);
      }
      if (!hasChanged) return;
      return path.endsWith('/rows') ? { items: rows, nextCursor: null, plan: 'plan 1' } : next;
    });
    await canImport();
    press('Import 2 transactions');
    expect(await screen.findByText('Look at the preview again.')).toBeTruthy();
    expect((await importButton()).textContent).toBe('Import 1 transaction');
  });

  it('counts what is left out and what cannot be read, each for itself', async () => {
    open({
      ...{ ...preview, counts: { ...counts, invalid: 4 } },
      routes: [
        ...preview.routes,
        { key: '00-9', name: null, currency: 'CAD', rows: 5, accountId: null },
      ],
    });
    const totals = await screen.findByRole('region', { name: 'What will happen' });
    expect(totals.textContent).toContain('Left out6');
    expect(totals.textContent).toContain('5 rows of an account you leave out');
    expect(totals.textContent).toContain('Cannot be read4These will be missing.');
  });

  it('promises nothing about rows it did not recognise', async () => {
    const importedBefore = '2026-03-20T15:00:00.000Z';
    open({ ...preview, importedBefore });
    expect(
      await screen.findByText(/on Mar 20, 2026\. 2 rows of it were recognised\./),
    ).toBeTruthy();
    cleanup();
    const proposed = { new: 3, match: 0, duplicate: 0, deleted: 0, invalid: 0 };
    open({ ...preview, importedBefore, proposed });
    expect(await screen.findByText(/None of its rows were recognised/)).toBeTruthy();
  });

  it('says why rows in another currency are left out, and offers no account for them', async () => {
    const other = { key: '00-9', name: null, currency: 'EUR', rows: 5, accountId: null };
    open({ ...preview, routes: [...preview.routes, other] });
    expect(await screen.findByText(/the rows in EUR are left out/)).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: /Account 00-9/ })).toBeNull();
  });

  it('says when choices for rows no longer count', async () => {
    open({ ...preview, lapsed: 2 });
    expect(
      await screen.findByText(/2 choices you made for single rows no longer count/),
    ).toBeTruthy();
  });

  it('names the account that a saved way of reading is for', async () => {
    const saved = { mappingFrom: 'profile' as const, profileName: 'Mine' };
    open({ ...preview, ...saved, profileAccountId: testId(1) });
    expect(await screen.findByText(/“Mine”, which you saved before for Everyday\./)).toBeTruthy();
  });
});

describe('what the file does not say itself', () => {
  const dates = blocker('dateOrder', 'unproven');
  const signs = blocker('sign', 'unproven', [2, 3]);
  /** Takes away the questions that were answered, and changes the mapping. */
  const settle = ({ method, body }: Request, now: Shown) => {
    if (method !== 'PUT' || !('blockers' in now)) return;
    const { answers = [], mapping = now.mapping } = body as ImportSetup;
    const isAnswered = ({ about }: ImportBlocker) => answers.some((given) => given.about === about);
    return { ...now, mapping, blockers: now.blockers.filter((open) => !isAnswered(open)) };
  };

  it('is asked one by one, and each answer settles its own question only', async () => {
    const changes = open({ ...preview, blockers: [dates, signs] }, settle);
    const days = await question(/can be read in more than one way/);
    const ways = await question(/Nothing in this file proves/);
    expect(stillOpen()).toEqual(['Check the days', 'Check which way the money went']);
    await ways.findByText('Bistro');
    expect(ways.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Line 2Mar 5, 2026Tiny Kettle$4.75 went out',
      'Line 3Mar 5, 2026Bistro$4.75 went out',
    ]);
    const agree = days.getByRole('button', { name: 'This is right' });
    await waitFor(() => expect(agree.getAttribute('aria-disabled')).not.toBe('true'));
    agree.focus();
    fireEvent.click(agree);
    await waitFor(() => expect(stillOpen()).toEqual(['Check which way the money went']));
    expect(body(changes)).toEqual({ answers: [{ about: 'dateOrder', reason: 'unproven' }] });
    expect(document.activeElement?.textContent, 'the next question').toMatch(
      /^Nothing in this file/,
    );
    expect(await isHeld()).toBe(true);

    fireEvent.click(ways.getByRole('button', { name: 'It went the other way' }));
    await canImport();
    expect(body(changes)).toEqual({
      ...{
        mapping: { ...mapping, negate: true },
        answers: [{ about: 'sign', reason: 'unproven' }],
      },
    });
    expect(screen.queryByRole('list', { name: 'Still open' })).toBeNull();
  });

  it.each([
    [blocker('dateOrder', 'contradicted'), 'How these days are written', /^Day first/, 'dateOrder'],
    [blocker('decimal', 'unproven'), 'How these cents are written', /^Comma/, 'decimal'],
    [blocker('date', 'several'), 'Column with the date', 'Other', 'date'],
    [blocker('amount', 'several'), 'Column with the amount', 'Other', 'amount'],
  ])('can be settled by another choice: %o', async (open_, menu, choice, part) => {
    const changes = open({ ...preview, blockers: [open_] }, settle);
    const agree = await screen.findByRole('button', { name: 'This is right' });
    await waitFor(() => expect(agree.getAttribute('aria-disabled')).not.toBe('true'));
    await option(menu, choice);
    await canImport();
    const values = {
      ...{ dateOrder: 'DMY', decimal: ',', date: 3, amount: { kind: 'signed', column: 3 } },
    };
    const { about, reason } = open_;
    expect(body(changes)).toMatchObject({
      ...{ mapping: { [part]: values[part as keyof typeof values] }, answers: [{ about, reason }] },
    });
  });

  it('is chosen, not agreed to, when it is missing', async () => {
    const changes = open(
      { ...preview, mapping: { ...mapping, date: null }, blockers: [blocker('date', 'missing')] },
      settle,
    );
    const card = await question(/No column looks like the date/);
    expect(card.queryByRole('button', { name: 'This is right' })).toBeNull();
    await option('Column with the date', 'Other');
    await waitFor(() => expect(body(changes)).toEqual({ mapping: { ...mapping, date: 3 } }));
    expect(await isHeld(), 'the server has not said that all is well').toBe(true);
  });

  it('is agreed to only when the rows are on screen as they are read now', async () => {
    const { opened, release } = gate();
    open({ ...preview, blockers: [signs] }, async (request, now) => {
      if (!isRows(request) || !request.query.has('limit')) return settle(request, now);
      await opened;
      return undefined;
    });
    const card = await question(/Nothing in this file proves/);
    const agree = card.getByRole('button', { name: 'This is right' });
    expect(agree.getAttribute('aria-disabled')).toBe('true');
    release();
    await waitFor(() => expect(agree.getAttribute('aria-disabled')).not.toBe('true'));
    cleanup();

    const routes = [{ key: '', name: null, currency: null, rows: 3 }];
    const each = blocker('sign', 'unproven', [2, 3, 5]);
    open({ ...preview, routes, blockers: [blocker('account', 'missing', []), each] });
    const early = await question(/Nothing in this file proves/);
    expect(early.getByText(/such as lines 2, 3 and 5 of the file\. Choose where/)).toBeTruthy();
    expect(early.getByRole('button', { name: 'This is right' }).getAttribute('aria-disabled')).toBe(
      'true',
    );
  });

  it('holds the import back when this page does not know the question', async () => {
    const strange = { ...blocker('sign', 'unproven', [7]), about: 'tides' } as unknown;
    open({ ...preview, blockers: [strange as ImportBlocker] });
    const card = await question(/does not know a question about this file \(tides, unproven\)/);
    expect(card.getByText(/It is about line 7 of the file/)).toBeTruthy();
    expect(card.queryByRole('button')).toBeNull();
    expect(stillOpen()).toEqual(['Something this page does not know is open (tides, unproven)']);
    expect(await isHeld()).toBe(true);
  });

  it('names the bank it looks like, and shows a row of each account to agree to', async () => {
    const routes = [
      { key: '4567#ABC', name: 'Chequing', currency: 'CAD', rows: 2, accountId: testId(1) },
      { key: '4242#ABD', name: null, currency: 'USD', rows: 1, accountId: testId(3) },
    ];
    const bank = { name: 'Puffin Bank', isVerified: false };
    const start = { ...preview, routes, bank, blockers: [blocker('bank', 'unproven', [2, 3])] };
    const other = rows.map((row) => (row.line === 3 ? { ...row, accountId: testId(3) } : row));
    const changes = open(start, (request, now) => {
      if (isRows(request)) {
        const after = other.filter(({ line }) => line > Number(request.query.get('cursor') ?? 0));
        return { items: after, nextCursor: null, plan: 'plan 0' };
      }
      return request.method === 'PUT' ? { ...now, blockers: [] } : undefined;
    });
    expect(
      await screen.findByText(/a file from Puffin Bank.*not checked with a real file yet/),
    ).toBeTruthy();
    expect(
      await screen.findByRole('combobox', { name: /^Account for Chequing ending in 4567/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole('combobox', { name: /^Account for Account ending in 4242/ }),
    ).toBeTruthy();
    expect(stillOpen()).toEqual(['Check that the bank’s file is read the right way']);
    const card = await question(/never seen a real file from this bank/);
    expect((await card.findByText('in Everyday')).parentElement?.textContent).toContain('Line 2');
    expect(card.getByText('in Travel card').parentElement?.textContent).toContain('Line 3');
    const agree = card.getByRole('button', { name: 'This is right' });
    await waitFor(() => expect(agree.getAttribute('aria-disabled')).not.toBe('true'));
    fireEvent.click(agree);
    await waitFor(() =>
      expect(body(changes)).toEqual({ answers: [{ about: 'bank', reason: 'unproven' }] }),
    );
    await canImport();
  });

  it('is asked again when another account makes it a question', async () => {
    const changes = open(preview, ({ method }, now) =>
      method === 'PUT' ? { ...now, blockers: [blocker('sign', 'contradicted')] } : undefined,
    );
    await canImport();
    await choose(/^Account for This file/, /Travel card/);
    await waitFor(() => expect(stillOpen()).toEqual(['Check which way the money went']));
    expect(await isHeld()).toBe(true);
    expect(changes).toHaveLength(1);
  });

  it('includes every word for a direction, none of them guessed', async () => {
    const typed = { kind: 'typed' as const, column: 2, type: 4, out: [], in: [] };
    const start = { ...preview, mapping: { ...mapping, amount: typed } };
    const changes = open({ ...start, blockers: [blocker('words', 'unproven')] }, settle);
    const card = await question(/Which way did the money go/);
    const menus = card.getAllByRole('combobox');
    expect(menus.map((menu) => menu.getAttribute('aria-label'))).toEqual([
      ...['What Achat means', 'What Dépôt means', 'What Frais means'],
    ]);
    expect(menus.every((menu) => menu.textContent?.startsWith('Choose'))).toBe(true);
    await option('What Achat means', 'Money out');
    await waitFor(() =>
      expect(body(changes)).toEqual({
        mapping: { ...mapping, amount: { ...typed, out: ['Achat'] } },
      }),
    );
    expect(await isHeld()).toBe(true);
    expect(card.getByRole('button', { name: 'Leave these rows out' })).toBeTruthy();
  });
});

describe('a change to how the file is read', () => {
  it('holds the import back while only half of it is made, also with the settings closed', async () => {
    const changes = open(preview);
    await canImport();
    press('Change this');
    await option('What Amount holds', 'Money out');
    press('Hide the settings');
    expect((await screen.findByRole('alert')).textContent).toContain('“Money in”');
    expect(stillOpen()).toEqual(['Choose the column for “Money in”']);
    fireEvent.submit((await importButton()).closest('form') as HTMLFormElement);
    expect(changes).toEqual([]);

    press('Take the change back');
    await canImport();
    press('Change this');
    await option('What Amount holds', 'Money out');
    await option('What Other holds', 'Money in');
    const amount = { kind: 'debitCredit', debit: 2, credit: 3 };
    await waitFor(() => expect(body(changes)).toEqual({ mapping: { ...mapping, amount } }));
    await canImport();
    expect(changes).toHaveLength(1);
  });

  it('can say where the rows begin and what is between the columns', async () => {
    const changes = open(preview, ({ method, body }, now) =>
      method === 'PUT' ? { ...now, ...(body as object) } : undefined,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Change this' }));
    const lines = screen.getByRole('textbox', { name: 'Lines to skip at the top' });
    fireEvent.change(lines, { target: { value: '3x' } });
    fireEvent.blur(lines);
    expect((await screen.findByRole('alert')).textContent).toBe('A number from 0 to 1000');
    expect(changes).toEqual([]);
    fireEvent.change(lines, { target: { value: '3' } });
    fireEvent.keyDown(lines, { key: 'Enter' });
    fireEvent.click(
      screen.getByRole('switch', { name: 'The first line holds the names of the columns' }),
    );
    await option('Between the columns', 'Semicolons');
    const all = { ...mapping, skipRows: 3, hasHeader: false, delimiter: ';' };
    await waitFor(() => expect(body(changes)).toEqual({ mapping: all }));
  });

  it('is built on the one before it, however quick they follow', async () => {
    const { opened, release } = gate();
    const changes = open(preview, async ({ method, body }, now) => {
      if (method !== 'PUT') return;
      await opened;
      return { ...now, ...(body as object) };
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Change this' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Swap money in and money out' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Take the payee from the details' }));
    const both = ['Swap money in and money out', 'Take the payee from the details'].map((name) =>
      screen.getByRole('switch', { name }),
    );
    await waitFor(() =>
      expect(both.map((flag) => flag.getAttribute('aria-checked'))).toEqual(['true', 'true']),
    );
    expect(changes, 'one at a time').toHaveLength(1);
    release();
    await waitFor(() => expect(changes).toHaveLength(2));
    expect(body(changes)).toEqual({ mapping: { ...mapping, negate: true, memoAsPayee: true } });
  });

  it('holds the import back while it is on its way, and until its rows are here', async () => {
    const [change, more] = [gate(), gate()];
    open(preview, async (request, now) => {
      if (request.method === 'PUT') {
        await change.opened;
        return { ...now, plan: 'plan 1' };
      }
      if (isRows(request) && 'plan' in now && now.plan === 'plan 1') await more.opened;
      return undefined;
    });
    await canImport();
    press('Change this');
    fireEvent.click(screen.getByRole('switch', { name: 'Swap money in and money out' }));
    await waitFor(async () => expect(await isHeld()).toBe(true));
    change.release();
    const saved = screen.getByRole('switch', { name: 'Swap money in and money out' });
    // What the server made of it is here, but not its rows.
    await waitFor(() => expect(saved.getAttribute('aria-checked')).toBe('false'));
    expect(await isHeld()).toBe(true);
    expect(screen.getByText('Reading the rows…')).toBeTruthy();
    more.release();
    await canImport();
  });

  it('holds the import back when its rows do not come, and says so they do not come', async () => {
    let isBroken = false;
    open(preview, (request, now) => {
      if (request.method === 'PATCH') {
        isBroken = true;
        return { ...now, plan: 'plan 1' };
      }
      if (isRows(request) && isBroken) return refusal(400, 'broken', 'It broke.');
    });
    await canImport();
    await option('What to do with Tiny Kettle, line 2', 'Leave out');
    expect((await screen.findByRole('alert')).textContent).toContain('out of date: It broke.');
    expect(await isHeld()).toBe(true);
    isBroken = false;
    press('Load them again');
    await canImport();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('that is refused leaves the page as the server has it now', async () => {
    let isRefused = false;
    open(preview, ({ method, path }) => {
      if (method === 'PUT') {
        isRefused = true;
        return refusal(422, 'no_such_column', 'The file has no such column');
      }
      if (isRefused && path.endsWith(batch.id)) return { ...preview, lapsed: 1 };
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Change this' }));
    const swap = screen.getByRole('switch', { name: 'Swap money in and money out' });
    fireEvent.click(swap);
    expect(await screen.findByText('The file has no such column')).toBeTruthy();
    expect(
      await screen.findByText(/1 choice you made for single rows no longer counts/),
    ).toBeTruthy();
    expect(swap.getAttribute('aria-checked')).toBe('false');
    await canImport();
  });

  it('is not followed by more of the old rows', async () => {
    const { opened, release } = gate();
    const asked: string[] = [];
    open(preview, async (request, now) => {
      if (request.method === 'PATCH') return { ...now, plan: 'plan 1' };
      if (!isPage(request) || !('plan' in now)) return;
      const cursor = Number(request.query.get('cursor'));
      asked.push(`${now.plan} from ${cursor}`);
      if (now.plan === 'plan 0' && cursor > 0) {
        await opened;
        // What a server says that had the change before it read the rows.
        return { items: [row(5, 'Late')], nextCursor: null, plan: now.plan };
      }
      const items = cursor === 0 ? rows : [row(5, 'Second page')];
      return { items, nextCursor: cursor === 0 ? 4 : null, plan: now.plan };
    });
    await screen.findByText('Tiny Kettle');
    await waitFor(() => expect(asked).toEqual(['plan 0 from 0', 'plan 0 from 4']));
    await option('What to do with Tiny Kettle, line 2', 'Leave out');
    release();
    expect(await screen.findByText('Second page')).toBeTruthy();
    expect(screen.queryByText('Late')).toBeNull();
    await canImport();
    expect(asked.slice(2)).toEqual(['plan 1 from 0', 'plan 1 from 4']);
  });
});

describe('the settings of a file', () => {
  it('hide amounts when the rest of the app does', () => {
    const none = () => {};
    const changes = { shown: preview, isPending: false, half: null, forget: none, read: none };
    renderWithReference(
      <PrivacyProvider hidden>
        <Reading changes={{ ...changes, setUp: none, decide: none }} />
      </PrivacyProvider>,
    );
    press('Change this');
    const columns = screen.getByRole('list', { name: 'Columns of the file' });
    expect(columns.textContent).toContain('2026-03-02');
    expect(columns.textContent).toContain('TINY KETTLE');
    expect(columns.textContent).not.toMatch(/4\.75|9\.00/);
  });
});

describe('undoing', () => {
  const plan: UndoPlan = {
    ...{ removed: 5, edited: 2, restored: 1, deletedAgain: 0, balances: 1, blockedBy: [] },
  };

  it('says what goes, and asks about what was changed since', async () => {
    const changes = open(batch, ({ path, method }) =>
      path.endsWith('/undo') && method === 'GET' ? plan : undefined,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Undo…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Undo march.csv?' });
    expect(dialog.textContent).toContain('5 transactions will be removed.');
    expect(dialog.textContent).toContain('1 matched transaction will lose');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Remove them too' }));
    expect(dialog.textContent).toContain('7 transactions will be removed.');
    press('Undo import');
    await waitFor(() => expect(body(changes)).toEqual({ edited: 'remove' }));
  });

  it('leads to the later import that has to go first', async () => {
    const later = { id: testId(91), fileName: 'april.csv', committedAt: null };
    const changes = open(batch, ({ path }) =>
      path.endsWith('/undo') ? { ...plan, blockedBy: [later] } : undefined,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Undo…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Undo a later import first' });
    expect(dialog.textContent).toContain('april.csv changed transactions of this import');
    expect(within(dialog).queryByRole('button', { name: 'Undo import' })).toBeNull();
    expect(changes).toEqual([]);
  });
});

describe('the list of imports', () => {
  const openList = (items: unknown) =>
    openPage('/settings/import', ({ path }) =>
      path.endsWith('/profiles') ? { items: [] } : items,
    );

  it('shows what came of each, and which are waiting', async () => {
    openList({
      items: [{ ...preview, id: testId(92), fileName: 'april.csv' }, batch],
      nextCursor: null,
    });
    expect(await screen.findByRole('link', { name: 'april.csv' })).toBeTruthy();
    expect(screen.getByText('Waiting for you')).toBeTruthy();
    expect(screen.getByText('1 added, 1 matched, 1 already here')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Undo / })).toHaveLength(1);
  });

  it('says so when there is none, or when it cannot load', async () => {
    openList({ items: [], nextCursor: null });
    expect(await screen.findByRole('heading', { name: 'Nothing imported yet' })).toBeTruthy();
    cleanup();
    openList(refusal(400, 'broken', 'It broke.'));
    expect(await screen.findByText('Your imports could not load')).toBeTruthy();
  });

  it('shows the day it is for the owner, not the one in the time', async () => {
    const createdAt = new Date(2026, 2, 20, 23, 30).toISOString();
    const early = new Date(2026, 2, 22, 0, 30).toISOString();
    openList({
      items: [
        { ...batch, createdAt },
        { ...batch, id: testId(93), createdAt: early },
      ],
      nextCursor: null,
    });
    expect(await screen.findByText('Mar 20, 2026')).toBeTruthy();
    expect(screen.getByText('Mar 22, 2026')).toBeTruthy();
  });

  it('opens the file that was read, with the focus on its page', async () => {
    openPage('/settings/import', ({ method, path }) => {
      if (path.endsWith('/profiles')) return { items: [] };
      if (path.endsWith('/rows')) return { items: rows, nextCursor: null, plan: 'plan 0' };
      if (method === 'POST' || path.endsWith(batch.id)) return preview;
      return { items: [], nextCursor: null };
    });
    const input = await screen.findByLabelText('Statement file');
    fireEvent.change(input, { target: { files: [new File(['x'], 'march.csv')] } });
    expect(await screen.findByRole('heading', { name: 'march.csv', level: 1 })).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.tagName).toBe('MAIN'));
  });

  it('says when the saved ways to read a file cannot load', async () => {
    openPage('/settings/import', ({ path }) =>
      path.endsWith('/profiles')
        ? refusal(400, 'broken', 'It broke.')
        : { items: [], nextCursor: null },
    );
    expect(await screen.findByText('Your saved ways could not load')).toBeTruthy();
  });

  it('refuses a file that is too large without sending it', async () => {
    const changes = openList({ items: [], nextCursor: null });
    const file = new File(['x'], 'big.csv');
    Object.defineProperty(file, 'size', { value: 11 * 1024 * 1024 });
    fireEvent.change(await screen.findByLabelText('Statement file'), { target: { files: [file] } });
    expect((await screen.findByRole('alert')).textContent).toContain('too large');
    expect(changes).toEqual([]);
  });
});
