import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { accounts, importBatches, payees, transactions } from '../../../db/schema/index.ts';
import type { AccountKind } from '../../../shared/accounts.ts';
import type { ImportPreview, ImportQuestion, ImportRoute } from '../../../shared/imports.ts';
import { addAccount, testApp } from '../../lib/testing.ts';
import { csvProfiles, ofxProfiles } from './bank-profiles.ts';
import { askAboutBank, readOfxAsBank } from './banks.ts';
import { readCsv, readTable } from './csv.ts';
import { decode } from './decode.ts';
import { detectCsv } from './detect.ts';
import { routeKey } from './keys.ts';
import { fixture, importCalls, nothing, openIn, statement } from './testing.ts';

const today = '2026-06-01';
let { app, db } = testApp();
/** The accounts of an invented owner, by the last four digits that the files have for them. */
let own: Record<string, string>;
beforeEach(() => {
  ({ app, db } = testApp());
  const add = (name: string, values = {}) =>
    addAccount(db, { name, institution: 'RBC', ...values }).id;
  own = {
    '0001': add('Everyday'),
    '0002': add('Rainy days', { type: 'savings' }),
    '0003': add('Dollars', { type: 'savings', currency: 'USD' }),
    '4242': add('Card', { type: 'credit_card' }),
    '5151': add('Dollar card', { type: 'credit_card', currency: 'USD' }),
  };
});
const accountId = () => own['0001'] ?? '';
const { upload, rowsOf, setUp, commit, confirm, refused, planOf, send } = importCalls(() => ({
  app,
  accountId: accountId(),
}));

const text = (name: string) => decode(fixture(`ca/${name}`)).text;
const lines = (name: string) => text(name).trimEnd().split('\n');
const inOrder = () => ['0001', '0002', '0003', '4242', '5151'].map((ending) => own[ending]);
const chosen = (routes: ImportRoute[], ids = own) =>
  routes.map(({ key, currency }) => ({ key, currency, accountId: ids[key.slice(0, 4)] ?? null }));
/** What is asked about which account, by its last four digits, with the lines that show it. */
const askedOf = ({ blockers }: Pick<ImportPreview, 'blockers'>) =>
  blockers.map(({ about, account, lines, rows }) => [
    ...[about, account?.accountKey.slice(0, 4), lines, rows],
  ]);
/** Chooses the accounts and agrees to what is asked, as the owner does the first time. */
async function importAll(file: string) {
  const { id, routes } = await upload(file, null);
  await confirm(id, { routes: chosen(routes) });
  return commit(id);
}
const saved = () =>
  db
    .select({ account: accounts.name, date: transactions.date, amount: transactions.amount })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .orderBy(accounts.name, transactions.date, transactions.amount)
    .all()
    .map(({ account, date, amount }) => `${account} ${date} ${amount}`);

