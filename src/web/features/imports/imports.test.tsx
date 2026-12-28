import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CsvMapping,
  ImportBlocker,
  ImportFolder,
  ImportFolderStatus,
  ImportPreview,
  ImportRow,
  ImportSetup,
  SavedImport,
  UndoPlan,
} from '@/shared/imports';
import { PrivacyProvider } from '@/web/components/money';
import {
  choose,
  openPage,
  press,
  refusal,
  scrollToEnd,
  serveLongList,
} from '@/web/features/records/testing';
import { renderWithReference, testId, withRestore } from '@/web/lib/testing';
import { useSaveFolder } from './queries';
import { Reading } from './setup';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const counts = {
  ...{ added: 1, restored: 0, matched: 1, duplicate: 1, deleted: 0, skipped: 0, invalid: 0 },
};
const batch: SavedImport = {
  ...{ id: testId(90), status: 'committed', source: 'file', fileName: 'march.csv', counts },
  ...{ accountIds: [testId(1)], firstDate: '2026-03-02', lastDate: '2026-03-16' },
  ...{ createdAt: '2026-03-20T15:00:00.000Z', committedAt: '2026-03-20T15:01:00.000Z' },
  ...{ undoneAt: null, slowRuleIds: [], kept: 0, gaps: [] },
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
  ...{
    categories: [],
    newTags: [],
    balancesLeftOut: [],
    reusedIds: 0,
    splitParts: 0,
    rowsFarAhead: 0,
    notedRows: 0,
  },
  bank: null,
  columns: [
    column(0, 'Date', '2026-03-02'),
    column(1, 'Description', 'TINY KETTLE'),
    column(2, 'Amount', '-4.75'),
    column(3, 'Other', '9.00'),
    column(4, 'Kind', 'Achat', ['Achat', 'Dépôt', 'Frais']),
  ],
  routes: [{ key: '', name: null, currency: null, rows: 3, accountId: testId(1) }],
  balances: [
    { accountId: testId(1), date: '2026-03-16', balance: 507_873, kept: false, ledger: 607_873 },
  ],
  sums: [{ currency: 'CAD', moneyIn: 0, moneyOut: -475 }],
  proposed: { new: 1, match: 1, duplicate: 1, deleted: 0, invalid: 0 },
  ...{ linesLeftOut: 1, hasInvestments: false, balanceDisagrees: false, importedBefore: null },
  ...{ fileLines: 8, startAccountId: null },
};
const blocker = (
  about: ImportBlocker['about'],
  reason: ImportBlocker['reason'],
  lines = [2],
): ImportBlocker => ({ about, reason, lines, rows: 3, waitsFor: [] });

const row = (line: number, payeeName: string, rest: Partial<ImportRow> = {}): ImportRow => ({
  ...{ line, payeeName, accountId: testId(1), date: '2026-03-05', amount: -475 },
  ...{ description: payeeName.toUpperCase(), categoryId: null, newCategory: null, tags: [] },
  ...{
    notes: null,
    parts: 0,
    pending: false,
    proposal: 'new',
    action: 'add',
    actions: ['add', 'skip'],
  },
  ...{ problem: null, rowNotes: [], existing: null, ...rest },
});
const existing = {
  ...{ id: testId(80), date: '2026-03-04', amount: -400, payeeName: 'Bistro' },
  ...{ pending: true, byHand: false, inOtherCurrency: false },
};
const rows = [
  row(2, 'Tiny Kettle'),
  row(3, 'Bistro', {
    ...{ proposal: 'match', action: 'match', actions: ['match', 'add', 'skip'], existing },
    rowNotes: ['amount_changed'],
  }),
  row(4, 'Grocer', { proposal: 'duplicate', action: 'skip', actions: ['skip', 'add'], existing }),
];

const noFolder: ImportFolderStatus = {
  ...{ path: null, autoSave: false, moveDone: false, error: null, files: [], changedAt: null },
};

type Shown = ImportPreview | SavedImport;
type Request = Parameters<Parameters<typeof openPage>[1]>[0];

/**
 * Opens an import on a server that remembers what it said last. `answer` says what comes of a change,
 * or of a request for rows; without one, all stays as it is.
 */
