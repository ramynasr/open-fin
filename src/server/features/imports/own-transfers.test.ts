import { and, isNull } from 'drizzle-orm';
import Papa from 'papaparse';
import { beforeEach, describe, expect, it } from 'vitest';
import { categories, transactions, transfers } from '../../../db/schema/index.ts';
import type { ImportPreview, UndoPlan } from '../../../shared/imports.ts';
import { addAccount, addCategory, addTransaction, testApp } from '../../lib/testing.ts';
import { updateTransactions } from '../../lib/transactions.ts';
import { linkLines, unlinkTransfer } from '../transfers/link.ts';
import { suggestTransfers } from '../transfers/suggest.ts';
import { bytes, importCalls } from './testing.ts';

type Line = Record<string, string>;
const server = () => {
  const made = testApp();
  return { ...made, calls: importCalls(() => ({ app: made.app, accountId: '' })) };
};
type Server = ReturnType<typeof server>;

const names = ['Chequing', 'Card', 'Savings'];
const [chequing, card, savings] = names as [string, string, string];
let here: Server;
let there: Server;
let idOf: Record<string, string>;

const linesIn = async ({ app }: Server) => {
  const text = await (await app.request('/api/transactions/export')).text();
  const options = { header: true, newline: '\r\n' } as const;
  return Papa.parse<Line>(text.replace(/^\uFEFF/, '').trimEnd(), options).data;
};
const send = async (lines: Line[]) => {
  const response = await there.calls.send(bytes(`${Papa.unparse(lines)}\r\n`), 'a.csv', null);
  expect(response.status).toBe(201);
  return (await response.json()) as ImportPreview;
};
const bringIn = async (lines: Line[]) => {
  const { id } = await send(lines);
  await there.calls.commit(id);
  return id;
};
const nameOf = (line: Line) => line.Notes ?? '';
/** The pairs that are linked, by the notes of both sides. */
const linked = async (where: Server) => {
  const sides = (await linesIn(where)).filter((line) => line['Transfer ID']);
  const pairs = Map.groupBy(sides, (line) => line['Transfer ID']);
  return [...pairs.values()].map((pair) => pair.map(nameOf).sort()).sort();
};
const planFor = (id: string) => there.calls.call<UndoPlan>('GET', `/${id}/undo`);
const rowOf = (note: string) => {
  const rows = there.db.select().from(transactions).all();
  return rows.find(({ notes }) => notes === note) as (typeof rows)[number];
};

/** Every database starts with a category for transfers. */
const start = () => {
  const made = server();
  addCategory(made.db, 'Transfers', { kind: 'transfer', systemKey: 'transfer' });
  return made;
};
const startThere = () => {
  there = start();
  for (const name of names) addAccount(there.db, { name });
};

beforeEach(() => {
  here = start();
  startThere();
  const { db } = here;
  idOf = Object.fromEntries(names.map((name) => [name, addAccount(db, { name }).id]));
  const add = (account: string, amount: number, notes: string, more = {}) =>
    addTransaction(db, { accountId: idOf[account] as string, amount, notes, ...more }).id;
  linkLines(db, [add(chequing, -5000, 'Paid'), add(card, 5000, 'Received')], 'manual');
  const parts = [
    { amount: -700, notes: 'Put aside' },
    { amount: -300, notes: 'Lunch' },
    { amount: -700, notes: 'Shoes' },
  ];
  add(chequing, -1700, 'All of it', { parts });
  const rows = db.select().from(transactions).all();
  const part = rows.find(({ notes }) => notes === 'Put aside');
  linkLines(db, [add(savings, 700, 'Saved'), part?.id ?? ''], 'manual');
  add(chequing, -20, 'Other');
});

const both = [
  ['Paid', 'Received'],
  ['Put aside', 'Saved'],
];

describe('the transfers in an export of the app', () => {
  it('are linked again, also by the part of a split', async () => {
    expect(await linked(here)).toEqual(both);
    const id = await bringIn(await linesIn(here));
    expect(await linked(there)).toEqual(both);
    const saved = there.db.select().from(transfers).all();
    const amountOf = (side: string) =>
      there.db
        .select()
        .from(transactions)
        .all()
        .find((row) => row.id === side)?.amount;
    expect(saved.map((row) => amountOf(row.outTransactionId)).sort()).toEqual([-5000, -700]);
    expect(suggestTransfers(there.db).count).toBe(0);

    expect(await planFor(id)).toMatchObject({ removed: 5, edited: 0 });
    await there.calls.undo(id);
    expect(there.db.select().from(transactions).all()).toEqual([]);
    expect(there.db.select().from(transfers).all()).toEqual([]);
    // In whichever order they are in the file.
    await bringIn((await linesIn(here)).reverse());
    expect(await linked(there)).toEqual(both);
  });

  it('keep the categories they have in the file', async () => {
    const fees = addCategory(here.db, 'Fees').id;
    const row = here.db.select().from(transactions).all();
    const paid = row.find(({ notes }) => notes === 'Paid')?.id ?? '';
    updateTransactions(here.db, [paid], { categoryId: fees }, 'manual');
    const before = (await linesIn(here)).map((line) => [nameOf(line), line.Category]);
    await bringIn(await linesIn(here));
    const after = (await linesIn(there)).map((line) => [nameOf(line), line.Category]);
    expect(after.sort()).toEqual(before.sort());
    const fee = there.db
      .select()
      .from(categories)
      .all()
      .find(({ name }) => name === 'Fees');
    expect(rowOf('Paid').categoryId).toBe(fee?.id);
  });

  it('count as the work of the owner once they are unlinked', async () => {
    const id = await bringIn(await linesIn(here));
    const paid = rowOf('Paid').id;
    const link = there.db.select().from(transfers).all();
    unlinkTransfer(there.db, link.find((row) => row.outTransactionId === paid)?.id ?? '');
    expect(await planFor(id)).toMatchObject({ removed: 3, edited: 2 });
  });
});