describe('the CSV file of RBC', () => {
  it('goes to the right accounts in both currencies, and asks before it is saved', async () => {
    const { id, routes, bank, blockers } = await upload('ca/rbc.csv', null);
    expect(bank).toEqual({ name: 'RBC', isVerified: false });
    expect(blockers.map(({ about, reason }) => `${about} ${reason}`)).toContain('account missing');
    expect(routes.map(({ name, currency, rows }) => [name, currency, rows])).toEqual([
      ['Chequing', 'CAD', 9],
      ['Savings', 'CAD', 1],
      ['Savings', 'USD', 2],
      ['Visa', 'CAD', 3],
      ['Visa', 'USD', 1],
    ]);

    const preview = await setUp(id, { routes: chosen(routes) });
    // Each account by itself, with a row of each way where there are both.
    expect(new Set(openIn(preview))).toEqual(new Set(['sign unproven']));
    expect(askedOf(preview)).toEqual([
      ['sign', '0001', [2, 3], 9],
      ['sign', '0002', [11], 1],
      ['sign', '0003', [12, 13], 2],
      ['sign', '4242', [14, 15], 3],
      ['sign', '5151', [17], 1],
    ]);
    expect(preview.sums).toEqual([
      { currency: 'CAD', moneyIn: 292_350, moneyOut: -85_967 },
      { currency: 'USD', moneyIn: 112, moneyOut: -5840 },
    ]);
    expect((await refused('POST', `/${id}/commit`, { expect: preview.plan })).code).toBe(
      'open_questions',
    );
    await confirm(id);
    expect((await commit(id)).counts).toEqual({ ...nothing, added: 16 });
    expect(saved()).toEqual([
      ...['Card 2026-03-06 -2350', 'Card 2026-03-18 2350', 'Card 2026-03-21 25000'],
      'Dollar card 2026-03-10 -1840',
      ...['Dollars 2026-03-20 112', 'Dollars 2026-03-24 -4000'],
      ...['Everyday 2026-03-02 215000', 'Everyday 2026-03-03 -8417'],
      ...['Everyday 2026-03-05 -475', 'Everyday 2026-03-05 -475', 'Everyday 2026-03-09 -12055'],
      ...['Everyday 2026-03-12 -6000', 'Everyday 2026-03-14 -30000'],
      ...['Everyday 2026-03-20 -25000', 'Everyday 2026-03-31 -1195'],
      'Rainy days 2026-03-16 50000',
    ]);
  });

  it('names the payee by the second text, and by the first where there is no other', async () => {
    const { id, routes } = await upload('ca/rbc.csv', null);
    await setUp(id, { routes: chosen(routes) });
    const rows = new Map((await rowsOf(id)).map((row) => [row.line, row]));
    expect(rows.get(3)).toMatchObject({
      payeeName: 'Hollow Oak Grocer',
      description: 'Contactless Interac purchase - 0000 HOLLOW OAK GROCER',
    });
    expect(rows.get(14)?.payeeName).toBe('Copper Kite Cinema Toronto On');
    expect(rows.get(10)?.payeeName).toBe('Monthly fee');
  });

  it('adds nothing the second time and asks nothing, and neither does the QFX file', async () => {
    await importAll('ca/rbc.csv');
    const again = await upload('ca/rbc.csv', null);
    expect(again).toMatchObject({ blockers: [], counts: { ...nothing, duplicate: 16 } });
    expect(again.routes.map(({ accountId }) => accountId)).toEqual(inOrder());
    await commit(again.id);

    // The numbers of the bank accounts have no dash here, and the texts are cut off.
    const statements = await upload('ca/rbc.qfx', null);
    expect(statements.routes.map(({ accountId }) => accountId)).toEqual(inOrder());
    expect(statements).toMatchObject({
      bank: { name: 'RBC' },
      mapping: { idsUnstable: true, memoAsPayee: true, negate: false },
    });
    expect(askedOf(statements)).toEqual([
      ['bank', '0001', [1, 2], 9],
      ['bank', '0002', [10], 1],
      ['bank', '0003', [11, 12], 2],
      ['bank', '4242', [13, 14], 3],
      ['bank', '5151', [16], 1],
    ]);
    await confirm(statements.id);
    const { counts } = await commit(statements.id);
    expect(counts).toMatchObject({ added: 0, restored: 0, skipped: 0, invalid: 0 });
    expect(await upload('ca/rbc.qfx', null)).toMatchObject({
      ...{ blockers: [], counts: { ...nothing, duplicate: 16 } },
    });
    expect(saved()).toHaveLength(16);
  });

  it('adds nothing after the QFX file either, whose ids are not kept', async () => {
    expect((await importAll('ca/rbc.qfx')).counts).toEqual({ ...nothing, added: 16 });
    expect(await db.query.transactionExternalIds.findMany()).toEqual([]);
    expect(
      db
        .select()
        .from(payees)
        .all()
        .map(({ name }) => name),
    ).toContain('Tiny Kettle Cafe');
    expect((await importAll('ca/rbc.csv')).counts).toMatchObject({ added: 0 });
    expect(saved()).toHaveLength(16);
  });

  it('is known by its French names too, and asks about days that could be months', async () => {
    const preview = await upload('ca/rbc-french.csv', null);
    expect(preview.routes.map(({ name, rows }) => [name, rows])).toEqual([
      ['Chèques', 3],
      ['Visa', 1],
    ]);
    const next = await setUp(preview.id, { routes: chosen(preview.routes) });
    expect(next).toMatchObject({ bank: { name: 'RBC' }, firstDate: '2026-04-01' });
    expect(openIn(next)).toEqual(['dateOrder unproven', 'sign unproven', 'sign unproven']);
  });

  it('is known without names by what the rows look like', async () => {
    const preview = await upload('ca/rbc-no-names.csv', null);
    expect(preview).toMatchObject({ bank: { name: 'RBC' }, mapping: { hasHeader: false } });
    const next = await setUp(preview.id, { routes: chosen(preview.routes) });
    // Without names, the numbers of cards and cheques can be amounts too.
    expect(openIn(next)).toEqual(['amount several', ...Array(5).fill('sign unproven')]);
    await confirm(preview.id);
    expect((await commit(preview.id)).counts).toMatchObject({ added: 16 });
    // Without any dollars it is still a file of the same kind.
    const cad = lines('rbc-no-names.csv').filter((line) => /,$/.test(line));
    expect(await upload(cad.join('\n'), null)).toMatchObject({ blockers: [] });
  });

  it('may have more or fewer commas at the end of a line', () => {
    const [names = '', ...rows] = lines('rbc.csv');
    const more = [names, ...rows].map((line) => `${line},`).join('\n');
    const fewer = lines('rbc-no-names.csv').map((line) => line.replace(/,$/, ''));
    for (const file of [more, fewer.join('\n')]) {
      expect(detectCsv(file, today).bank).toMatchObject({ id: 'ca.rbc.csv' });
    }
  });

  it('is read by its own dates when they prove another order', () => {
    const [names] = lines('rbc-french.csv');
    const row = (day: string) => `Visa,0000000000004242,${day},,CAFE,,-4.75,`;
    const { mapping, bank, questions } = detectCsv([names, row('2026-04-13')].join('\n'), today);
    expect(bank).not.toBeNull();
    expect(mapping.dateOrder).toBe('YMD');
    expect(questions.map(({ about }) => about)).toEqual(['sign']);
  });

  it('is not mistaken for a file with other columns', () => {
    const [names = '', ...rows] = lines('rbc.csv');
    const others = [
      names.replace('Description 2', 'Balance'),
      names.replace('"CAD$"', '"EUR"'),
      `${names},"Extra"`,
    ];
    for (const other of others) {
      const file = [other, ...rows].join('\n');
      expect(detectCsv(file, today).bank, other).toBeNull();
    }
    const iso = lines('rbc-no-names.csv').map((line) =>
      line.replace(/(\d+)\/(\d+)\/(\d+)/, '$3-$1-$2'),
    );
    expect(detectCsv(iso.join('\n'), today).bank).toBeNull();
  });

  it('can have decimal commas', () => {
    const [names] = lines('rbc-french.csv');
    const row = '"Visa","0000000000004242","4/13/2026","","CAFE","","-1\u00a0004,75",""';
    const { bank, mapping } = detectCsv([names, row].join('\n'), today);
    expect([bank?.id, mapping.decimal]).toEqual(['ca.rbc.csv', ',']);
  });

  it('does not read a row with an amount in both currencies', async () => {
    const file = [
      ...lines('rbc.csv').slice(0, 2),
      'Chequing,00000-1110001,3/4/2026,,A,B,-1.00,-2.00',
    ];
    const { id, routes } = await upload(file.join('\n'), null);
    const { counts } = await setUp(id, { routes: chosen(routes) });
    expect(counts).toEqual({ ...nothing, added: 1, invalid: 1 });
  });

  it('is refused when a spreadsheet has shortened the numbers', async () => {
    const file = text('rbc.csv').replaceAll('0000000000004242', '4.24242E+15');
    const response = await send(new TextEncoder().encode(file), 'edited.csv', null);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      error: { code: 'unreadable_file', message: expect.stringContaining('spreadsheet') },
    });
  });
});

