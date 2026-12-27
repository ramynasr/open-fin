import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { accounts, importBatches, importProfiles } from '../../../db/schema/index.ts';
import type { ImportPreview, ImportProfile } from '../../../shared/imports.ts';
import { addAccount, testApp } from '../../lib/testing.ts';
import { createFromSource } from './service.ts';
import { importCalls, negates, openIn, statement } from './testing.ts';

let { app, db } = testApp();
let accountId: string;
let other: string;
beforeEach(() => {
  ({ app, db } = testApp());
  accountId = addAccount(db, { name: 'Everyday' }).id;
  other = addAccount(db, { name: 'Other' }).id;
});
const { call, upload, commit, undo, confirm, refused, setUp, seen, decide } = importCalls(() => ({
  app,
  accountId,
}));

const header = 'Date,Description,Amount\n';
const file = (month: number) => `${header}2026-0${month}-02,SHOP,12.00\n2026-0${month}-09,CAFE,3\n`;
const profiles = async () =>
  (await call<{ items: ImportProfile[] }>('GET', '/profiles')).items.map(({ name, mapping }) => [
    name,
    negates(mapping),
  ]);
/** Imports a file read as told, and agrees to it. */
const save = async (text: string, negate: boolean, profileName?: string) => {
  const { id, mapping } = await upload(text);
  await confirm(id, { mapping: { ...mapping, negate } });
  await commit(id, profileName ? { profileName } : {});
  return id;
};
const signsOf = ({ blockers }: Pick<ImportPreview, 'blockers'>) =>
  blockers.flatMap(({ about, reason, account, lines }) =>
    about === 'sign' ? [[account?.accountKey, reason, lines]] : [],
  );

const accountsOf = (preview: Parameters<typeof signsOf>[0]) => signsOf(preview).map(([key]) => key);

describe('what an import taught', () => {
  it('goes when it is undone, so a wrong reading does not come back', async () => {
    const wrong = await save(file(1), true);
    expect(await upload(file(2))).toMatchObject({ mappingFrom: 'profile', blockers: [] });
    await undo(wrong);
    expect(await profiles()).toEqual([]);
    const next = await upload(file(2));
    expect(next).toMatchObject({ mappingFrom: 'detected', mapping: { negate: false } });
    expect(openIn(next)).toEqual(['sign unproven']);
  });

  it('is what the imports in place say, in whatever order the others are undone', async () => {
    const wrong = await save(file(1), true);
    const right = await save(file(2), false, 'Mine');
    await undo(wrong);
    expect(await profiles(), 'the later one named it').toEqual([['Mine', false]]);
    expect(await upload(file(3))).toMatchObject({ mappingFrom: 'profile', blockers: [] });
    await undo(right);
    expect(await profiles()).toEqual([]);
    expect(openIn(await upload(file(3)))).toEqual(['sign unproven']);
  });

  it('keeps the name and the answers of the first when the second is undone', async () => {
    await save(file(1), true, 'Mine');
    const wrong = await save(file(2), false);
    expect(await profiles()).toEqual([['Mine', false]]);
    await undo(wrong);
    expect(await profiles()).toEqual([['Mine', true]]);
    expect(await upload(file(3))).toMatchObject({ mapping: { negate: true }, blockers: [] });
  });

  it('is not what an earlier one had taught, which can be undone', async () => {
    const first = await save(file(1), true);
    const { id, blockers } = await upload(file(2));
    expect(blockers).toEqual([]);
    await commit(id, { profileName: 'Mine' });
    await undo(first);
    const next = await upload(file(3));
    expect(next).toMatchObject({ mappingFrom: 'profile', profileName: 'Mine' });
    expect(openIn(next)).toEqual(['sign unproven']);
  });

  it('does not come back when the owner has thrown the profile away', async () => {
    const first = await save(file(1), true);
    const second = await save(file(2), true);
    await call('DELETE', `/profiles/${db.select().from(importProfiles).get()?.id}`, undefined, 204);
    await undo(second);
    await undo(first);
    expect(await profiles()).toEqual([]);
  });
});

