import Papa from 'papaparse';
import { beforeEach, expect, it } from 'vitest';
import type { Db } from '../../../db/client.ts';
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

let db: Db;
let app: ReturnType<typeof testApp>['app'];
beforeEach(() => {
  ({ db, app } = testApp());
});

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
    },
  ]);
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

it('can export chosen transactions, for when rows are selected', async () => {
  const accountId = addAccount(db).id;
  const [first] = [1, 2, 3].map((amount) => addTransaction(db, { accountId, amount }).id);
  const chosen = (transactionIds: string[]) =>
    new Response(exportTransactions(db, { scope: 'all', transactionIds })).text();
  expect((await chosen([first as string])).split('\r\n')).toHaveLength(3);
  expect((await chosen([])).split('\r\n')).toHaveLength(2);
});