describe('an account in the file', () => {
  const header = lines('rbc.csv')[0];
  const file = (...rows: string[]) => [header, ...rows].join('\n');

  it('can have rows in two currencies, which go to an account for each', async () => {
    const both = file(
      'Savings,00000-3330003,3/16/2026,,Deposit interest,,1.00,',
      'Savings,00000-3330003,3/17/2026,,Deposit interest,,,2.00',
    );
    const { id, routes } = await upload(both, null);
    expect(routes.map(({ key, currency }) => [key.slice(0, 4), currency])).toEqual([
      ['0003', 'CAD'],
      ['0003', 'USD'],
    ]);
    const [cad, usd] = routes.map(({ key, currency }) => ({ key, currency }));
    const to = [own['0002'], own['0003']];
    await confirm(id, {
      routes: [
        { ...cad, accountId: to[0] },
        { ...usd, accountId: to[1] },
      ],
    });
    await commit(id);
    expect(saved()).toEqual(['Dollars 2026-03-17 200', 'Rainy days 2026-03-16 100']);
    const again = await upload(both, null);
    expect(again.routes.map(({ accountId }) => accountId)).toEqual(to);
  });

  it('that nobody chose yet holds back all of them, until it is chosen or left out', async () => {
    await importAll('ca/rbc.csv');
    const known = 'Chequing,00000-1110001,4/16/2026,,Misc Payment,ACME INSURANCE,-48.10,';
    const unknown = 'Savings,00000-9990009,4/17/2026,,Deposit interest,,0.42,';
    const { id, blockers, routes } = await upload(file(known, unknown), null);
    expect(blockers[0]).toMatchObject({ about: 'account', reason: 'missing', rows: 1 });
    expect(routes).toMatchObject([{ accountId: own['0001'] }, { name: 'Savings' }]);
    expect(routes[1]).not.toHaveProperty('accountId');
    expect((await refused('POST', `/${id}/commit`, { expect: await planOf(id) })).code).toBe(
      'no_account',
    );
    const next = await setUp(id, { routes: chosen(routes) });
    expect(next).toMatchObject({ blockers: [], counts: { ...nothing, added: 1 } });
  });

  it('is asked for when two of the owner’s accounts had its number', async () => {
    await importAll('ca/rbc.csv');
    const [first] = db.select().from(accounts).where(eq(accounts.name, 'Everyday')).all();
    db.update(accounts)
      .set({ importKeys: first?.importKeys })
      .where(eq(accounts.name, 'Rainy days'))
      .run();
    const row = 'Chequing,00000-1110001,4/16/2026,,Misc Payment,ACME INSURANCE,-48.10,';
    const { id, routes, blockers } = await upload(file(row), null);
    expect(routes[0]).not.toHaveProperty('accountId');
    expect(blockers[0]).toMatchObject({ about: 'account' });
    const wanted = { ...routes[0], rows: undefined, name: undefined, accountId: own['0002'] };
    await confirm(id, { routes: [wanted] });
    await commit(id);
    // It is the number of that one from now on.
    expect((await upload(file(row), null)).routes).toMatchObject([{ accountId: own['0002'] }]);
  });

  it('is asked about once, with its own rows, however the accounts come together', async () => {
    const day = (number: string, date: string) =>
      `Chequing,${number},${date},,Misc Payment,ACME INSURANCE,-48.10,`;
    const [a, b] = ['00000-1110001', '00000-2220002'];
    const start = await upload(file(day(a, '4/16/2026')), null);
    await confirm(start.id, { routes: chosen(start.routes) });
    await commit(start.id);

    const { id, routes } = await upload(file(day(a, '4/17/2026'), day(b, '4/18/2026')), null);
    const next = await setUp(id, { routes: chosen(routes) });
    expect(askedOf(next)).toEqual([['sign', '0002', [3], 1]]);
    await confirm(id);
    await commit(id);

    for (const rows of [[day(b, '4/19/2026')], [day(b, '4/20/2026'), day(a, '4/21/2026')]]) {
      const preview = await upload(file(...rows), null);
      expect(preview.blockers).toEqual([]);
      await commit(preview.id);
    }
    expect((await upload(file(day(a, '4/22/2026')), null)).blockers).toEqual([]);
  });

  it('is not asked about in a file with others, when each of them came by itself before', async () => {
    const numbers = { a: '00000-1110001', b: '00000-2220002', c: '0000000000004242' };
    let day = 0;
    const next = async (...names: (keyof typeof numbers)[]) => {
      const rows = names.map(
        (name) => `Any,${numbers[name]},4/${++day}/2026,,Misc Payment,ACME INSURANCE,-48.10,`,
      );
      // The 13th proves the order of the dates. Its account is left out.
      const { id, routes } = await upload(
        file(...rows, 'Any,00000-0009999,4/13/2026,,A,,1.00,'),
        null,
      );
      const { blockers } = await setUp(id, { routes: chosen(routes) });
      await confirm(id);
      await commit(id);
      return askedOf({ blockers }).map(([about, account]) => `${about} ${account}`);
    };
    expect(await next('a')).toEqual(['sign 0001']);
    expect(await next('b')).toEqual(['sign 0002']);
    expect(await next('a', 'b')).toEqual([]);
    // An import for several accounts has its own profile now, which does not know the card.
    expect(await next('c')).toEqual(['sign 4242']);
    expect(await next('a', 'c')).toEqual([]);
  });

  it('is asked about again when it is another kind of account by now', async () => {
    await importAll('ca/rbc.csv');
    db.update(accounts).set({ type: 'line_of_credit' }).where(eq(accounts.name, 'Everyday')).run();
    expect(askedOf(await upload('ca/rbc.csv', null))).toEqual([['sign', '0001', [2, 3], 9]]);
  });

  it('is known by a whole number from an earlier version, which goes with the next import', async () => {
    const keys = () =>
      db.select().from(accounts).where(eq(accounts.name, 'Everyday')).get()?.importKeys;
    db.update(accounts)
      .set({ importKeys: ['000001110001', 'OTHER'] })
      .where(eq(accounts.name, 'Everyday'))
      .run();
    const { id, routes } = await upload(
      file('Chequing,00000-1110001,4/16/2026,,Misc Payment,ACME INSURANCE,-48.10,'),
      null,
    );
    expect(routes).toMatchObject([{ accountId: accountId() }]);
    await confirm(id);
    await commit(id);
    expect(keys()).toEqual(['0001#OBO', 'OTHER']);
  });

  it('is refused with another one that would look the same', async () => {
    const [one, two] = ['9000005780874242', '9000010928224242'];
    expect(routeKey(one)).toBe(routeKey(two));
    const row = (number: string) => `Visa,${number},3/16/2026,,CAFE,,-4.75,`;
    const bank = (number: string) =>
      statement([['T1', '2026-03-16', '-4.75', 'CAFE']], { account: number });
    const both = (bank(one) + bank(two)).replaceAll('</OFX><OFX>', '');
    for (const text of [file(row(one), row(two)), both]) {
      const response = await send(new TextEncoder().encode(text), 'cards', null);
      expect(response.status).toBe(422);
      const { error } = (await response.json()) as { error: { message: string } };
      expect(error.message).toContain('Two accounts in this file end in 4242');
    }
    // One number is one account, however it is written.
    const same = file(row(one), row('9000 0057 8087 4242'));
    expect((await upload(same, null)).routes).toMatchObject([{ rows: 2 }]);
  });

  it('is not shown with its whole number before it is saved, whatever its column is', async () => {
    const preview = await upload('ca/rbc.csv', null);
    expect(preview.columns[1]?.samples).toContain('4242#NCL');
    const mapping = { ...preview.mapping, accountKey: [], accountName: null };
    for (const shown of [preview, await setUp(preview.id, { mapping })]) {
      expect(JSON.stringify(shown)).not.toMatch(/0000000000004242|1110001/);
    }
  });

  it('is not shown or kept whole either when its column has no name and another role', async () => {
    const whole = /0000000000004242|0000000000015151|1110001|2220002|3330003|9000005780874242/;
    const roles = [{ notes: 1 }, { memo: [1] }, { payee: [1] }, { category: 1 }, { tags: 1 }];
    for (const role of [{}, ...roles, { externalId: 1 }, { currency: 1 }, { accountName: 1 }]) {
      const { id, mapping } = await upload('ca/rbc-no-names.csv');
      const none = { accountKey: [], accountName: null, payee: [4], memo: [] };
      const shown = await setUp(id, { mapping: { ...mapping, ...none, ...role } });
      const { preview } =
        db.select().from(importBatches).where(eq(importBatches.id, id)).get() ?? {};
      const { content: _, ...kept } = preview as { content: string };
      const all = JSON.stringify([shown, await rowsOf(id), kept]);
      expect(all, JSON.stringify(role)).not.toMatch(whole);
    }
    // No bank is known by these, but the number of a card is as long as no other is.
    const plain = file(...['1', '2'].map((day) => `3/1${day}/2026,CAFE,9000-0057-8087-4242,-4.75`));
    const { id, mapping, columns } = await upload(plain.split('\n').slice(1).join('\n'));
    expect(columns[2]).toMatchObject({ samples: ['4242#EML'], words: [] });
    await confirm(id, { mapping: { ...mapping, notes: 2, memo: [] } });
    await commit(id);
    const notes = db.select({ notes: transactions.notes }).from(transactions).all();
    expect(notes).toEqual([{ notes: '4242#EML' }, { notes: '4242#EML' }]);
  });

  it('is never written down with its whole number, and is not logged', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => {}),
    );
    const upTo = async (content: string, name: string) => {
      const response = await send(new TextEncoder().encode(content), name, null);
      return (await response.json()) as ImportPreview;
    };
    const { id, routes, fileName } = await upTo(text('rbc.csv'), 'csv 0000000000004242 (2).csv');
    expect(fileName).toBe('csv 4242 (2).csv');
    await confirm(id, { routes: chosen(routes) });
    await commit(id);
    const statements = await upTo(text('rbc.qfx'), 'download-20260331120000.qfx');
    expect(statements.fileName).toBe('download-20260331120000.qfx');
    await confirm(statements.id);
    db.run(
      "create trigger stop before insert on import_batches begin select raise(abort, 'no'); end",
    );
    expect((await send(fixture('ca/rbc.csv'), 'a.csv', null)).status).toBe(500);
    db.run('drop trigger stop');
    await commit(statements.id);

    const tables = db.all<{ name: string }>(
      sql`select name from sqlite_master where type = 'table'`,
    );
    const all = tables.map(({ name }) => db.all(sql`select * from ${sql.identifier(name)}`));
    const written = JSON.stringify([all, logs.map(({ mock }) => mock.calls.map(String))]);
    for (const log of logs) log.mockRestore();
    expect(tables.length).toBeGreaterThan(10);
    expect(written).toContain('4242#NCL');
    for (const number of [
      '0000000000004242',
      '0000000000015151',
      '1110001',
      '2220002',
      '3330003',
    ]) {
      expect(written).not.toContain(number);
    }
    expect(db.select().from(importBatches).all()).toHaveLength(2);
  });
});