it('asks about the signs once more when the amounts name their currency, and remembers that', async () => {
  const marked = (month: number) =>
    file(month).replace('12.00', 'C$12.00').replace(',3\n', ',C$3\n');
  await save(file(1), true);
  const first = await upload(marked(2));
  expect(first).toMatchObject({ mappingFrom: 'profile', mapping: { negate: true } });
  expect(signsOf(first)).toHaveLength(1);
  await confirm(first.id);
  await commit(first.id);
  expect(await upload(marked(3))).toMatchObject({ mapping: { negate: true }, blockers: [] });
  // What was said about files without one stays too.
  expect(await upload(file(4))).toMatchObject({ mapping: { negate: true }, blockers: [] });
});

describe('the sign in a file of several accounts', () => {
  const rows = (month: number) =>
    [
      'Date,Account,Description,Debit,Credit,Balance',
      `2026-0${month}-02,A-1,PAY,,50.00,150.00`,
      `2026-0${month}-03,A-1,SHOP,20.00,,130.00`,
      `2026-0${month}-04,A-1,PAY,,5.00,135.00`,
      `2026-0${month}-05,B-2,SHOP,7.00,,`,
      `2026-0${month}-06,B-2,CAFE,8.00,,`,
      '',
    ].join('\n');
  const routes = () => [
    { key: 'A-1', currency: null, accountId },
    { key: 'B-2', currency: null, accountId: other },
  ];
  const sign = { about: 'sign', reason: 'unproven' };
  const [first, second] = ['A-1', 'B-2'].map((accountKey) => ({ accountKey, currency: null }));

  it('is asked for each on its own, and proof for one covers no other', async () => {
    const { id } = await upload(rows(1), null);
    expect(signsOf(await setUp(id, { routes: routes() }))).toEqual([['B-2', 'unproven', [5]]]);
    // An answer about another account settles nothing.
    const early = await setUp(id, { answers: [{ ...sign, account: first }] });
    expect(signsOf(early)).toHaveLength(1);
    const done = await setUp(id, { answers: [{ ...sign, account: second }] });
    expect(done.blockers).toEqual([]);
    await commit(id);

    // Both are settled for the next file: one was proven, and the owner answered for the other.
    const next = await upload(rows(2), null);
    expect(next.routes.map((route) => route.accountId)).toEqual([accountId, other]);
    expect(next).toMatchObject({ mappingFrom: 'profile', blockers: [] });
    // Not for an account that takes the place of one.
    const third = addAccount(db, { name: 'Third' }).id;
    const [mine, theirs] = routes();
    const moved = await setUp(next.id, { routes: [mine, { ...theirs, accountId: third }] });
    expect(signsOf(moved)).toEqual([['B-2', 'unproven', [5]]]);
  });

  it('is asked for each number in the file, also when two go to one account', async () => {
    const { id } = await upload(rows(1).replaceAll(/,1[35][05].00$/gm, ','), null);
    const both = routes().map((route) => ({ ...route, accountId }));
    expect(accountsOf(await setUp(id, { routes: both }))).toEqual(['A-1', 'B-2']);
    const answered = await setUp(id, { answers: [{ ...sign, account: first }] });
    expect(accountsOf(answered)).toEqual(['B-2']);
  });

  it('is asked again when the account has become a card since', async () => {
    await save(file(1), false);
    expect((await upload(file(2))).blockers).toEqual([]);
    db.update(accounts).set({ type: 'credit_card' }).where(eq(accounts.id, accountId)).run();
    expect(openIn(await upload(file(3)))).toEqual(['sign unproven']);
  });

  it('is known from every import before, not only from the last', async () => {
    const third = addAccount(db, { name: 'Third' }).id;
    const two = (month: number) =>
      rows(month)
        .replaceAll('A-1', 'C-3')
        .replaceAll(/,1[35][05].00$/gm, ',');
    const { id } = await upload(rows(1), null);
    await setUp(id, { routes: routes(), answers: [{ ...sign, account: second }] });
    await commit(id);
    const later = await upload(two(2), null);
    const [, theirs] = routes();
    const asked = await setUp(later.id, {
      routes: [{ key: 'C-3', currency: null, accountId: third }, theirs],
    });
    expect(accountsOf(asked)).toEqual(['C-3']);
    const account = { accountKey: 'C-3', currency: null };
    await setUp(later.id, { answers: [{ ...sign, account }] });
    await commit(later.id);
    expect(await upload(two(3), null)).toMatchObject({ mappingFrom: 'profile', blockers: [] });
  });

  it('is asked again when a card stands where a bank account stood', async () => {
    db.update(accounts).set({ type: 'credit_card' }).where(eq(accounts.id, accountId)).run();
    const { id } = await upload(rows(1), null);
    const asked = await setUp(id, { routes: routes() });
    expect(signsOf(asked)).toEqual([
      ['A-1', 'unproven', [2, 3]],
      ['B-2', 'unproven', [5]],
    ]);
  });
});