describe('undoing the import of an export whose rows are in the bin', () => {
  const remove = (...notes: string[]) =>
    there.app.request('/api/transactions/bulk/delete', {
      ...{ method: 'POST', headers: { 'content-type': 'application/json' } },
      body: JSON.stringify({ target: { kind: 'rows', ids: notes.map((note) => rowOf(note).id) } }),
    });

  it('asks nothing when they are as they came, with their parts and transfers', async () => {
    const id = await bringIn(await linesIn(here));
    expect((await remove('Paid', 'Received', 'All of it', 'Saved')).status).toBe(200);
    expect(await planFor(id)).toMatchObject({ removed: 5, edited: 0 });
    await there.calls.undo(id);
    expect(there.db.select().from(transactions).all()).toEqual([]);
  });

  it('asks about one that was changed before it went there', async () => {
    const id = await bringIn(await linesIn(here));
    updateTransactions(there.db, [rowOf('Lunch').id], { amount: -300, notes: 'Dinner' }, 'manual');
    await remove('Paid', 'Received', 'All of it', 'Saved');
    expect(await planFor(id)).toMatchObject({ removed: 4, edited: 1 });
  });
});

describe('only both sides in one import are linked, so it leaves', () => {
  const left = [['Put aside', 'Saved']];
  /** Changes one line of the file, and imports it. */
  const change = async (note: string, values: Line) => {
    const lines = await linesIn(here);
    await bringIn(lines.map((line) => (nameOf(line) === note ? { ...line, ...values } : line)));
    return linked(there);
  };

  it('one whose other side is not in the file', async () => {
    await bringIn((await linesIn(here)).filter((line) => nameOf(line) !== 'Received'));
    expect(await linked(there)).toEqual(left);
  });

  it('one whose other side was here already, which is suggested', async () => {
    const lines = await linesIn(here);
    await bringIn(lines.filter((line) => nameOf(line) === 'Received'));
    await bringIn(lines);
    expect(await linked(there)).toEqual(left);
    expect(suggestTransfers(there.db).count).toBe(1);
  });

  it('one whose other side the owner skips', async () => {
    const { id } = await send(await linesIn(here));
    const rows = await there.calls.rowsOf(id);
    const line = rows.find(({ amount }) => amount === 5000)?.line;
    await there.calls.decide(id, { action: 'skip', rows: { lines: [line] } });
    await there.calls.commit(id);
    expect(await linked(there)).toEqual(left);
  });

  it('one with another amount', async () => {
    expect(await change('Received', { Amount: '50.01' })).toEqual(left);
  });

  it('one with money out on both sides, or none', async () => {
    expect(await change('Received', { Amount: '-50.00' })).toEqual(left);
    startThere();
    const lines = await linesIn(here);
    const isIt = (line: Line) => ['Paid', 'Received'].includes(nameOf(line));
    await bringIn(lines.map((line) => (isIt(line) ? { ...line, Amount: '0.00' } : line)));
    expect(await linked(there)).toEqual(left);
  });

  it('one within an account', async () => {
    const values = { Account: chequing, 'Account ID': idOf[chequing] as string };
    expect(await change('Received', values)).toEqual(left);
  });

  it('one in two currencies', async () => {
    addAccount(there.db, { name: 'Dollars', currency: 'USD' });
    const dollars = addAccount(here.db, { name: 'Dollars', currency: 'USD' }).id;
    const values = { Account: 'Dollars', 'Account ID': dollars, Currency: 'USD' };
    expect(await change('Received', values)).toEqual(left);
  });

  it('one that three lines name, even when only two of them are added', async () => {
    const lines = await linesIn(here);
    const link = lines.find((line) => nameOf(line) === 'Paid')?.['Transfer ID'] ?? '';
    const three = lines.map((line) =>
      nameOf(line) === 'Other' ? { ...line, 'Transfer ID': link } : line,
    );
    await bringIn(lines.filter((line) => nameOf(line) === 'Other'));
    await bringIn(three);
    expect(await linked(there)).toEqual(left);
  });

  it('one whose id is not from the app', async () => {
    const lines = await linesIn(here);
    const isIt = (line: Line) => ['Paid', 'Received'].includes(nameOf(line));
    await bringIn(lines.map((line) => (isIt(line) ? { ...line, 'Transfer ID': '1' } : line)));
    expect(await linked(there)).toEqual(left);
    const parts = and(isNull(transactions.parentId), isNull(transactions.deletedAt));
    expect(there.db.select().from(transactions).where(parts).all()).toHaveLength(5);
  });
});