describe('an OFX file of a bank that Open Fin knows', () => {
  const file = (account: string, org = '') =>
    `<OFX><FI><ORG>${org}<FID>0</FI>${statement([['T1', '2026-03-02', '-4.75', 'A']], { account }).slice(5)}`;

  it('is recognised by its own name for the bank, or by the institution of the account', async () => {
    const other = addAccount(db, { name: 'Elsewhere', institution: 'Puffin Savings' }).id;
    const named = await upload(file('00-1', 'RBC Royal Bank'), other);
    expect(named).toMatchObject({ bank: { name: 'RBC' } });
    for (const org of ['', 'Royal Bank of Elsewhere', 'Arbca']) {
      expect(await upload(file('00-1', org), other), org).toMatchObject({
        bank: null,
        blockers: [],
      });
    }
    // Also when the account is only chosen later.
    const { id, bank, routes } = await upload(file('00-2'), null);
    expect(bank).toBeNull();
    const [route] = routes;
    const wanted = { key: route?.key, currency: 'CAD', accountId: accountId() };
    expect(openIn(await setUp(id, { routes: [wanted] }))).toEqual(['bank unproven']);
  });

  it('is asked about for each account, and not once the owner reads it in another way', async () => {
    const preview = await upload(file('00-1'));
    expect(askedOf(preview)).toEqual([['bank', '00-1', [1], 1]]);
    const mapping = { ...preview.mapping, idsUnstable: false };
    const changed = await setUp(preview.id, { mapping });
    expect(changed).toMatchObject({ blockers: [], bank: null, mappingFrom: 'owner' });
    const back = await setUp(preview.id, { mapping: preview.mapping });
    expect(openIn(back)).toEqual(['bank unproven']);
    await confirm(preview.id);
    await commit(preview.id);
    expect((await upload(file('00-1'))).blockers).toEqual([]);
    expect(openIn(await upload(file('00-2'), own['0002']))).toEqual(['bank unproven']);

    // Of a file with both, only the row of the other one is shown.
    const both = file('00-1') + file('00-2');
    const { id, routes } = await upload(both.replaceAll('</OFX><OFX>', ''), null);
    const second = { key: routes[1]?.key, currency: 'CAD', accountId: own['0002'] };
    const first = { key: routes[0]?.key, currency: 'CAD', accountId: accountId() };
    expect(askedOf(await setUp(id, { routes: [first, second] }))).toEqual([
      ['bank', '00-2', [2], 1],
    ]);
  });
});