it('keeps no answer while a question it depends on is open', async () => {
  const { id } = await upload(`${header}01/02/2026,SHOP,12.00\n03/04/2026,CAFE,3.00\n`);
  const sign = { about: 'sign', reason: 'unproven', account: { accountKey: '', currency: null } };
  expect(openIn(await setUp(id, { answers: [sign] }))).toEqual([
    ...['dateOrder unproven', 'sign unproven'],
  ]);
  const order = { about: 'dateOrder', reason: 'unproven' };
  expect(openIn(await setUp(id, { answers: [order] })), 'not settled in advance').toEqual([
    'sign unproven',
  ]);
});

describe('an answer that goes against the balance', () => {
  const balance = (month: number, rows: string[]) =>
    `Date,Description,Amount,Balance\n${rows.map((row) => `2026-0${month}-${row}\n`).join('')}`;
  const opposed = (month: number) =>
    balance(month, ['02,PAY,-50.00,150.00', '03,SHOP,20.00,130.00', '04,CAFE,5.00,125.00']);
  const upwards = (month: number) =>
    balance(month, ['02,PAY,50.00,150.00', '03,SHOP,-20.00,130.00', '04,CAFE,-5.00,125.00']);
  const without = (month: number) => balance(month, ['02,SHOP,20.00,', '03,CAFE,5.00,']);

  it('is for that file only, and does not settle anything for the next', async () => {
    const { id, ...preview } = await upload(opposed(1));
    // The detected reading follows the balance. The owner insists on the other one.
    const negate = !negates(preview.mapping);
    const insisted = await setUp(id, { mapping: { ...preview.mapping, negate } });
    expect(openIn(insisted)).toEqual(['sign contradicted']);
    await commit(id);
    for (const text of [opposed(2), without(2)]) {
      expect(signsOf(await upload(text)), text).toHaveLength(1);
    }
    expect(openIn(await upload(opposed(2)))).toEqual(['sign contradicted']);
  });

  it('is not given by one that only went against the words', async () => {
    const rows = (month: number, balances: string[]) =>
      `Date,Description,Type,Amount,Balance\n${balances
        .map(
          (left, at) =>
            `2026-0${month}-0${at + 2},SHOP,${at % 2 ? 'Debit' : 'Credit'},10.00,${left}\n`,
        )
        .join('')}`;
    const { id, mapping } = await upload(rows(1, ['', '', '', '']));
    const signed = { ...mapping, amount: { kind: 'signed', column: 3 }, negate: false };
    expect(openIn(await setUp(id, { mapping: signed }))).toEqual(['sign contradicted']);
    await confirm(id);
    await commit(id);
    expect((await upload(rows(2, ['', '', '', '']))).blockers).toEqual([]);
    const opposing = await upload(rows(3, ['90.00', '80.00', '70.00', '60.00']));
    expect(openIn(opposing)).toEqual(['sign contradicted']);
  });

  it('does not come from a file that proves the usual way', async () => {
    await save(upwards(1), false);
    expect(openIn(await upload(opposed(2)))).toEqual(['sign contradicted']);
    expect(openIn(await upload(without(2)))).toEqual([]);
  });
});

