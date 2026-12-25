import { and, eq } from 'drizzle-orm';
import Papa from 'papaparse';
import { beforeEach, expect, it } from 'vitest';
import type { Db } from '../../../db/client.ts';
import { transactions, transfers } from '../../../db/schema/index.ts';
import { today } from '../../../shared/dates.ts';
import { toLedgerFilter } from '../../../shared/filters.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
  testApp,
} from '../../lib/testing.ts';
import { exportColumns, exportTransactions } from './export.ts';
import { listTransactions } from './read.ts';

let db: Db;
let app: ReturnType<typeof testApp>['app'];
beforeEach(() => {
  ({ db, app } = testApp());
});

const firstPage = { sort: 'date', order: 'asc', limit: 10 } as const;
const download = (query = '') => app.request(`/api/transactions/export${query}`);
const read = (text: string) =>
  Papa.parse<Record<string, string>>(text.slice(1).trimEnd(), { header: true }).data;

it('writes every column, with names as text that no spreadsheet runs', async () => {
  const account = addAccount(db, { name: '@Joint', currency: 'USD' });
  const food = addCategory(db, 'Food');
  const category = addCategory(db, 'Épicerie, fine', { parentId: food.id });
  const tags = ['Trip', '-Fees'].map((name) => addTag(db, name).id);
  const { id } = addTransaction(db, {
    accountId: account.id,
    amount: -123_450,
    payeeId: addPayee(db, '=SUM(A1) "Mill"').id,
    categoryId: category.id,
    tagIds: tags,
    notes: '+1\ntwo lines',
    originalDescription: 'MILL 12',
    status: 'pending',
    flag: 'red',
    excludeFromReports: true,
  });
  const response = await download();
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
  expect(response.headers.get('content-disposition')).toBe(
    `attachment; filename="transactions-${today()}.csv"`,
  );
  // `text()` would take the byte-order mark off.
  const text = Buffer.from(await response.arrayBuffer()).toString();
  expect(text.startsWith('\uFEFFDate,Payee,Category,Amount,')).toBe(true);
  expect(text.endsWith('\r\n')).toBe(true);
  expect(read(text)).toEqual([
    {
      Date: '2026-03-10',
      Payee: `'=SUM(A1) "Mill"`,
      Category: 'Food > Épicerie, fine',
      Amount: '-1234.50',
      Currency: 'USD',
      Account: `'@Joint`,
      Tags: `'-Fees; Trip`,
      Notes: `'+1\ntwo lines`,
      'Split notes': '',
      Status: 'pending',
      Reviewed: 'no',
      Flag: 'red',
      'In plan': 'yes',
      'In reports': 'no',
      'Bank text': 'MILL 12',
      'Check number': '',
      ID: id,
      'Split ID': '',
      'Account ID': account.id,
      'Transfer ID': '',
      'Split amount': '',
    },
  ]);
});

it('gives both sides of a transfer the same id, also a part of a split, while there are two', async () => {
  const [chequing, savings] = [addAccount(db).id, addAccount(db, { name: 'Savings' }).id];
  const into = addTransaction(db, { accountId: savings, amount: 500 });
  const parts = [{ amount: -500 }, { amount: -100 }];
  const split = addTransaction(db, { accountId: chequing, amount: -600, parts });
  const part = db
    .select()
    .from(transactions)
    .where(and(eq(transactions.parentId, split.id), eq(transactions.amount, -500)))
    .get()?.id as string;
  const link = db
    .insert(transfers)
    .values({ outTransactionId: part, inTransactionId: into.id })
    .returning()
    .get();
  const ids = async (query = '') =>
    Object.fromEntries(
      read(await (await download(query)).text().then((text) => `\uFEFF${text}`)).map((row) => [
        row.Amount,
        row['Transfer ID'],
      ]),
    );
  expect(await ids()).toEqual({ '5.00': link.id, '-5.00': link.id, '-1.00': '' });
  // The other side does not have to be in the file.
  expect(await ids(`?account=${savings}`)).toEqual({ '5.00': link.id });
  await app.request(`/api/transactions/${split.id}`, { method: 'DELETE' });
  expect(await ids()).toEqual({ '5.00': '' });
});

