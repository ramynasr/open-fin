import { eq, getTableName, type Table } from 'drizzle-orm';
import Papa from 'papaparse';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  accounts,
  categories,
  importBatches,
  importTombstones,
  payeeAliases,
  payees,
  tags,
  transactionExternalIds,
  transactions,
  transactionTags,
} from '../../../db/schema/index.ts';
import { type ImportPreview, maxOwnFileRows, type UndoPlan } from '../../../shared/imports.ts';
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
import { replacePayees, updatePayee } from '../payees/service.ts';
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

it('brings back a deleted transaction only for a row that is about it', async () => {
  const file = textOf(await download(here, `?account=${ids.chequing}`));
  await here.app.request(`/api/transactions/${ids.plain}`, { method: 'DELETE' });
  const { id, counts } = await send(
    here,
    new TextEncoder().encode(file.replace('-1234.50', '-7.00')),
  );
  expect(counts).toEqual({ ...nothing, duplicate: 4, deleted: 1 });
  const rows = await here.calls.rowsOf(id);
  expect(rows.flatMap(({ rowNotes }) => rowNotes)).toEqual(['differs']);
  await here.calls.decide(id, { action: 'add', rows: { proposal: 'deleted', except: [] } });
  expect(await here.calls.commit(id)).toMatchObject({ counts: { restored: 0, added: 1 } });
  const saved = here.db.select().from(transactions).all();
  expect(saved.find((row) => row.id === ids.plain)?.deletedAt).not.toBeNull();
  expect(saved.filter(({ amount }) => amount === -700)).toHaveLength(2);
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

  it('keeps the day of a transaction in any year that the app takes', async () => {
    twins();
    const days = ['0026-01-01', '1024-02-29', '1969-12-31', '2101-06-30', '9999-12-31'];
    for (const date of days) addTransaction(here.db, { accountId: ids.chequing, amount: -5, date });
    const file = await download(here);
    const preview = await send(there, file);
    expect(preview.counts).toEqual({ ...nothing, added: 12 });
    await there.calls.commit(preview.id);
    const saved = there.db.select().from(transactions).orderBy(transactions.date).all();
    expect(saved.filter(({ amount }) => amount === -5).map(({ date }) => date)).toEqual(days);
    expect(linesOf(await download(there))).toEqual(linesOf(file));
    expect((await send(there, file)).counts).toEqual({ ...nothing, duplicate: 12 });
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

  it('asks when two accounts in the file have one name, or no currency is given', async () => {
    const card = addAccount(there.db, { name: 'Dollars', currency: 'USD' }).id;
    const second = addAccount(here.db, { name: 'dollars', currency: 'USD' }).id;
    addTransaction(here.db, { accountId: second, amount: -900 });
    const chosen = async (file: Uint8Array<ArrayBuffer>) =>
      (await send(there, file)).routes.flatMap(({ accountId }) => accountId ?? []);
    expect(await chosen(await download(here, `?account=${second}`))).toEqual([card]);
    expect(await chosen(await download(here))).toEqual([]);
    const blank = textOf(await download(here, `?account=${second}`)).replace(',USD,', ',,');
    expect(await chosen(new TextEncoder().encode(blank))).toEqual([]);
    // One here that the file has by its id, under an older name, is not the other one of that name.
    const both = textOf(await download(here)).replaceAll(ids.dollars, card);
    const older = new TextEncoder().encode(both.replace(/Dollars(?=.*\r\n)/g, 'Older'));
    expect(await chosen(older)).toEqual([card]);
  });

  it('says so when the file has only some parts of a split', async () => {
    twins();
    const all = await download(here);
    const [names, ...lines] = textOf(all).split('\r\n');
    const some = (count: number) => {
      const parts = lines.filter((line) => line.includes(ids.split)).slice(-count);
      return new TextEncoder().encode([names, ...parts].join('\r\n'));
    };
    for (const [count, splitParts] of [
      [1, 1],
      [2, 1],
      [3, 0],
    ] as const) {
      const preview = await send(there, some(count));
      expect(preview).toMatchObject({ splitParts, counts: { added: 1 } });
    }
    const { id } = await send(there, some(2));
    await there.calls.commit(id);
    // The whole one is not here, so it does not pass for a row that is.
    const whole = await send(there, all);
    expect(whole.counts).toMatchObject({ duplicate: 1, added: 6 });
    const rows = await there.calls.rowsOf(whole.id);
    expect(rows.flatMap(({ rowNotes }) => rowNotes)).toEqual(['differs']);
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

describe('a transaction that is in the file more than once', () => {
  type Line = Record<string, string>;
  const linesIn = async (query = '') =>
    Papa.parse<Line>(textOf(await download(here, query)).trimEnd(), {
      ...{ header: true, newline: '\r\n' },
    }).data;
  const write = (lines: Line[]) => new TextEncoder().encode(`${Papa.unparse(lines)}\r\n`);
  const problemOf = async (lines: Line[]) => {
    const response = await here.calls.send(write(lines), 'a.csv', null);
    expect(response.status).toBe(422);
    return (await response.json()).error.message as string;
  };
  /** The lines of the split, and one that is not of it. */
  const split = async () => {
    const all = await linesIn();
    const [a, b, c] = all.filter((line) => line['Split ID'] === ids.split) as [Line, Line, Line];
    return { a, b, c, other: all.find(({ ID }) => ID === ids.plain) as Line };
  };

  it('counts once when its lines are the same, as in two exports put together', async () => {
    const lines = await linesIn();
    const twice = write([...lines, ...lines]);
    expect((await send(here, twice)).counts).toEqual({ ...nothing, duplicate: 7 });
    const there = server();
    for (const [name, currency] of [
      ['=Joint, "ours"', 'CAD'],
      ['Dollars', 'USD'],
    ] as const) {
      addAccount(there.db, { name, currency });
    }
    const { id, counts } = await send(there, twice);
    expect(counts).toEqual({ ...nothing, added: 7 });
    await there.calls.commit(id);
    expect(linesOf(await download(there))).toEqual(linesOf(await download(here)));
  });

  it.each([
    ['Amount', '-1.00'],
    ['Date', '2026-01-01'],
    ['Account ID', 'another'],
    ['Category', 'Other'],
  ])('is refused with the rows when its %s differs', async (name, value) => {
    const { other, a } = await split();
    expect(await problemOf([other, a, { ...other, [name]: value }])).toContain('rows 2 and 4');
    // The same for a part of a split.
    expect(await problemOf([a, other, { ...a, [name]: value }])).toContain('rows 2 and 4');
  });

  it('is refused when it was split, or split in another way, in between', async () => {
    const { a, b, c, other } = await split();
    const whole = { ...other, ID: ids.split, Amount: '-100.10' };
    expect(await problemOf([whole, a, b, c])).toContain('rows 2, 3, 4 and 5');
    const parts = [a, b, c].map((line) => ({ ...line, ID: `new ${line.ID}` }));
    expect(await problemOf([a, b, c, other, ...parts])).toContain('rows 2, 3, 4, 6, 7 and 8');
    expect(await problemOf([a, b, c, ...parts])).toContain('rows 2, 3, 4, 5, 6 and 7');
    // An older export does not have the amount of the whole split.
    const older = ([a, b, c, other, ...parts] as Line[]).map(
      ({ 'Split amount': _, ...line }) => line,
    );
    expect(await problemOf(older)).toContain('rows 2, 3, 4, 6, 7 and 8');
    const late = [a, b, c, whole].map(({ 'Split amount': _, ...line }: Line) => line);
    expect(await problemOf(late)).toContain('rows 2, 3, 4 and 5');
    // One part was given another account, or the split another amount.
    expect(await problemOf([a, b, { ...c, 'Account ID': 'x' }])).toContain('rows 2, 3 and 4');
    expect(await problemOf([a, b, { ...c, 'Split amount': '-1.00' }])).toContain('rows 2, 3 and 4');
  });

  it('names five of them at most, and how many more there are', async () => {
    const { other } = await split();
    const some = Array.from({ length: 7 }, (_, index) => ({ ...other, ID: `id ${index}` }));
    const problem = await problemOf([
      ...some,
      ...some.map((line) => ({ ...line, Amount: '1.00' })),
    ]);
    expect(problem).toContain('rows 2 and 9; rows 3 and 10;');
    expect(problem).toContain('rows 6 and 13; and 2 more');
  });

  it('can have its parts in two exports, when they are all of it', async () => {
    const { a, b, c, other } = await split();
    const { counts, splitParts } = await send(here, write([a, other, a, b, c]));
    expect({ counts, splitParts }).toEqual({ counts: { ...nothing, duplicate: 2 }, splitParts: 0 });
    // Some of them, one after another, are what a filter leaves.
    expect(await send(here, write([a, b]))).toMatchObject({ counts: { duplicate: 1 } });
  });
});

describe('two transactions that are alike', () => {
  const dollars = async () => {
    const text = textOf(await download(here, `?account=${ids.dollars}`));
    const [names, one, two] = text.split('\r\n') as [string, string, string];
    return [one, two].map((line) => new TextEncoder().encode([names, line, ''].join('\r\n')));
  };

  it('both come in, also when each is in a file of its own', async () => {
    const [one, two] = (await dollars()) as [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>];
    const there = server();
    addAccount(there.db, { name: 'Dollars', currency: 'USD' });
    for (const file of [one, two]) {
      const { id, counts } = await send(there, file);
      expect(counts).toEqual({ ...nothing, added: 1 });
      await there.calls.commit(id);
    }
    for (const file of [one, two, await download(here, `?account=${ids.dollars}`)]) {
      const { counts } = await send(there, file);
      expect(counts?.added).toBe(0);
    }
    expect(there.db.select().from(transactions).all()).toHaveLength(2);
  });

  it('are not one because the first of them was deleted for good', async () => {
    const [one, two] = (await dollars()) as [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>];
    const there = server();
    addAccount(there.db, { name: 'Dollars', currency: 'USD' });
    const { id } = await send(there, one);
    await there.calls.commit(id);
    const [row] = there.db.select().from(transactions).all();
    await there.app.request(`/api/transactions/${row?.id}`, { method: 'DELETE' });
    await there.calls.undo(id);
    expect(there.db.select().from(transactions).all()).toEqual([]);
    expect((await send(there, one)).counts).toEqual({ ...nothing, deleted: 1 });
    expect((await send(there, two)).counts).toEqual({ ...nothing, added: 1 });
  });

  it('are still found by what they say when the one here came from a bank', async () => {
    const [one] = (await dollars()) as [Uint8Array<ArrayBuffer>];
    const there = server();
    const accountId = addAccount(there.db, { name: 'Dollars', currency: 'USD' }).id;
    const day = here.db.select().from(transactions).all().at(-1)?.date;
    addTransaction(there.db, { accountId, amount: 5000, date: day }, 'manual');
    expect((await send(there, one)).counts).toEqual({ ...nothing, matched: 1 });
  });
});

describe('the name of a payee', () => {
  let there: Server;
  beforeEach(() => {
    there = server();
    addAccount(there.db, { name: 'Dollars', currency: 'USD' });
  });
  /** Brings in one transaction of this payee, and gives the name in the preview and those saved. */
  const bringIn = async (name: string) => {
    const account = addAccount(here.db, { name: 'Dollars', currency: 'USD' }).id;
    const payeeId = addPayee(here.db, name).id;
    addTransaction(here.db, { accountId: account, amount: -100, payeeId });
    const { id } = await send(there, await download(here, `?account=${account}`));
    const [row] = await there.calls.rowsOf(id);
    await there.calls.commit(id);
    const saved = there.db.select().from(transactions).all();
    const all = there.db.select().from(payees).all();
    return {
      shown: row?.payeeName,
      saved: saved.map(({ payeeId }) => all.find(({ id }) => id === payeeId)?.name),
      all: all.map(({ name }) => name).sort(),
    };
  };

  it('stays as it is written, though it looks like another name of a payee here', async () => {
    const payeeId = addPayee(there.db, 'Mills').id;
    for (const [pattern, match] of [
      ['mill & co', 'contains'],
      ['mill &', 'starts_with'],
    ] as const) {
      there.db.insert(payeeAliases).values({ payeeId, pattern, match }).run();
    }
    expect(await bringIn('Mill & Co')).toEqual({
      ...{ shown: 'Mill & Co', saved: ['Mill & Co'], all: ['Mill & Co', 'Mills'] },
    });
  });

  it('is cut to what a payee can have', async () => {
    const cut = 'L'.repeat(200);
    expect(await bringIn(`${cut}ong`)).toEqual({ ...{ shown: cut, saved: [cut], all: [cut] } });
  });

  it('is the new one when the payee was merged into another since', async () => {
    const old = addPayee(there.db, 'Old Name').id;
    replacePayees(there.db, [old], addPayee(there.db, 'New Name').id);
    expect(await bringIn('Old name')).toEqual({
      ...{ shown: 'New Name', saved: ['New Name'], all: ['New Name'] },
    });
  });

  it('is the new one when the payee was renamed since', async () => {
    updatePayee(there.db, addPayee(there.db, 'Old Name').id, { name: 'New Name' });
    expect(await bringIn('Old Name')).toEqual({
      ...{ shown: 'New Name', saved: ['New Name'], all: ['New Name'] },
    });
  });

  it('is that of the payee who has it now, before one who had it once', async () => {
    updatePayee(there.db, addPayee(there.db, 'Old Name').id, { name: 'New Name' });
    addPayee(there.db, 'Old Name');
    expect(await bringIn('Old Name')).toEqual({
      ...{ shown: 'Old Name', saved: ['Old Name'], all: ['New Name', 'Old Name'] },
    });
  });
});

describe('the file', () => {
  const header = async () => textOf(await download(here)).split('\r\n')[0] as string;

  it('is known by its columns, also with new ones at the end', async () => {
    const names = await header();
    expect(isOwnExport(`${names}\r\n`)).toBe(true);
    expect(isOwnExport(`${names},More\n`)).toBe(true);
    expect(isOwnExport(names.replace('Payee', 'Name'))).toBe(false);
    const older = names.replace(',Split amount', '');
    expect(isOwnExport(`${older}\n`)).toBe(true);
    expect(isOwnExport(`${older}s\n`)).toBe(false);
  });

  it('is refused when a spreadsheet has saved it with other separators or columns', async () => {
    const names = await header();
    const [, ...cells] = names.split(',');
    const changed = [names.replaceAll(',', ';'), names.replaceAll(',', '\t'), cells.join(',')];
    for (const text of [...changed, `"${names.replaceAll(',', '","')}"`]) {
      const response = await here.calls.send(new TextEncoder().encode(`${text}\n`), 'a.csv', null);
      expect(response.status, text).toBe(422);
      expect(await response.text()).toContain('saved in another way');
    }
  });

  it('never shows the number of an account that somebody put into it', async () => {
    const number = '4000123412341234';
    const file = textOf(await download(here))
      .replaceAll(ids.dollars, number)
      .replaceAll('Dollars', number);
    const preview = await send(here, new TextEncoder().encode(file));
    expect(preview.routes).toHaveLength(2);
    // Only the file itself has it, until the import is saved or discarded.
    const [stored] = here.db.select().from(importBatches).all();
    const { content: _, ...state } = (stored?.preview ?? {}) as { content?: string };
    expect(JSON.stringify([preview, state])).not.toContain(number);
  });

  it('gives a split no day when its parts do not agree on one, and skips empty rows', async () => {
    const [names = '', ...lines] = textOf(await download(here)).split('\r\n');
    const parts = lines.filter((line) => line.includes(ids.split));
    const read = (text: string[]) =>
      parseOwn([names, ...text].join('\r\n')).rows.map(({ date, amount }) => [date, amount]);
    const day = parts[0]?.slice(0, 10) as string;
    const empty = ','.repeat(names.split(',').length - 1);
    expect(read([...parts, empty])).toEqual([[day, -10_010]]);
    expect(read(parts.map((line, at) => (at === 1 ? line.replace(day, '4/1/26') : line)))).toEqual([
      [null, -10_010],
    ]);
  });

  it('leaves out what a spreadsheet has written another way, and guesses nothing', async () => {
    const line = (date: string, amount: string) =>
      `${date},Shop,,${amount},CAD,A,,,,cleared,no,,yes,yes,,,${date} ${amount.length},,a,,`;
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

  it('is read no further than just past the most lines it may have', async () => {
    const names = await header();
    const empty = `${','.repeat(names.split(',').length - 1)}\n`;
    expect(parseOwn(`${names}\n${empty.repeat(3)}`).rows).toEqual([]);
    // Reading on would find the quote that never closes, and say that instead.
    const long = `${names}\n${empty.repeat(maxOwnFileRows + 1000)}"never closed`;
    expect(() => parseOwn(long)).toThrow('This export has more than 100,000 lines');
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

it('says which of its categories are added, and that none is for rows that stay out', async () => {
  const here = server();
  const accountId = addAccount(here.db, { name: 'Plover' }).id;
  const transfers = addCategory(here.db, 'Transfers', { kind: 'transfer' });
  const payment = addCategory(here.db, 'Card payment', { parentId: transfers.id });
  addTransaction(here.db, { accountId, amount: -500, categoryId: payment.id });
  const file = await download(here);
  const known = await send(here, file);
  expect(known.categories).toMatchObject([
    { path: 'Transfers > Card payment', categoryId: payment.id, create: false },
  ]);
  // It has another name by now, and the row is still here.
  here.db.update(categories).set(named('Card bill')).where(eq(categories.id, payment.id)).run();
  const renamed = await send(here, file);
  expect(renamed.counts).toMatchObject({ added: 0, duplicate: 1 });
  expect(renamed.categories).toMatchObject([{ categoryId: null, create: true, isUnused: true }]);

  // A match that has a category keeps it, so the one in the file is not added.
  const matching = server();
  const own = addAccount(matching.db, { name: 'Plover' }).id;
  const groceries = addCategory(matching.db, 'Groceries').id;
  addTransaction(matching.db, { accountId: own, amount: -500, categoryId: groceries });
  const matched = await send(matching, file);
  expect(matched.counts).toMatchObject({ added: 0, matched: 1 });
  expect(matched.categories).toMatchObject([{ create: true, isUnused: true }]);

  const elsewhere = server();
  addAccount(elsewhere.db, { name: 'Plover' });
  const added = await send(elsewhere, file);
  expect(added.counts).toMatchObject({ added: 1 });
  expect(added.categories[0]).toMatchObject({ categoryId: null, create: true });
  expect(added.categories[0]).not.toHaveProperty('isUnused');
});