describe('an OFX file whose signs are turned around', () => {
  const two = `${statement([['A', '2026-03-03', '5.00', 'SHOP']], { account: '00-1' })}`.replace(
    '</OFX>',
    `${statement([['B', '2026-03-04', '7.00', 'CAFE']], { account: '00-2' }).replace(/^<OFX>/, '')}`,
  );
  const routes = (second: string) => [
    { key: '00-1', currency: 'CAD', accountId },
    { key: '00-2', currency: 'CAD', accountId: second },
  ];
  const turned = { format: 'ofx', negate: true, idsUnstable: false, memoAsPayee: false };
  const sign = (accountKey: string) => ({
    ...{ about: 'sign', reason: 'unproven', account: { accountKey, currency: 'CAD' } },
  });

  it('is asked about for each account, also one that is chosen afterwards', async () => {
    const { id } = await upload(two, null);
    expect((await setUp(id, { routes: routes(other) })).blockers).toEqual([]);
    const asked = await setUp(id, { mapping: turned });
    expect(accountsOf(asked)).toEqual(['00-1', '00-2']);
    expect(accountsOf(await setUp(id, { answers: [sign('00-1')] }))).toEqual(['00-2']);
    expect((await setUp(id, { answers: [sign('00-2')] })).blockers).toEqual([]);
    const third = addAccount(db, { name: 'Third' }).id;
    expect(accountsOf(await setUp(id, { routes: routes(third) }))).toEqual(['00-2']);
  });

  it('is asked about again when the types of the rows contradict both readings', async () => {
    const rows = statement([
      ['A', '2026-03-03', '-5.00', 'SHOP'],
      ['B', '2026-03-04', '7.00', 'CAFE'],
    ]).replaceAll('<DTPOSTED>', '<TRNTYPE>DEBIT<DTPOSTED>');
    const { id } = await upload(rows);
    const against = { ...sign('00-1'), reason: 'contradicted' };
    expect((await setUp(id, { answers: [against] })).blockers).toEqual([]);
    expect(openIn(await setUp(id, { mapping: turned }))).toEqual(['sign contradicted']);
  });

  it('is settled for the accounts that were answered for, and no others', async () => {
    const one = (id: string, account: string) =>
      statement([[id, '2026-03-03', '5.00', 'SHOP']], { account });
    const { id } = await upload(one('A', '00-1'));
    await confirm(id, { mapping: turned });
    await commit(id, { profileName: 'Turned' });
    const next = await upload(one('B', '00-1'));
    expect(next).toMatchObject({ mapping: { negate: true }, blockers: [] });
    const elsewhere = { key: '00-1', currency: 'CAD', accountId: other };
    const moved = await setUp(next.id, { mapping: turned, routes: [elsewhere] });
    expect(signsOf(moved)).toHaveLength(negates(moved.mapping) ? 1 : 0);
    const kept = await setUp(next.id, { mapping: turned });
    expect(signsOf(kept)).toHaveLength(1);
  });
});

