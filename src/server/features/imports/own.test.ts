import { getTableName, type Table } from 'drizzle-orm';
import Papa from 'papaparse';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  accounts,
  categories,
  importTombstones,
  payees,
  tags,
  transactionExternalIds,
  transactions,
  transactionTags,
} from '../../../db/schema/index.ts';
import type { ImportPreview, UndoPlan } from '../../../shared/imports.ts';
import { named } from '../../../shared/names.ts';
import { ruleCreate } from '../../../shared/rules.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
  testApp,
} from '../../lib/testing.ts';
import { updateTransactions } from '../../lib/transactions.ts';
import { createRule } from '../rules/service.ts';
import { isOwnExport, parseOwn } from './own.ts';
import { importCalls, nothing, openIn } from './testing.ts';

type Server = ReturnType<typeof testApp> & { calls: ReturnType<typeof importCalls> };
/** No account is chosen before the upload. */
const server = (): Server => {
  const made = testApp();
  return { ...made, calls: importCalls(() => ({ app: made.app, accountId: '' })) };
};
const download = async ({ app }: Server, query = '') => {
  const response = await app.request(`/api/transactions/export${query}`);
  return new Uint8Array(await response.arrayBuffer());
};
const send = async ({ calls }: Server, file: Uint8Array<ArrayBuffer>) => {
  const response = await calls.send(file, 'transactions.csv', null);
  expect(response.status).toBe(201);
  return (await response.json()) as ImportPreview;
};
const textOf = (file: Uint8Array) => new TextDecoder().decode(file);
/** The lines of a file, without the ids, which are new in each database. */
const linesOf = (file: Uint8Array) =>
  Papa.parse<Record<string, string>>(textOf(file), { header: true, newline: '\r\n' })
    .data.filter(({ Date: day }) => day)
    .map(({ ID, 'Split ID': split, 'Account ID': _, 'Transfer ID': __, ...line }) =>
      JSON.stringify({ ...line, isPart: split !== '' }),
    )
    .sort();

/** A ledger with all that an export can hold, and with names that are hard to read back. */
function fill({ db }: Server) {
  const chequing = addAccount(db, { name: '=Joint, "ours"' }).id;
  const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
  const food = addCategory(db, 'Food > drink');
  const category = {
    deep: addCategory(db, 'Épicerie "fine"', { parentId: food.id }).id,
    colon: addCategory(db, 'Home: repairs / other').id,
    moved: addCategory(db, 'Moved', { kind: 'transfer' }).id,
    pay: addCategory(db, 'Pay', { kind: 'income' }).id,
  };
  const tag = ['Trip; 2026', '-Fees', '"Big"'].map((name) => addTag(db, name).id);
  const base = { accountId: chequing };
  const plain = addTransaction(db, {
    ...{ ...base, amount: -123_450, payeeId: addPayee(db, "''=SUM(A1) ACME #12").id },
    ...{ categoryId: category.deep, tagIds: tag, notes: '\ttab\r\nCRLF\rCR\nLF "q", \'' },
    ...{ originalDescription: 'ACME  #12', checkNumber: '0042', flag: 'red', reviewed: true },
  }).id;
  const split = addTransaction(db, {
    ...{ ...base, amount: -10_010, notes: 'All of it', originalDescription: 'BIG SHOP' },
    ...{ payeeId: addPayee(db, 'Big Shop').id, reviewed: true },
    parts: [
      { amount: -3, categoryId: category.colon, notes: 'Glue', tagIds: [tag[0] as string] },
      { amount: -10_007, excludeFromReports: true },
      { amount: 0, categoryId: category.moved },
    ],
  }).id;
  addTransaction(db, { ...base, amount: 0, status: 'pending', date: '2026-04-01' });
  addTransaction(db, { ...base, amount: -500, categoryId: category.moved });
  addTransaction(db, { ...base, amount: -700, excludeFromPlan: true });
  // Two that are alike are two.
  for (const _ of [1, 2]) {
    addTransaction(db, { accountId: dollars, amount: 5000, categoryId: category.pay });
  }
  return { chequing, dollars, plain, split, category };
}

const tables: Table[] = [
  ...[transactions, transactionExternalIds, transactionTags, importTombstones],
  ...[accounts, payees, categories, tags],
];
const dump = ({ db }: Server) =>
  Object.fromEntries(
    tables.map((table) => {
      const rows = db.select().from(table).all();
      return [getTableName(table), rows.map(({ updatedAt: _, ...row }) => row)];
    }),
  );