function open(start: Shown, answer: (request: Request, now: Shown) => unknown = () => undefined) {
  let now = start;
  const changes = openPage(`/settings/import/${batch.id}`, async (request) => {
    if (isCatchUp(request)) {
      // Not one of the owner's.
      changes.splice(changes.indexOf(request), 1);
      return now;
    }
    const { method, path, query } = request;
    const own = await answer(request, now);
    if (method === 'GET') {
      if (own !== undefined || path.endsWith('/undo')) return own;
      if (!path.endsWith('/rows')) return now;
      const wanted = query.get('proposal');
      const after = rows.filter(
        ({ line, proposal }) =>
          line > Number(query.get('cursor') ?? 0) && (!wanted || proposal === wanted),
      );
      return { items: after, nextCursor: null, plan: 'plan' in now ? now.plan : '' };
    }
    if (own instanceof Response) return own;
    now = (own as Shown | undefined) ?? now;
    return now;
  });
  return changes;
}
/** What the page sends by itself when somebody comes back to a waiting import. */
const isCatchUp = ({ method, path, body }: Request) =>
  method === 'PUT' && path.endsWith('/setup') && Object.keys(body as object).join() === 'expect';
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
/** What every change says that is made from the first preview. */
const seen = { expect: 'plan 0' };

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
    expect(totals.textContent).toContain(
      'With these rows your records come to $6,078.73, a difference of $1,000.00. Its balance will follow the file.',
    );
    expect(totals.textContent).toContain('Nothing changes for these: 1 already here');
    expect(screen.getByText(/^1 line that is no row was left out, such as a total/)).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Already here 1' })).toBeTruthy();
  }, 20_000);

  it('changes one row, or all of a kind', async () => {
    const changes = open(preview);
    await option('What to do with Tiny Kettle, line 2', 'Leave out');
    await waitFor(() =>
      expect(body(changes)).toEqual({ ...seen, action: 'skip', rows: { lines: [2] } }),
    );
    fireEvent.click(screen.getByRole('radio', { name: 'New 1' }));
    const all = await screen.findByText('For all of these:');
    fireEvent.click(within(all.parentElement as HTMLElement).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(body(changes)).toEqual({
        ...seen,
        action: 'add',
        rows: { proposal: 'new', except: [] },
      }),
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
      expect(body(changes)).toEqual({ ...seen, routes: [{ ...usd, accountId: testId(3) }] }),
    );
    await waitFor(() => expect(changes).toHaveLength(1));
    press('Leave out Account 00-2');
    await waitFor(() =>
      expect(body(changes)).toEqual({ ...seen, routes: [{ ...usd, accountId: null }] }),
    );
  });

  it('says to upload the file again when a restore could not bring it back', async () => {
    open({ ...batch, status: 'failed', counts: null, committedAt: null });
    expect(await screen.findByRole('heading', { name: 'Upload it again' })).toBeTruthy();
    expect(screen.getByText(/A backup leaves out files that wait/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Import another file' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
  });

  it('suggests the account of the last file like it, which one press agrees to', async () => {
    const { accountId: _, ...route } = preview.routes[0] ?? expect.fail('no route');
    const routes = [{ ...route, suggestedId: testId(1) }];
    const start = { ...preview, routes, blockers: [blocker('account', 'missing', [])] };
    const changes = open(start, ({ method }) => (method === 'PUT' ? preview : undefined));
    const use = await screen.findByRole('button', { name: 'Use Everyday' });
    expect(screen.getByText(/last file like this one went to Everyday/)).toBeTruthy();
    expect(await isHeld()).toBe(true);
    use.focus();
    fireEvent.click(use);
    const chosen = { key: '', currency: null, accountId: testId(1) };
    await waitFor(() => expect(body(changes)).toEqual({ ...seen, routes: [chosen] }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Use Everyday' })).toBeNull());
    const picker = screen.getByRole('combobox', { name: /^Account for This file/ });
    await waitFor(() => expect(document.activeElement).toBe(picker));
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
        ...seen,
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

  it('does not promise to add a category that none of its rows needs', async () => {
    const other = { rows: 1, categoryId: null, create: true, canCreate: true };
    const categories = [
      { ...other, path: 'Kites' },
      { ...other, path: 'Boats', isUnused: true as const },
    ];
    open({ ...preview, categories });
    const kites = await screen.findByRole('combobox', { name: /^Category for Kites/ });
    expect(kites.textContent).toContain('Will be added');
    const boats = screen.getByRole('combobox', { name: /^Category for Boats/ });
    expect(boats.textContent).toContain('Not needed');
  });

  it('of an export of this app has nothing to set up, and says which rows are split', async () => {
    const accountId = testId(1);
    const routes = [{ key: testId(70), name: 'Everyday', currency: 'CAD', rows: 1, accountId }];
    open({ ...preview, mapping: { format: 'open-fin' }, columns: [], routes }, (request) =>
      isRows(request)
        ? { items: [row(2, 'Big Shop', { parts: 3 })], nextCursor: null, plan: 'plan 0' }
        : undefined,
    );
    expect(await screen.findByText('Split into 3.')).toBeTruthy();
    expect(screen.getByText(/^This is an export of Open Fin/)).toBeTruthy();
    expect(screen.getByRole('combobox', { name: /^Account for Everyday/ })).toBeTruthy();
    expect(document.body.textContent).not.toContain(testId(70));
    expect(screen.queryByRole('button', { name: 'Change this' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /Give this way to read a file/ })).toBeNull();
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
    expect(changes.map(({ body }) => body)).toEqual([seen]);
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
    await waitFor(() => expect(body(changes)).toEqual({ ...seen, profileName: 'Chequing' }));
  });

  it('keeps the name as it was sent until the import is saved', async () => {
    const { opened, release } = gate();
    open(preview, async ({ method }) => {
      if (method !== 'POST') return;
      await opened;
      return batch;
    });
    await canImport();
    fireEvent.click(screen.getByRole('checkbox', { name: /Give this way to read a file a name/ }));
    const name = screen.getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'Chequing' } });
    press('Import 2 transactions');
    await waitFor(() => expect(name.closest('fieldset')?.disabled).toBe(true));
    release();
    expect(await screen.findByRole('heading', { name: 'Imported on Mar 20, 2026' })).toBeTruthy();
    expect(document.activeElement).toBe(document.querySelector('main'));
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

  it('says which balance is not used, and which ids the bank can have used again', async () => {
    const odd = row(4, 'Grocer', { proposal: 'duplicate', action: 'skip', existing });
    const items = [{ ...odd, rowNotes: ['id_reused'] }];
    const balancesLeftOut = [{ accountId: testId(1), reason: 'left' as const }];
    open({ ...preview, balances: [], balancesLeftOut, reusedIds: 1 }, (request) =>
      isRows(request) ? { items, nextCursor: null, plan: preview.plan } : undefined,
    );
    expect(await screen.findByText(/can be what is left to spend/)).toBeTruthy();
    expect(screen.getByText(/^1 row has the bank id of a transaction that differs/)).toBeTruthy();
    expect(await screen.findByText(/^It has the id of a transaction/)).toBeTruthy();
  });

  it('says that a transaction in another currency now stays as it is', async () => {
    const moved = row(4, 'Cafe', { proposal: 'match', action: 'skip', existing });
    const items = [{ ...moved, actions: ['skip', 'add'], rowNotes: ['other_currency'] }];
    open(preview, (request) =>
      isRows(request) ? { items, nextCursor: null, plan: preview.plan } : undefined,
    );
    expect(await screen.findByText(/to an account in another currency, so it stays/)).toBeTruthy();
  });

  it('does not offer to bring back a deleted one that is in another currency', async () => {
    const moved = { ...existing, inOtherCurrency: true };
    const items = [row(4, 'Cafe', { proposal: 'deleted', action: 'add', existing: moved })];
    open(preview, (request) =>
      isRows(request) ? { items, nextCursor: null, plan: preview.plan } : undefined,
    );
    const choice = await screen.findByRole('combobox', { name: /^What to do with Cafe/ });
    expect(choice.textContent).toContain('Add as another');
  });

  it('compares the balance of the file with the records, when there are any', async () => {
    const [balance] = preview.balances;
    if (!balance) expect.fail('no balance');
    open({ ...preview, balances: [{ ...balance, ledger: 507_873 }] });
    const totals = await screen.findByRole('region', { name: 'What will happen' });
    expect(totals.textContent).toContain('With these rows your records come to the same.');
    cleanup();
    open({ ...preview, balances: [{ ...balance, ledger: null }] });
    const first = await screen.findByRole('region', { name: 'What will happen' });
    expect(first.textContent).toContain('says the file. Its balance will follow the file.');
    cleanup();
    open({ ...preview, balances: [{ ...balance, kept: true }] });
    const kept = await screen.findByRole('region', { name: 'What will happen' });
    expect(kept.textContent).toContain('$1,000.00. Your own balance for that day stays.');
  });

  it('says that a day is far ahead, for the row and for the file', async () => {
    const items = [row(4, 'Grocer', { date: '2099-01-01', rowNotes: ['far_ahead'] })];
    open({ ...preview, rowsFarAhead: 1 }, (request) =>
      isRows(request) ? { items, nextCursor: null, plan: preview.plan } : undefined,
    );
    expect(await screen.findByText(/^1 row that comes in has a day more than a year/)).toBeTruthy();
    expect(await screen.findByText(/^The day is more than a year from now\./)).toBeTruthy();
  });

  it('names the account of each row when the file has several', async () => {
    open(preview);
    const grid = { name: 'Rows of the file' };
    const one = within(await screen.findByRole('grid', grid));
    await one.findByText('Tiny Kettle');
    expect(one.queryByRole('columnheader', { name: 'Account' })).toBeNull();
    cleanup();
    const routes = [
      { key: '00-1', name: null, currency: 'CAD', rows: 2, accountId: testId(1) },
      { key: '00-2', name: null, currency: 'USD', rows: 1, accountId: testId(3) },
    ];
    const items = [row(2, 'Tiny Kettle'), row(3, 'Harbour', { accountId: testId(3) })];
    open({ ...preview, routes }, (request) =>
      isRows(request) ? { items, nextCursor: null, plan: preview.plan } : undefined,
    );
    const two = within(await screen.findByRole('grid', grid));
    await two.findByText('Harbour');
    expect(two.getByRole('columnheader', { name: 'Account' })).toBeTruthy();
    expect(two.getByRole('row', { name: /Tiny Kettle.*Everyday/ })).toBeTruthy();
    expect(two.getByRole('row', { name: /Harbour.*Travel card/ })).toBeTruthy();
  });

  it('is thrown away to start again with the same account', async () => {
    const changes = openPage(`/settings/import/${batch.id}`, ({ method, path }) => {
      if (method === 'DELETE') return null;
      if (path.endsWith('/rows')) return { items: rows, nextCursor: null, plan: 'plan 0' };
      if (path.endsWith('/folder')) return noFolder;
      if (path.endsWith(batch.id) || method === 'PUT') {
        return { ...preview, startAccountId: testId(1) };
      }
      return { items: [], nextCursor: null };
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Throw away…' }));
    await screen.findByRole('alertdialog', { name: 'Throw away march.csv?' });
    press('Throw away');
    expect(await screen.findByRole('combobox', { name: 'Account: Everyday' })).toBeTruthy();
    await waitFor(() => expect(changes.at(-1)?.method).toBe('DELETE'));
  });

  it('says which splits are not whole', async () => {
    const items = [{ ...row(4, 'Big Shop'), rowNotes: ['split_part'] }];
    open({ ...preview, splitParts: 2 }, (request) =>
      isRows(request) ? { items, nextCursor: null, plan: preview.plan } : undefined,
    );
    expect(await screen.findByText(/^The file has only some parts of 2 splits/)).toBeTruthy();
    expect(await screen.findByText(/^The file has only a part of this split/)).toBeTruthy();
  });

  it('is worked out again, once, when somebody comes back to it, as rules can be new', async () => {
    const later = { ...preview, plan: 'plan 1', sums: [] };
    const changes = openPage(`/settings/import/${batch.id}`, ({ method, path }) =>
      path.endsWith('/rows')
        ? {
            items: rows,
            nextCursor: null,
            plan: method === 'GET' && changes[0] ? 'plan 1' : 'plan 0',
          }
        : changes[0]
          ? later
          : preview,
    );
    await canImport();
    await waitFor(() => expect(changes).toHaveLength(1));
    expect(changes).toMatchObject([{ method: 'PUT', body: { expect: 'plan 0' } }]);
    press((await importButton()).textContent ?? '');
    await waitFor(() => expect(changes.at(-1)?.path).toMatch(/commit$/));
    expect(changes).toHaveLength(2);
    expect(body(changes)).toMatchObject({ expect: 'plan 1' });
  });

  it('is left alone when that is not possible, as for one that is saved', async () => {
    const changes = openPage(`/settings/import/${batch.id}`, ({ path }) =>
      path.endsWith('/rows') ? { items: [], nextCursor: null, plan: '' } : batch,
    );
    await screen.findByRole('heading', { name: 'march.csv' });
    expect(changes).toEqual([]);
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

  it.each([
    ['a waiting one', preview],
    ['a saved one', batch],
  ])('names the rules that were too slow for %s', async (_, start) => {
    const names = [
      { id: testId(70), name: 'Coffee' },
      { id: testId(71), name: 'Rent' },
    ];
    const answer = ({ path }: Request) => (path.endsWith('/rules') ? names : undefined);
    const slow = (...ids: number[]) => ({ ...start, slowRuleIds: ids.map(testId) });
    open(slow(70), answer);
    const text = 'took too long, so it was not used for this file.';
    expect(await screen.findByText(`The rule “Coffee” ${text}`)).toBeTruthy();
    cleanup();
    open(slow(70, 71), answer);
    expect(await screen.findByText(/^The rules “Coffee” and “Rent” took too long/)).toBeTruthy();
    cleanup();
    open(slow(79), answer);
    expect(await screen.findByText(`1 rule ${text}`)).toBeTruthy();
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
    const isAnswered = ({ about, account }: ImportBlocker) =>
      answers.some(
        (given) =>
          given.about === about &&
          given.account?.accountKey === account?.accountKey &&
          given.account?.currency === account?.currency,
      );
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
    expect(body(changes)).toEqual({
      ...{ ...seen, answers: [{ about: 'dateOrder', reason: 'unproven' }] },
    });
    expect(document.activeElement?.textContent, 'the next question').toMatch(
      /^Nothing in this file/,
    );
    expect(await isHeld()).toBe(true);

    fireEvent.click(ways.getByRole('button', { name: 'It went the other way' }));
    await canImport();
    expect(body(changes)).toEqual({
      ...{ ...seen, mapping: { ...mapping, negate: true } },
      answers: [{ about: 'sign', reason: 'unproven' }],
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

  it('is asked for each account in the file, and answered for that one', async () => {
    const routes = [
      { key: '00 1', name: null, currency: 'CAD', rows: 2, accountId: testId(1) },
      { key: '00 1', name: null, currency: 'USD', rows: 2, accountId: testId(3) },
      { key: 'B-2', name: null, currency: 'CAD', rows: 1, accountId: testId(1) },
    ];
    const of = (accountKey: string, currency: string) => ({
      ...blocker('sign', 'unproven'),
      account: { accountKey, currency },
    });
    const blockers = [of('00 1', 'CAD'), of('00 1', 'USD'), of('B-2', 'CAD')];
    const changes = open({ ...preview, routes, blockers }, settle);
    await question(/^Account 00 1 in USD: Nothing in this file/);
    const way = 'Check which way the money went in account';
    expect(stillOpen()).toEqual([`${way} 00 1 in CAD`, `${way} 00 1 in USD`, `${way} B-2`]);
    press(`${way} B-2`);
    expect(document.activeElement?.textContent).toMatch(/^Account B-2: /);
    const card = await question(/^Account B-2: /);
    const agree = card.getByRole('button', { name: 'This is right' });
    await waitFor(() => expect(agree.getAttribute('aria-disabled')).not.toBe('true'));
    fireEvent.click(agree);
    await waitFor(() => expect(stillOpen()).toHaveLength(2));
    const account = { accountKey: 'B-2', currency: 'CAD' };
    expect(body(changes)).toEqual({
      ...{ ...seen, answers: [{ about: 'sign', reason: 'unproven', account }] },
    });
    expect(card.queryByRole('button', { name: 'It went the other way' })).toBeNull();
  });

  it('shows the rows of an account that is chosen while another is not', async () => {
    const routes = [
      { key: 'A-1', name: null, currency: 'CAD', rows: 2, accountId: testId(1) },
      { key: 'B-2', name: null, currency: 'CAD', rows: 1 },
    ];
    const of = (accountKey: string, line: number) => ({
      ...blocker('sign', 'unproven', [line]),
      account: { accountKey, currency: 'CAD' },
    });
    const blockers = [blocker('account', 'missing', []), of('A-1', 2), of('B-2', 3)];
    open({ ...preview, routes, blockers }, settle);
    const chosen = await question(/^Account A-1: /);
    expect(await chosen.findByText('Tiny Kettle')).toBeTruthy();
    expect(chosen.queryByText(/Choose where the rows go/)).toBeNull();
    const agree = chosen.getByRole('button', { name: 'This is right' });
    await waitFor(() => expect(agree.getAttribute('aria-disabled')).not.toBe('true'));
    const waiting = await question(/^Account B-2: /);
    expect(waiting.getByText(/Choose where the rows go/)).toBeTruthy();
  });

  it('says why a line at the top does not count as a row', async () => {
    const skipping = { ...preview, mapping: { ...mapping, skipRows: 1 } };
    open({ ...skipping, blockers: [blocker('rows', 'unread', [1, 2, 9])] }, (request) =>
      request.query.has('proposal') ? { items: [], nextCursor: null, plan: 'plan 0' } : undefined,
    );
    const card = await question(/cannot be read/);
    await card.findByText(/does not read as a row/);
    expect(card.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Line 1, which is one of the lines to skip',
      'Line 2, which is read as the names of the columns',
      'Line 9, which does not read as a row',
    ]);
  });

  it('is not settled by rows that are read another way by now', async () => {
    open({ ...preview, blockers: [blocker('rows', 'unread', [4])] }, (request) =>
      request.query.has('proposal') ? { items: [], nextCursor: null, plan: 'older' } : undefined,
    );
    const card = await question(/cannot be read/);
    await card.findByText(/does not read as a row/);
    const leave = card.getByRole('button', { name: 'Leave these rows out' });
    expect(leave.getAttribute('aria-disabled')).toBe('true');
  });

  it('waits for another one that it depends on', async () => {
    const waiting = { ...signs, waitsFor: ['date' as const, 'dateOrder' as const] };
    open({ ...preview, blockers: [dates, waiting] });
    const card = await question(/Nothing in this file proves/);
    expect(await card.findByText('Bistro')).toBeTruthy();
    expect(card.getByText(/^Settle the column with the date and the days first/)).toBeTruthy();
    expect(card.queryByRole('button')).toBeNull();
    expect(stillOpen()).toHaveLength(2);
  });

  it('names the rows that cannot be read, which can be left out', async () => {
    const lost = row(7, 'Lost Mart', {
      ...{ proposal: 'invalid', problem: 'amount', amount: null, action: 'skip' },
      actions: ['skip'],
    });
    const asked: string[] = [];
    const unread = { ...blocker('rows', 'unread', [7, 9]), rows: 60 };
    const changes = open({ ...preview, blockers: [unread] }, (request, now) => {
      if (isRows(request) && request.query.get('proposal') === 'invalid') {
        asked.push(request.query.get('limit') ?? '');
        return { items: [lost], nextCursor: null, plan: 'plan 0' };
      }
      return settle(request, now);
    });
    const card = await question(/^These rows have money in them but cannot be read/);
    await card.findByText('Lost Mart');
    expect(card.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Line 7Mar 5, 2026Lost MartThe amount cannot be read',
      'Line 9, which does not read as a row',
    ]);
    expect(card.getByText('This is about 60 rows, such as:')).toBeTruthy();
    expect(asked, 'all in one go').toEqual(['1000']);
    expect(stillOpen()).toEqual(['Look at the rows that cannot be read']);
    fireEvent.click(card.getByRole('button', { name: 'Leave these rows out' }));
    await canImport();
    expect(body(changes)).toEqual({ ...seen, answers: [{ about: 'rows', reason: 'unread' }] });
  });

  it('is chosen, not agreed to, when it is missing', async () => {
    const changes = open(
      { ...preview, mapping: { ...mapping, date: null }, blockers: [blocker('date', 'missing')] },
      settle,
    );
    const card = await question(/No column looks like the date/);
    expect(card.queryByRole('button', { name: 'This is right' })).toBeNull();
    await option('Column with the date', 'Other');
    await waitFor(() =>
      expect(body(changes)).toEqual({ ...seen, mapping: { ...mapping, date: 3 } }),
    );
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

  it('names the bank it looks like, and asks about each account by a name to read', async () => {
    const routes = [
      { key: '4567#ABC', name: 'Chequing', currency: 'CAD', rows: 2, accountId: testId(1) },
      { key: '4242#ABD', name: null, currency: 'USD', rows: 1, accountId: testId(3) },
    ];
    const of = (accountKey: string, currency: string, lines: number[]) => ({
      ...blocker('bank', 'unproven', lines),
      account: { accountKey, currency },
    });
    const blockers = [of('4567#ABC', 'CAD', [2]), of('4242#ABD', 'USD', [3])];
    const bank = { name: 'Puffin Bank', isVerified: false };
    const changes = open({ ...preview, routes, bank, blockers }, settle);
    expect(
      await screen.findByText(/a file from Puffin Bank.*not checked with a real file yet/),
    ).toBeTruthy();
    for (const name of ['Chequing ending in 4567', 'Account ending in 4242']) {
      const choice = await screen.findByRole('combobox', { name: RegExp(`^Account for ${name}`) });
      expect(choice).toBeTruthy();
    }
    const task = 'Check that the bank’s file is read the right way in';
    expect(stillOpen()).toEqual([
      `${task} Chequing ending in 4567`,
      `${task} account ending in 4242`,
    ]);
    const card = await question(/^Account ending in 4242: .*never seen a real file/);
    expect(await question(/^Chequing ending in 4567: /)).toBeTruthy();
    const agree = card.getByRole('button', { name: 'This is right' });
    await waitFor(() => expect(agree.getAttribute('aria-disabled')).not.toBe('true'));
    fireEvent.click(agree);
    await waitFor(() => expect(stillOpen()).toHaveLength(1));
    const account = { accountKey: '4242#ABD', currency: 'USD' };
    expect(body(changes)).toEqual({
      ...{ ...seen, answers: [{ about: 'bank', reason: 'unproven', account }] },
    });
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
        ...seen,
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
    await waitFor(() =>
      expect(body(changes)).toEqual({ ...seen, mapping: { ...mapping, amount } }),
    );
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
    expect((await screen.findByRole('alert')).textContent).toMatch(/^A number from 0 to 7,/);
    expect(changes).toEqual([]);
    fireEvent.change(lines, { target: { value: '3' } });
    fireEvent.keyDown(lines, { key: 'Enter' });
    fireEvent.click(
      screen.getByRole('switch', { name: 'The first line holds the names of the columns' }),
    );
    await option('Between the columns', 'Semicolons');
    const all = { ...mapping, skipRows: 3, hasHeader: false, delimiter: ';' };
    await waitFor(() => expect(body(changes)).toEqual({ ...seen, mapping: all }));
  });

  it('is built on the one before it, however quick they follow', async () => {
    const { opened, release } = gate();
    const changes = open(preview, async ({ method, body }, now) => {
      if (method !== 'PUT') return;
      await opened;
      return { ...now, mapping: (body as ImportSetup).mapping, plan: 'plan 1' };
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
    expect(body(changes), 'the first one is no surprise').toEqual({
      ...{ expect: 'plan 1', mapping: { ...mapping, negate: true, memoAsPayee: true } },
    });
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

  it('is no surprise to the next choice for a row', async () => {
    const { opened, release } = gate();
    const changes = open(preview, async (request, now) => {
      if (request.method === 'PATCH') {
        await opened;
        const { expect: plan } = request.body as { expect: string };
        return { ...now, plan: `${plan}+` };
      }
    });
    await option('What to do with Tiny Kettle, line 2', 'Leave out');
    await option('What to do with Bistro, line 3', 'Leave out');
    release();
    await waitFor(() => expect(changes).toHaveLength(2));
    const expected = () => changes.map((change) => (change.body as { expect: string }).expect);
    expect(expected(), 'the second counts on what the first one did').toEqual([
      'plan 0',
      'plan 0+',
    ]);
    await canImport();
  });

  it('makes a choice for a row one about the rows on screen', async () => {
    const { opened, release } = gate();
    const changes = open(preview, async ({ method }, now) => {
      if (method !== 'PUT') return;
      await opened;
      return { ...now, plan: 'plan 1' };
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Change this' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Swap money in and money out' }));
    // These rows are still those from before the swap.
    await option('What to do with Tiny Kettle, line 2', 'Leave out');
    release();
    await waitFor(() => expect(changes).toHaveLength(2));
    expect(body(changes), 'so the server can refuse it').toMatchObject(seen);
  });

  it('names the rows on screen, also when the import has changed elsewhere', async () => {
    const theirs = { ...preview, plan: 'theirs' };
    const { opened, release } = gate();
    let hasChanged = false;
    const changes = open(preview, async (request) => {
      if (request.method === 'PUT') {
        hasChanged = true;
        return refusal(409, 'preview_changed', 'Look at the preview again.', theirs);
      }
      if (hasChanged && isRows(request)) {
        await opened;
        return { items: rows, nextCursor: null, plan: 'theirs' };
      }
      return hasChanged && request.method === 'GET' ? theirs : undefined;
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Change this' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Swap money in and money out' }));
    await screen.findByText('Look at the preview again.');
    await option('What to do with Tiny Kettle, line 2', 'Leave out');
    release();
    await waitFor(() => expect(changes).toHaveLength(2));
    expect(body(changes)).toMatchObject(seen);
  });

  it('starts from what is on screen when the import is back at an earlier plan', async () => {
    let isBack = false;
    const changes = open(preview, ({ method, path }, now) => {
      if (method === 'PUT') return { ...now, plan: 'plan 1' };
      if (method === 'PATCH') {
        isBack = true;
        return refusal(422, 'too_late', 'That is not possible now');
      }
      if (!isBack) return;
      if (path.endsWith('/rows')) return { items: rows, nextCursor: null, plan: 'plan 0' };
      return path.endsWith(batch.id) ? preview : undefined;
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Change this' }));
    const swap = screen.getByRole('switch', { name: 'Swap money in and money out' });
    fireEvent.click(swap);
    await waitFor(() => expect(changes).toHaveLength(1));
    await canImport();
    await option('What to do with Tiny Kettle, line 2', 'Leave out');
    await screen.findByText('That is not possible now');
    await canImport();
    fireEvent.click(swap);
    await waitFor(() => expect(changes).toHaveLength(3));
    expect(body(changes)).toMatchObject(seen);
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
  it('do not skip more lines than there are, and keep what was typed', async () => {
    const changes = open(preview);
    fireEvent.click(await screen.findByRole('button', { name: 'Change this' }));
    const input = screen.getByRole('textbox', { name: 'Lines to skip at the top' });
    fireEvent.change(input, { target: { value: '100' } });
    fireEvent.blur(input);
    expect(screen.getByText('A number from 0 to 7, as the file has 8 lines')).toBeTruthy();
    expect((input as HTMLInputElement).value).toBe('100');
    expect(changes).toEqual([]);
    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.blur(input);
    await waitFor(() => expect(body(changes)).toMatchObject({ mapping: { skipRows: 7 } }));
  });

  it('hide amounts when the rest of the app does', () => {
    const none = () => {};
    const changes = { shown: preview, isPending: false, half: null, forget: none, read: none };
    renderWithReference(
      <PrivacyProvider hidden>
        <Reading changes={{ ...changes, catchUp: () => {}, setUp: none, decide: none }} />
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
    ...{
      editedPlan: 'edited 0',
      removed: 5,
      edited: 2,
      goalEntries: { withdrawals: 0, contributions: 0 },
      refunds: 0,
      payments: 0,
      restored: 1,
      deletedAgain: 0,
      balances: 1,
      way: null,
      blockedBy: [],
    },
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
    await waitFor(() => expect(body(changes)).toEqual({ edited: 'remove', expect: 'edited 0' }));
  });

  it.each([
    [1, 5, '5 transactions will be removed. 1 balance from the file will be removed.'],
    [0, 5, '5 transactions will be removed.'],
    [0, 0, 'No transaction will be removed.'],
  ])('says that %i balances go along with %i transactions', async (balances, removed, said) => {
    const answer = { ...plan, removed, edited: 0, restored: 0, balances };
    open(batch, ({ path, method }) =>
      path.endsWith('/undo') && method === 'GET' ? answer : undefined,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Undo…' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Undo march.csv?' });
    expect(within(dialog).getByText(said)).toBeTruthy();
  });

  it('still says what the records did not come to, which nobody may have seen before', async () => {
    const gap = { accountId: testId(1), date: '2026-03-16', balance: 507_873, ledger: 607_873 };
    open({ ...batch, source: 'folder', gaps: [gap] });
    const panel = await screen.findByRole('region', { name: 'Imported on Mar 20, 2026' });
    await waitFor(() =>
      expect(panel.textContent).toContain(
        'Everyday held $5,078.73 on Mar 16, 2026, says the file. With these rows your records came to $6,078.73, a difference of $1,000.00.',
      ),
    );
  });

  it('names the entries of goals that would lose their link', async () => {
    let goalEntries = { withdrawals: 1, contributions: 0 };
    open(batch, ({ path, method }) =>
      path.endsWith('/undo') && method === 'GET' ? { ...plan, goalEntries } : undefined,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Undo…' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('1 goal withdrawal names a transaction of this import.');
    press('Cancel');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    goalEntries = { withdrawals: 1, contributions: 2 };
    fireEvent.click(screen.getByRole('button', { name: 'Undo…' }));
    await screen.findByText(/^1 goal withdrawal and 2 goal contributions name a transaction/);
  });

  it.each([
    [
      { name: 'Wrong', isForgotten: false, nameBefore: 'Right', losesName: false },
      'The saved way “Wrong” to read a file will lose what this import taught it, and be called “Right” again.',
    ],
    [
      { name: 'Mine', isForgotten: false, nameBefore: null, losesName: true },
      'The saved way “Mine” to read a file will lose its name and what this import taught it.',
    ],
    [
      { name: 'Right', isForgotten: false, nameBefore: null, losesName: false },
      'The saved way “Right” to read a file will lose what this import taught it.',
    ],
    [
      { name: 'Right', isForgotten: true, nameBefore: null, losesName: false },
      'The saved way “Right” to read a file will be forgotten.',
    ],
    [
      { name: null, isForgotten: true, nameBefore: null, losesName: false },
      'The saved way to read files like this one will be forgotten.',
    ],
  ])('says what becomes of the saved way to read a file: %o', async (way, text) => {
    const nothing = { ...plan, removed: 0, edited: 0, restored: 0, balances: 0 };
    open(batch, ({ path, method }) =>
      path.endsWith('/undo') && method === 'GET' ? { ...nothing, way } : undefined,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Undo…' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain(`No transaction will be removed. ${text}`);
  });

  it('names the refunds that would be expected again', async () => {
    open(batch, ({ path, method }) =>
      path.endsWith('/undo') && method === 'GET' ? { ...plan, refunds: 1 } : undefined,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Undo…' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('1 refund is linked to a transaction of this import.');
    expect(dialog.textContent).not.toContain('goal');
  });

  it('says that what the transactions pay would be due again', async () => {
    let payments = 1;
    open(batch, ({ path, method }) =>
      path.endsWith('/undo') && method === 'GET' ? { ...plan, payments } : undefined,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Undo…' }));
    await screen.findByText(/^1 transaction of this import pays for a recurring series\. If you/);
    press('Cancel');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    payments = 2;
    fireEvent.click(screen.getByRole('button', { name: 'Undo…' }));
    await screen.findByText(/^2 transactions .+ remove them, what they paid is due again/);
  });

  it('asks again when more was changed since it asked', async () => {
    let work = 0;
    const changes = open(batch, ({ path, method }) => {
      if (!path.endsWith('/undo')) return;
      if (method === 'GET') return { ...plan, edited: 2 + work, editedPlan: `edited ${work}` };
      if (work > 0) return { ...batch, status: 'undone', undoneAt: batch.committedAt, kept: 3 };
      work++;
      return refusal(409, 'edited_since', 'You have changed 3 of these transactions since');
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Undo…' }));
    await screen.findByText(/You have changed 2 transactions/);
    press('Undo import');
    expect(await screen.findByText(/You have changed 3 transactions/)).toBeTruthy();
    press('Undo import');
    expect(await screen.findByText(/apart from 3 transactions you had changed/)).toBeTruthy();
    expect(changes.map((change) => change.body)).toEqual([
      { edited: 'keep', expect: 'edited 0' },
      { edited: 'keep', expect: 'edited 1' },
    ]);
  });

  it('asks nothing when nothing was changed', async () => {
    const changes = open(batch, ({ path, method }) =>
      path.endsWith('/undo') && method === 'GET' ? { ...plan, edited: 0 } : undefined,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Undo…' }));
    await screen.findByRole('alertdialog');
    press('Undo import');
    await waitFor(() => expect(body(changes)).toEqual({}));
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
      path.endsWith('/folder') ? noFolder : path.endsWith('/profiles') ? { items: [] } : items,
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

  it('is one Tab stop, with a key for what can be done to each', async () => {
    openList({
      items: [{ ...preview, id: testId(92), fileName: 'april.csv' }, batch],
      nextCursor: null,
    });
    await screen.findByRole('link', { name: 'april.csv' });
    const table = screen.getByRole('grid', { name: 'Earlier imports' });
    const controls = [...table.querySelectorAll<HTMLElement>('a, button')];
    expect(controls).toHaveLength(4);
    expect(controls.filter(({ tabIndex }) => tabIndex >= 0)).toEqual([]);
    const help = document.getElementById(table.getAttribute('aria-describedby') ?? '');
    expect(help?.textContent).toBe(
      'Arrow keys move between the rows. Enter opens it. U undoes an import, and T throws away one that waits for you.',
    );
    table.focus();
    fireEvent.keyDown(table, { key: 'Home' });
    fireEvent.keyDown(table, { key: 't' });
    expect(await screen.findByRole('alertdialog', { name: 'Throw away april.csv?' })).toBeTruthy();
  });

  it('says so when there is none, or when it cannot load', async () => {
    openList({ items: [], nextCursor: null });
    expect(await screen.findByRole('heading', { name: 'Nothing imported yet' })).toBeTruthy();
    cleanup();
    openList(refusal(400, 'broken', 'It broke.'));
    expect(await screen.findByText('Your imports could not load')).toBeTruthy();
  });

  it('asks for older ones only once the ones above are up to date', async () => {
    const list = serveLongList((id) => ({ ...batch, id: testId(id), fileName: `${id}.csv` }));
    openPage('/settings/import', ({ path, query }) => {
      if (path === '/api/imports') return list.answer(query);
      return path.endsWith('/folder') ? noFolder : { items: [] };
    });
    await screen.findByRole('link', { name: '1000.csv' });
    await list.startRefresh();
    scrollToEnd(screen.getByRole('grid', { name: 'Earlier imports' }));
    await screen.findByText('Loading more rows…');
    expect(list.asked).toEqual([null, null]);
    list.finish();
    await screen.findByRole('link', { name: '2000.csv' });
    expect(list.asked).toEqual([null, null, 'next']);
  });

  it('throws a waiting one away after asking, and stays on the page', async () => {
    let items = [{ ...preview, id: testId(92), fileName: 'april.csv' }, batch] as unknown[];
    const changes = openPage('/settings/import', ({ method, path }) => {
      if (path.endsWith('/folder')) return noFolder;
      if (path.endsWith('/profiles')) return { items: [] };
      if (method === 'DELETE') items = [batch];
      return method === 'DELETE' ? null : { items, nextCursor: null };
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Throw away april.csv' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Throw away april.csv?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Throw away' }));
    await waitFor(() => expect(screen.queryByText('april.csv')).toBeNull());
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(changes).toEqual([{ method: 'DELETE', path: `/api/imports/${testId(92)}`, body: null }]);
    const heading = screen.getByRole('heading', { name: 'Earlier imports' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('shows the time next to the day, to order those of one day', async () => {
    const createdAt = new Date(2026, 2, 20, 15, 5).toISOString();
    openList({ items: [{ ...batch, createdAt }], nextCursor: null });
    expect((await screen.findByText('Mar 20, 2026')).parentElement?.textContent).toMatch(
      /^Mar 20, 2026\s*3:05\sp\.m\.$/,
    );
  });

  it('shows the day and time on a phone too', async () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const createdAt = new Date(2026, 2, 20, 15, 5).toISOString();
    openList({ items: [{ ...batch, createdAt }], nextCursor: null });
    expect(await screen.findByText(/^Read on Mar 20, 2026, 3:05\sp\.m\.$/)).toBeTruthy();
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
      if (path.endsWith('/folder')) return noFolder;
      if (path.endsWith('/profiles')) return { items: [] };
      if (path.endsWith('/rows')) return { items: rows, nextCursor: null, plan: 'plan 0' };
      if (method === 'POST' || path.endsWith(batch.id)) return preview;
      return { items: [], nextCursor: null };
    });
    const input = await screen.findByLabelText('Statement file');
    fireEvent.change(input, { target: { files: [new File(['x'], 'march.csv')] } });
    expect(await screen.findByRole('heading', { name: 'march.csv', level: 1 })).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.id).toBe('settings-content'));
  });

  it('keeps the folder as it was sent until it is saved, which gives its whole path', async () => {
    const { opened, release } = gate();
    openPage('/settings/import', async ({ method, path }) => {
      if (!path.endsWith('/folder')) return { items: [], nextCursor: null };
      if (method !== 'PUT') return noFolder;
      await opened;
      return { ...noFolder, path: '/srv/statements' };
    });
    const folder = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Folder' });
    fireEvent.change(folder, { target: { value: '~/statements' } });
    press('Watch this folder');
    await waitFor(() => expect(folder.readOnly).toBe(true));
    release();
    await waitFor(() => expect(folder.value).toBe('/srv/statements'));
    expect(folder.readOnly).toBe(false);
  });

  it('tells two saved ways for the files of one bank apart', async () => {
    const own = { name: 'My bank', accountId: null, updatedAt: batch.createdAt };
    const ofx = { format: 'ofx', negate: false, idsUnstable: false, memoAsPayee: false };
    openPage('/settings/import', ({ path }) =>
      path.endsWith('/folder')
        ? noFolder
        : path.endsWith('/profiles')
          ? {
              items: [
                { ...own, id: testId(95), mapping },
                { ...own, id: testId(96), mapping: ofx },
              ],
            }
          : { items: [], nextCursor: null },
    );
    expect(await screen.findByText('· Any account · CSV')).toBeTruthy();
    expect(screen.getByText('· Any account · OFX')).toBeTruthy();
  });

  it('tells saved ways without a name apart, also where one is forgotten', async () => {
    const own = { name: 'Everyday', accountId: testId(1), updatedAt: batch.createdAt, mapping };
    const savedAt = new Date(2026, 2, 20, 15, 5).toISOString();
    const items = [
      { ...own, id: testId(95), unnamed: { fileName: 'pending.csv', savedAt } },
      { ...own, id: testId(96), unnamed: { fileName: 'rogers.csv', savedAt } },
      {
        ...{ ...own, id: testId(97), name: 'RBC', accountId: null },
        unnamed: { fileName: 'rbc.csv', savedAt },
      },
      { ...own, id: testId(98), unnamed: { fileName: null, savedAt } },
    ];
    openPage('/settings/import', ({ path }) =>
      path.endsWith('/folder')
        ? noFolder
        : { items: path.endsWith('/profiles') ? items : [], nextCursor: null },
    );
    const saved = 'CSV · saved on Mar 20, 2026, 3:05 p.m.';
    const ways = [
      `pending.csv · Everyday · ${saved}`,
      `rogers.csv · Everyday · ${saved}`,
      `rbc.csv · RBC · Any account · ${saved}`,
      `Unnamed file · Everyday · ${saved}`,
    ];
    const plain = (text: string | null) => text?.replaceAll(/\s/g, ' ');
    await screen.findByText('pending.csv');
    const buttons = screen.getAllByRole('button', { name: /^Forget / });
    expect(buttons.map((button) => plain(button.getAttribute('aria-label')))).toEqual(
      ways.map((way) => `Forget ${way}`),
    );
    expect(buttons.map((button) => plain(button.closest('li')?.textContent ?? null))).toEqual(ways);
    fireEvent.click(buttons[1] as HTMLElement);
    const dialog = await screen.findByRole('alertdialog', { name: 'Forget “rogers.csv”?' });
    expect(plain(dialog.textContent)).toContain(`Everyday · ${saved}`);
  });

  it('asks before it forgets a saved way, and says which one', async () => {
    const own = { accountId: testId(1), updatedAt: batch.createdAt, mapping };
    let items = [
      { ...own, id: testId(95), name: 'Teal download' },
      { ...own, id: testId(96), name: 'Puffin download' },
    ];
    const changes = openPage('/settings/import', ({ method, path }) => {
      if (path.endsWith('/folder')) return noFolder;
      if (method === 'DELETE') items = items.filter(({ id }) => !path.endsWith(id));
      else return path.endsWith('/profiles') ? { items } : { items: [], nextCursor: null };
    });
    const name = 'Forget “Teal download”?';
    fireEvent.click(await screen.findByRole('button', { name: 'Forget Teal download' }));
    const dialog = await screen.findByRole('alertdialog', { name });
    expect(dialog.textContent).toContain('Everyday · CSV');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(changes).toEqual([]);

    press('Forget Teal download');
    const again = await screen.findByRole('alertdialog', { name });
    fireEvent.click(within(again).getByRole('button', { name: 'Forget it' }));
    await waitFor(() => expect(screen.queryByText('Teal download')).toBeNull());
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(changes).toEqual([
      { method: 'DELETE', path: `/api/imports/profiles/${testId(95)}`, body: null },
    ]);
    expect(screen.getByText('Puffin download')).toBeTruthy();
    const heading = screen.getByRole('heading', { name: 'Saved ways to read a file' });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('keeps a saved way that could not be forgotten, and says why', async () => {
    const way = { id: testId(95), name: 'Teal download', accountId: null, mapping };
    openPage('/settings/import', ({ method, path }) => {
      if (path.endsWith('/folder')) return noFolder;
      if (method === 'DELETE') return refusal(400, 'broken', 'It broke.');
      if (path.endsWith('/profiles')) return { items: [{ ...way, updatedAt: batch.createdAt }] };
      return { items: [], nextCursor: null };
    });
    const forget = await screen.findByRole('button', { name: 'Forget Teal download' });
    forget.focus();
    fireEvent.click(forget);
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Forget it' }));
    expect(await screen.findByText('It broke.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByText('Teal download')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(forget));
  });

  it('says when the saved ways to read a file cannot load', async () => {
    openPage('/settings/import', ({ path }) =>
      path.endsWith('/folder')
        ? noFolder
        : path.endsWith('/profiles')
          ? refusal(400, 'broken', 'It broke.')
          : { items: [], nextCursor: null },
    );
    expect(await screen.findByText('Your saved ways could not load')).toBeTruthy();
  });

  it('refuses a file that is too large without sending it', async () => {
    const changes = openList({ items: [], nextCursor: null });
    const file = new File(['x'], 'big.csv');
    Object.defineProperty(file, 'size', { value: 26 * 1024 * 1024 });
    fireEvent.change(await screen.findByLabelText('Statement file'), { target: { files: [file] } });
    expect((await screen.findByRole('alert')).textContent).toContain('too large');
    expect(changes).toEqual([]);
  });
});

describe('the watched folder', () => {
  /** Opens the page on a server that keeps the folder, and has none at the path `refused`. */
  function openFolder(start: Partial<ImportFolderStatus> = {}) {
    const server = { folder: { ...noFolder, ...start }, lists: 0, opened: Promise.resolve() };
    const changes = openPage('/settings/import', async ({ method, path, body }) => {
      if (path.endsWith('/profiles')) return { items: [] };
      if (!path.endsWith('/folder')) {
        if (path === '/api/imports') server.lists++;
        return { items: [{ ...batch, source: 'folder' }], nextCursor: null };
      }
      if (method === 'GET') return server.folder;
      await server.opened;
      const wanted = body as ImportFolder;
      if (wanted.path === 'refused') return refusal(422, 'no_folder', 'There is no folder here.');
      server.folder = {
        ...{ ...server.folder, ...wanted },
        path: wanted.path?.replace('~', '/home/teal') ?? null,
      };
      return server.folder;
    });
    return { server, changes };
  }
  const input = () => screen.findByRole('textbox', { name: 'Folder' }) as Promise<HTMLInputElement>;
  const write = async (value: string) => fireEvent.change(await input(), { target: { value } });
  const isOn = (name: RegExp) =>
    screen.getByRole('switch', { name }).getAttribute('aria-checked') === 'true';

  it('is chosen by its path, and can be turned off again', async () => {
    const { changes } = openFolder();
    await input();
    expect(screen.queryByRole('switch')).toBeNull();
    press('Watch this folder');
    expect((await screen.findByRole('alert')).textContent).toBe('Enter the folder');
    await write('refused');
    press('Watch this folder');
    expect((await screen.findByRole('alert')).textContent).toBe('There is no folder here.');
    expect(document.activeElement).toBe(await input());

    await write('~/statements');
    press('Watch this folder');
    expect(await screen.findByText('Open Fin looks at it every few seconds.')).toBeTruthy();
    expect((await input()).value).toBe('/home/teal/statements');
    expect(changes.at(-1)).toEqual({
      ...{ method: 'PUT', path: '/api/imports/folder' },
      body: { path: '~/statements', autoSave: false, moveDone: false },
    });
    screen.getByRole('button', { name: 'Stop watching' }).focus();
    press('Stop watching');
    await waitFor(() => expect(screen.queryByRole('switch')).toBeNull());
    expect((await input()).value).toBe('');
    await waitFor(async () => expect(document.activeElement).toBe(await input()));
  });

  it('shows a choice at once, and keeps both of two quick ones', async () => {
    const { server } = openFolder({ path: '/statements' });
    const { opened, release } = gate();
    server.opened = opened;
    fireEvent.click(await screen.findByRole('switch', { name: /^Import by itself/ }));
    await waitFor(() => expect(isOn(/^Import by itself/)).toBe(true));
    fireEvent.click(screen.getByRole('switch', { name: /^Move imported files/ }));
    await waitFor(() => expect(isOn(/^Move/)).toBe(true));
    expect(server.folder).toMatchObject({ autoSave: false, moveDone: false });
    release();
    await waitFor(() =>
      expect(server.folder).toMatchObject({ autoSave: true, moveDone: true, path: '/statements' }),
    );
    await waitFor(() => expect(isOn(/^Move/)).toBe(true));
    expect(isOn(/^Import by itself/)).toBe(true);
  });

  it('takes no choice back when the folder is changed at the same time', async () => {
    const { server, changes } = openFolder({ path: '/statements', autoSave: true });
    const { opened, release } = gate();
    server.opened = opened;
    fireEvent.click(await screen.findByRole('switch', { name: /^Import by itself/ }));
    await waitFor(() => expect(changes).toHaveLength(1));
    press('Stop watching');
    fireEvent.click(screen.getByRole('switch', { name: /^Move imported files/ }));
    release();
    await waitFor(() => expect(changes).toHaveLength(3));
    await waitFor(() =>
      expect(server.folder).toMatchObject({ path: null, autoSave: false, moveDone: true }),
    );
  });

  it('is not changed in the records that a restore brings while it is looked up', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ ...noFolder, path: '/restored' }));
    const records = await withRestore();
    const client = new QueryClient();
    const { result } = renderHook(useSaveFolder, {
      wrapper: (props) => <QueryClientProvider client={client} {...props} />,
    });
    records.restoreWhileReading('/api/imports/folder');
    act(() => result.current.mutate({ autoSave: true }));
    await waitFor(() => expect(result.current.error?.message).toMatch(/^Other records were/));
    expect(records.changed).toEqual([]);
  });

  it('says what is wrong with the folder and with single files', async () => {
    openFolder({
      path: '/statements',
      error: 'There is no folder at this path.',
      files: [
        { name: 'april.csv', state: 'new', message: null },
        { name: 'broken.ofx', state: 'failed', message: 'Nobody can read this.' },
      ],
    });
    expect(
      await screen.findByText('There is no folder at this path. Open Fin keeps trying.'),
    ).toBeTruthy();
    const files = within(screen.getByRole('list', { name: 'Files in the folder' }));
    expect(files.getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual([
      'april.csvNot read yet, as it may still be written.',
      'broken.ofxNobody can read this.',
    ]);
    expect(await screen.findByText(/^From your folder · /)).toBeTruthy();
  });

  it('brings in what came by itself while the page is open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { server } = openFolder({ path: '/statements', changedAt: batch.createdAt });
    await screen.findByText('Open Fin looks at it every few seconds.');
    await vi.advanceTimersByTimeAsync(11_000);
    // Nothing came.
    expect(server.lists).toBe(1);
    server.folder = { ...server.folder, changedAt: '2026-03-20T16:00:00.000Z' };
    await vi.advanceTimersByTimeAsync(6000);
    await waitFor(() => expect(server.lists).toBe(2));
  });

  it('says so when it cannot load', async () => {
    openPage('/settings/import', ({ path }) =>
      path.endsWith('/folder')
        ? refusal(400, 'broken', 'It broke.')
        : { items: [], nextCursor: null },
    );
    expect(await screen.findByText('Your watched folder could not load')).toBeTruthy();
  });
});