describe('a verified profile', () => {
  const verified = csvProfiles.map((profile) => ({ ...profile, isVerified: true }));
  const { bank: byName } = detectCsv(text('rbc.csv'), today, 'cash', { profiles: verified });

  it('is one that was checked with a real file, and so far there is none', () => {
    for (const { id, isVerified } of [...csvProfiles, ...ofxProfiles]) {
      expect(isVerified, id).toBe(false);
    }
  });

  it('answers what the file leaves open, for the kinds of account it speaks for', () => {
    const [names] = lines('rbc.csv');
    const rows = ['4242,4/3/2026', '5151,4/5/2026'].map((row) => `Visa,${row},,CAFE,,-4.75,`);
    const { mapping, bank, questions } = detectCsv(
      [names, ...rows].join('\n'),
      ...[today, undefined, { profiles: verified }],
    );
    const ask = (
      kinds: Record<string, AccountKind>,
      { asked = questions, now = mapping, from = bank } = {},
    ) =>
      askAboutBank(asked, from, now, parsed, ({ accountKey }) => kinds[accountKey]).map(
        ({ about, reason, account }) => [about, reason, account?.accountKey].join(' ').trim(),
      );
    const parsed = readCsv(readTable([names, ...rows].join('\n'), ','), mapping).source.rows;
    const open = ['dateOrder unproven', 'sign unproven 4242', 'sign unproven 5151'];
    const cards = { 4242: 'credit', 5151: 'cash' } as const;
    expect(ask(cards)).toEqual([]);
    // It does not speak for loans, and the days are written alike in the whole file.
    expect(ask({ ...cards, 5151: 'loan' })).toEqual(['dateOrder unproven', 'sign unproven 5151']);
    expect(ask({}), 'the accounts are not known yet').toEqual(open);
    expect(ask(cards, { now: { ...mapping, negate: true } })).toEqual(open);
    const account = { accountKey: '4242', currency: 'CAD' };
    const others: ImportQuestion[] = [
      { about: 'sign', reason: 'contradicted', account, lines: [2], rows: 1 },
      { about: 'words', reason: 'unproven', lines: [2], rows: 1 },
    ];
    const left = ['sign contradicted 4242', 'words unproven'];
    expect(ask(cards, { asked: others })).toEqual(left);
    // One that is not verified asks about each account that has no question about all its signs.
    const unverified = bank && { ...bank, provenKinds: [] };
    expect(ask(cards, { from: unverified })).toEqual(open);
    expect(ask(cards, { from: unverified, asked: questions.slice(0, 2) })).toEqual([
      ...open.slice(0, 2),
      'bank unproven 5151',
    ]);
    expect(ask(cards, { from: unverified, asked: others })).toEqual([
      ...left,
      ...['bank unproven 4242', 'bank unproven 5151'],
    ]);
  });

  it('proves nothing for a file that was only recognised by what its rows look like', () => {
    expect(byName?.provenKinds).toEqual(['cash', 'credit']);
    const { bank } = detectCsv(text('rbc-no-names.csv'), today, 'cash', { profiles: verified });
    expect(bank).toMatchObject({ isVerified: true, provenKinds: [] });
    expect(readOfxAsBank(['RBC'])?.provenKinds).toEqual([]);
  });

  it('proves nothing for a file with days that the bank does not write', () => {
    const read = (day: string) =>
      detectCsv(
        `Date,Transaction,Description,Amount,Balance\n${day},SPEND,CAFE,-1.00,9.00\n`,
        ...[today, 'cash' as const, { profiles: verified }],
      ).bank;
    expect(read('2026-03-05')).toMatchObject({ id: 'ca.wealthsimple.csv', provenKinds: ['cash'] });
    expect(read('03/05/2026')).toMatchObject({ id: 'ca.wealthsimple.csv', provenKinds: [] });
  });
});