let here: Server;
let ids: ReturnType<typeof fill>;
beforeEach(() => {
  here = server();
  ids = fill(here);
});

describe('in the database it came from', () => {
  it('adds nothing, and asks nothing', async () => {
    const before = dump(here);
    const preview = await send(here, await download(here));
    expect(preview).toMatchObject({ mapping: { format: 'open-fin' }, blockers: [], newTags: [] });
    expect(preview.counts).toEqual({ ...nothing, duplicate: 7 });
    expect(preview.routes.map(({ accountId }) => accountId).sort()).toEqual(
      [ids.chequing, ids.dollars].sort(),
    );
    await here.calls.commit(preview.id);
    expect(dump(here)).toEqual(before);
  });

  it('knows a transaction by its id, whatever became of it since', async () => {
    const file = await download(here);
    updateTransactions(
      here.db,
      [ids.plain],
      { accountId: addAccount(here.db, { name: 'New' }).id, amount: -1, date: '2025-01-01' },
      'manual',
    );
    await here.app.request(`/api/transactions/${ids.split}`, { method: 'DELETE' });
    const { id, counts } = await send(here, file);
    expect(counts).toEqual({ ...nothing, duplicate: 6, deleted: 1 });
    // The one that was deleted comes back as it was, with its parts.
    await here.calls.decide(id, { action: 'add', rows: { proposal: 'deleted', except: [] } });
    expect(await here.calls.commit(id)).toMatchObject({ counts: { restored: 1, added: 0 } });
    expect(linesOf(await download(here)).filter((line) => line.includes('"isPart":true'))).toEqual(
      linesOf(file).filter((line) => line.includes('"isPart":true')),
    );
  });
});

describe('in another database', () => {
  let there: Server;
  beforeEach(() => {
    there = server();
  });
  const twins = () => [
    addAccount(there.db, { name: '=Joint, "ours"' }).id,
    addAccount(there.db, { name: 'Dollars', currency: 'USD' }).id,
  ];

  it('gives the same lines, finds them again, and leaves nothing when undone', async () => {
    twins();
    // Neither a rule nor what a payee usually is changes what the owner had.
    const rule = {
      conditions: { amount: { direction: 'out' } },
      actions: { addNote: 'By a rule' },
    };
    createRule(there.db, ruleCreate.parse(rule));
    const usual = addCategory(there.db, 'Shopping').id;
    there.db
      .insert(payees)
      .values({ ...named('Big Shop'), defaultCategoryId: usual })
      .run();
    const before = dump(there);
    const file = await download(here);
    const preview = await send(there, file);
    expect(openIn(preview)).toEqual([]);
    expect(preview.counts).toEqual({ ...nothing, added: 7 });
    expect(preview.categories.map(({ path, create }) => [path, create]).sort()).toEqual([
      ['"Food > drink" > "Épicerie ""fine"""', true],
      ['"Home: repairs / other"', true],
      ['Moved', true],
      ['Pay', true],
    ]);
    const rows = await there.calls.rowsOf(preview.id);
    expect(rows.map(({ parts }) => parts).filter(Boolean)).toEqual([3]);
    await there.calls.commit(preview.id);
    expect(linesOf(await download(there))).toEqual(linesOf(file));
    const added = there.db.select().from(categories).all();
    expect(added.map(({ name, kind }) => [name, kind])).toContainEqual(['Pay', 'income']);
    // It does not say how far the bank was imported.
    const known = there.db.select().from(accounts).all();
    expect(known.map(({ importedThrough }) => importedThrough)).toEqual([null, null]);

    const again = await send(there, file);
    expect(again.counts).toEqual({ ...nothing, duplicate: 7 });

    const plan = await there.calls.call<UndoPlan>('GET', `/${preview.id}/undo`);
    expect(plan).toMatchObject({ removed: 7, edited: 0 });
    await there.calls.undo(preview.id);
    expect(dump(there)).toEqual(before);
  });

  it('asks before undoing what was changed in a split or had a flag', async () => {
    twins();
    const { id } = await send(there, await download(here));
    await there.calls.commit(id);
    const rows = there.db.select().from(transactions).all();
    const part = rows.find(({ parentId }) => parentId);
    const flagged = rows.find(({ flag }) => flag);
    updateTransactions(there.db, [part?.id ?? ''], { notes: 'Mine' }, 'manual');
    updateTransactions(there.db, [flagged?.id ?? ''], { flag: null }, 'manual');
    const plan = await there.calls.call<UndoPlan>('GET', `/${id}/undo`);
    expect(plan).toMatchObject({ removed: 5, edited: 2 });
  });

  it('asks for an account that has no twin by name and currency', async () => {
    addAccount(there.db, { name: 'Dollars' });
    const preview = await send(there, await download(here));
    expect(openIn(preview)).toEqual(['account missing']);
    expect(preview.routes.map(({ name, accountId }) => [name, accountId])).toEqual([
      ['=Joint, "ours"', undefined],
      ['Dollars', undefined],
    ]);
    const [cad, usd] = [addAccount(there.db).id, addAccount(there.db, { currency: 'USD' }).id];
    const routes = preview.routes.map(({ key, currency }) => ({
      ...{ key, currency, accountId: currency === 'CAD' ? cad : usd },
    }));
    await there.calls.setUp(preview.id, { routes });
    expect(await there.calls.commit(preview.id)).toMatchObject({ counts: { added: 7 } });
    // The next export of that database finds the accounts by itself.
    addTransaction(here.db, { accountId: ids.dollars, amount: 1, date: '2026-05-01' });
    const next = await send(there, await download(here));
    expect(next).toMatchObject({ blockers: [], counts: { added: 1, duplicate: 7 } });
  });

  it('makes a plain transaction of one part, and keeps both notes', async () => {
    twins();
    const file = await download(here, `?category=${ids.category.colon}`);
    const { id, counts } = await send(there, file);
    expect(counts).toMatchObject({ added: 1 });
    await there.calls.commit(id);
    const [row, ...others] = there.db.select().from(transactions).all();
    expect(others).toEqual([]);
    expect(row).toMatchObject({ amount: -3, parentId: null, notes: 'Glue\nAll of it' });
  });

  it('does not take the exclusion of a whole account for one of its transactions', async () => {
    const reports = async (isExcluded: boolean) => {
      there = server();
      twins();
      there.db.update(accounts).set({ excludeFromReports: isExcluded }).run();
      const { id } = await send(there, await download(here));
      await there.calls.commit(id);
      const rows = there.db.select().from(transactions).all();
      return new Set(rows.flatMap((row) => (row.parentId ? [] : row.excludeFromReports)));
    };
    here.db.update(accounts).set({ excludeFromReports: true }).run();
    expect(await reports(true)).toEqual(new Set([false]));
    // Where the account counts, what the file says is all there is to go by. A split says it in its parts.
    expect(await reports(false)).toEqual(new Set([true, false]));
  });
});