it('keeps a name that holds the mark between two names apart from two', async () => {
  const accountId = addAccount(db).id;
  const parent = addCategory(db, 'A > B');
  const categoryId = addCategory(db, '5" pots', { parentId: parent.id }).id;
  const tagIds = ['Trip', 'Food; drink', 'The "best"'].map((name) => addTag(db, name).id);
  addTransaction(db, { accountId, amount: -100, categoryId, tagIds });
  const [row] = read(Buffer.from(await (await download()).arrayBuffer()).toString());
  expect(row?.Tags).toBe('"Food; drink"; "The ""best"""; Trip');
  expect(row?.Category).toBe('"A > B" > "5"" pots"');
});

it('gives each part of a split its own row, and leaves out parts that do not match', async () => {
  const accountId = addAccount(db).id;
  const [tea, soap] = [addCategory(db, 'Tea').id, addCategory(db, 'Soap').id];
  const parts = [
    { amount: -600, categoryId: tea },
    { amount: -300, categoryId: soap, notes: 'For the sink' },
  ];
  const { id } = addTransaction(db, { accountId, amount: -900, notes: 'Both bags', parts });
  const rows = async (query: string) =>
    read(Buffer.from(await (await download(query)).arrayBuffer()).toString()).map((row) => [
      row.Amount,
      row.Category,
      row.Notes,
      row['Split notes'],
      row['Split ID'],
      row.ID === id,
    ]);
  const [first, second] = [
    ['-6.00', 'Tea', '', 'Both bags', id, false],
    ['-3.00', 'Soap', 'For the sink', 'Both bags', id, false],
  ];
  expect(await rows('')).toEqual([first, second]);
  expect(await rows(`?category=${soap}`)).toEqual([second]);
});

it('writes only the names of the columns when there is nothing, and refuses a broken filter', async () => {
  const text = await (await download('?q=nothing')).text();
  expect(text).toBe(`${exportColumns.map(([name]) => name).join(',')}\r\n`);
  expect((await download('?amount=lots')).status).toBe(400);
});

it('sends a long file in pieces, all from the moment it was asked for', async () => {
  const accountId = addAccount(db).id;
  db.transaction((tx) => {
    for (let count = 0; count < 2500; count += 1) addTransaction(tx, { accountId, amount: -count });
  });
  const reader = exportTransactions(db, toLedgerFilter({}, 'all', today())).getReader();
  const sizes: number[] = [];
  for (let piece = await reader.read(); !piece.done; piece = await reader.read()) {
    sizes.push(Buffer.from(piece.value).toString().split('\r\n').length - 1);
    // Neither holds up a change nor sees it.
    addTransaction(db, { accountId, amount: -1 });
  }
  expect(sizes).toEqual([1, 1000, 1000, 500]);
});

it('exports the selected rows: whole transactions, parts, or all that match but some', async () => {
  const accountId = addAccount(db).id;
  const tea = addCategory(db, 'Tea').id;
  const add = (amount: number, rest: object = {}) =>
    addTransaction(db, { accountId, amount, ...rest });
  const [first, second, deleted] = [add(-100), add(-200, { reviewed: true }), add(-300)];
  const parts = [{ amount: -400, categoryId: tea }, { amount: -500 }];
  const split = add(-900, { parts });
  const found = listTransactions(db, { categoryIds: [tea] }, firstPage).items;
  const part = found[0]?.matchedPartIds?.[0];
  await app.request(`/api/transactions/${deleted.id}`, { method: 'DELETE' });

  const amounts = async (target: object) => {
    const response = await app.request('/api/transactions/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target }),
    });
    expect(response.status).toBe(200);
    const text = Buffer.from(await response.arrayBuffer()).toString();
    return read(text)
      .map((row) => Number(row.Amount))
      .sort((a, b) => b - a);
  };
  const rows = (...ids: (string | undefined)[]) => amounts({ kind: 'rows', ids });
  const matching = (filter: object, ...except: string[]) =>
    amounts({ kind: 'matching', filter, except });
  expect(await rows(first.id, deleted.id)).toEqual([-1]);
  expect(await rows(split.id)).toEqual([-4, -5]);
  expect(await rows(part, second.id)).toEqual([-2, -4]);
  expect(await rows(part, split.id)).toEqual([-4, -5]);
  expect(await matching({})).toEqual([-1, -2, -4, -5]);
  expect(await matching({}, split.id, first.id)).toEqual([-2]);
  expect(await matching({ categoryIds: [tea] })).toEqual([-4]);
  expect(await matching({ categoryIds: [tea] }, split.id)).toEqual([]);
  const toReview = { kind: 'matching', filter: {}, view: 'review', except: [first.id] };
  expect(await amounts(toReview)).toEqual([-2, -4, -5]);
});