describe('a change to a preview', () => {
  it('is refused, and changes nothing, when the owner saw something else', async () => {
    const { id, plan, mapping } = await upload(file(1));
    const stored = () => db.select().from(importBatches).get();
    await setUp(id, { mapping: { ...mapping, negate: true } });
    const before = stored();
    const sign = { about: 'sign', reason: 'unproven', account: { accountKey: '', currency: null } };
    const skip = { action: 'skip', rows: { except: [] } };
    for (const [method, path, change] of [
      ['PUT', 'setup', { answers: [sign] }],
      ['PATCH', 'rows', skip],
    ] as const) {
      const late = await refused(method, `/${id}/${path}`, { expect: plan, ...change }, 409);
      expect(late, path).toMatchObject({
        ...{ code: 'preview_changed', details: { id, mapping: { negate: true } } },
      });
      await call(method, `/${id}/${path}`, change, 400);
    }
    expect(stored()).toEqual(before);
    await call('PUT', `/${id}/setup`, await seen(id, { answers: [sign] }));
    expect(await decide(id, { action: 'skip', rows: { except: [] } })).toMatchObject({
      counts: { skipped: 2 },
    });
  });

  it('is refused when an account has become a card, for which it was not meant', async () => {
    const { id, plan } = await upload(file(1));
    db.update(accounts).set({ type: 'credit_card' }).where(eq(accounts.id, accountId)).run();
    const answers = [
      { about: 'sign', reason: 'unproven', account: { accountKey: '', currency: null } },
    ];
    const late = await refused('PUT', `/${id}/setup`, { expect: plan, answers }, 409);
    expect(late.code).toBe('preview_changed');
  });
});

it('asks for another account when the one chosen has another currency by now', async () => {
  const ofx = statement([['A', '2026-03-03', '-5.00', 'SHOP']], { balance: '95.00' });
  const { id, plan, counts } = await upload(ofx);
  expect(counts).toMatchObject({ added: 1 });
  db.update(accounts).set({ currency: 'USD' }).where(eq(accounts.id, accountId)).run();
  const now = await call<ImportPreview>('GET', `/${id}`);
  expect(now).toMatchObject({ counts: { added: 0 }, balances: [], accountIds: [] });
  expect(openIn(now)).toEqual(['account missing']);
  expect((await refused('POST', `/${id}/commit`, { expect: plan }, 409)).code).toBe(
    'preview_changed',
  );
  expect((await refused('POST', `/${id}/commit`, { expect: now.plan })).code).toBe('no_account');
  const dollars = [{ key: '00-1', currency: 'CAD', accountId }];
  expect((await refused('PUT', `/${id}/setup`, { routes: dollars })).code).toBe('other_currency');
  const chosen = await setUp(id, { routes: [{ ...dollars[0], accountId: other }] });
  expect(chosen).toMatchObject({ counts: { added: 1 }, blockers: [] });
});

it('keeps the rows of a sync when someone tries to read them another way', async () => {
  const row = {
    ...{ line: 1, accountKey: 'K', currency: 'CAD', date: '2026-03-10', amount: -1000 },
    ...{ pending: false, description: 'SHOP', name: 'SHOP', externalId: 'S1', checkNumber: null },
    ...{ category: null, tags: [], notes: null },
  };
  const parsed = {
    ...{ rows: [row], balances: [], periods: [], linesLeftOut: 0 },
    ...{ hasInvestments: false, balanceDisagrees: false },
  };
  const routes = [{ key: 'K', name: null, currency: 'CAD', rows: 0, accountId }];
  const id = await createFromSource(db, parsed, { source: 'sync', idSource: 'demo', routes });
  const elsewhere = { routes: [{ key: 'K', currency: 'CAD', accountId: other }] };
  expect((await refused('PUT', `/${id}/setup`, elsewhere)).code).toBe('no_file');
  expect(await call('GET', `/${id}`)).toMatchObject({
    counts: { added: 1 },
    accountIds: [accountId],
  });
});

it('takes a file with more columns of text than a mapping can name', async () => {
  const names = Array.from({ length: 14 }, (_, index) => `Memo ${index}`);
  const cells = names.map((name) => `about ${name}`);
  const wide = [
    ['Date', 'Description', ...names, 'Amount'],
    ['2026-01-02', 'SHOP', ...cells, '-5.00'],
    ['2026-01-03', 'CAFE', ...cells, '-6.00'],
  ];
  const { id, mapping } = await upload(`${wide.map((line) => line.join()).join('\n')}\n`);
  expect(mapping).toMatchObject({ format: 'csv' });
  expect((await confirm(id, { mapping })).blockers).toEqual([]);
  expect((await commit(id)).counts).toMatchObject({ added: 2 });
});