describe('the file', () => {
  const header = async () => textOf(await download(here)).split('\r\n')[0] as string;

  it('is known by its columns, also with new ones at the end', async () => {
    const names = await header();
    expect(isOwnExport(`${names}\r\n`)).toBe(true);
    expect(isOwnExport(`${names},More\n`)).toBe(true);
    expect(isOwnExport(names.replace('Payee', 'Name'))).toBe(false);
    expect(isOwnExport(`${names}s\n`)).toBe(false);
  });

  it('leaves out what a spreadsheet has written another way, and guesses nothing', async () => {
    const line = (date: string, amount: string) =>
      `${date},Shop,,${amount},CAD,A,,,,cleared,no,,yes,yes,,,${date},,a,`;
    const { rows } = parseOwn(
      [
        await header(),
        line('2026-03-04', '-4.5'),
        line('3/4/2026', '-4.50'),
        line('2026-02-30', '1'),
        line('2026-03-04', '1.234,50').replace('1.234,50', '"1.234,50"'),
      ].join('\n'),
    );
    expect(rows.map(({ date, amount }) => [date, amount])).toEqual([
      ['2026-03-04', -450],
      [null, -450],
      [null, 100],
      ['2026-03-04', null],
    ]);
  });

  it('is refused when it is cut off or torn', async () => {
    const names = await header();
    expect(() => parseOwn(`${names}\r\n2026-03-04,Shop`)).toThrow('Row 2 of this export');
    expect(() => parseOwn(`${names}\r\n2026-03-04,"Shop`)).toThrow('A quote in row 2');
  });

  it('can be larger than the file of a bank', async () => {
    const names = await header();
    const padded = (start: string) => new TextEncoder().encode(`${start}\n${' '.repeat(11 << 20)}`);
    expect((await here.calls.send(padded(names), 'a.csv', null)).status).toBe(201);
    const other = await here.calls.send(padded('Date,Amount'), 'a.csv', null);
    expect(other.status).toBe(413);
    expect(await other.json()).toMatchObject({ error: { code: 'file_too_large' } });
  });
});
