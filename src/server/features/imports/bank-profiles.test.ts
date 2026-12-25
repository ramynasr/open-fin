import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { payees, transactions } from '../../../db/schema/index.ts';
import type { AccountType } from '../../../shared/accounts.ts';
import type { CsvMapping } from '../../../shared/imports.ts';
import { addAccount, testApp } from '../../lib/testing.ts';
import { csvProfiles, ofxProfiles } from './bank-profiles.ts';
import { decode } from './decode.ts';
import { detectCsv } from './detect.ts';
import { routeKey } from './keys.ts';
import { fixture, importCalls, nothing, openIn, statement } from './testing.ts';

const today = '2026-06-01';
let { app, db } = testApp();
beforeEach(() => {
  ({ app, db } = testApp());
});
const { upload, setUp, commit, confirm } = importCalls(() => ({ app, accountId: '' }));
const add = (institution: string | null, type: AccountType = 'chequing') =>
  addAccount(db, { name: `${institution} ${type}`, type, institution }).id;
const nameOf = (id: string) => `ca/${id.replace(/^ca\.|\.csv$/g, '').replaceAll('.', '-')}.csv`;
const text = (id: string) => decode(fixture(nameOf(id))).text;
const saved = () =>
  db
    .select({ date: transactions.date, amount: transactions.amount, payee: payees.name })
    .from(transactions)
    .innerJoin(payees, eq(payees.id, transactions.payeeId))
    .orderBy(transactions.date, transactions.amount)
    .all()
    .map(({ date, amount, payee }) => `${date} ${amount} ${payee}`);

const cafe = ['2026-04-03 -475 Tiny Kettle Cafe', '2026-04-03 -475 Tiny Kettle Cafe'];
const cardCafe = Array(2).fill('2026-04-04 -475 Tiny Kettle Cafe Ottawa On');
const cinema = '2026-04-09 -2350 Copper Kite Cinema Toronto On';
const grocer = '2026-04-02 -6418 Hollow Oak Grocer';

/** The files for one account, what the owner calls the bank, and the rows as they are saved. */
const files: [id: string, institution: string, type: AccountType, rows: string[]][] = [
  [
    ...(['ca.td.csv', 'TD Canada Trust', 'chequing'] as const),
    [
      '2026-04-01 184055 Payroll Acme Widgets',
      ...[grocer, ...cafe],
      '2026-04-15 -1095 Monthly Account Fee',
    ],
  ],
  [
    ...(['ca.cibc.csv', 'CIBC', 'chequing'] as const),
    [
      ...Array(2).fill('2026-04-02 -475 Point of Sale - Interac TINY KETTLE CAFE'),
      '2026-04-03 -6418 Point of Sale - Interac HOLLOW OAK GROCER',
      '2026-04-10 184055 Electronic Funds Transfer PAY ACME WIDGETS',
      '2026-04-15 -695 Branch Transaction SERVICE CHARGE',
    ],
  ],
  [
    ...(['ca.cibc.card.csv', 'CIBC', 'credit_card'] as const),
    [
      ...Array(2).fill('2026-04-04 -475 Tiny Kettle Cafe Ottawa, On'),
      '2026-04-09 -2350 Copper Kite Cinema Toronto, On',
      '2026-04-14 25000 Payment Thank You/Paiement Merci',
    ],
  ],
  [
    ...(['ca.simplii.csv', 'Simplii Financial', 'chequing'] as const),
    [
      ...[grocer, '2026-04-10 184055 Payroll Deposit Acme Widgets'],
      ...Array(2).fill('2026-04-16 -475 Tiny Kettle Cafe'),
    ],
  ],
  [
    ...(['ca.scotia.csv', 'Scotiabank', 'chequing'] as const),
    [...cafe, '2026-04-10 184055 Acme Widgets', '2026-04-16 -3140 Hollow Oak Grocer'],
  ],
  [
    ...(['ca.scotia.old-bank.csv', 'Bank of Nova Scotia', 'chequing'] as const),
    [...[grocer, ...cafe, '2026-04-10 184055 Acme Widgets'], '2026-04-15 -395 Service Charge'],
  ],
  [
    ...(['ca.scotia.old-card.csv', 'Scotiabank', 'credit_card'] as const),
    [...cardCafe, cinema, '2026-04-14 25000 Payment From'],
  ],
  [
    ...(['ca.bmo.bank.csv', 'Bank of Montreal', 'chequing'] as const),
    [grocer, ...cafe, '2026-04-10 184055 Acme Widgets'],
  ],
  [
    ...(['ca.bmo.card.csv', 'BMO', 'credit_card'] as const),
    [...cardCafe, cinema, '2026-04-14 25000 Payment Received - Thank You'],
  ],
  [
    ...(['ca.national.csv', 'Banque Nationale du Canada', 'chequing'] as const),
    [
      '2026-04-02 -6418 Épicerie Chêne Creux',
      '2026-04-10 184055 Paie Acme Widgets',
      '2026-04-15 -395 Frais Mensuels',
    ],
  ],
  [
    ...(['ca.tangerine.csv', 'Tangerine', 'chequing'] as const),
    [
      ...[grocer, ...cafe, '2026-04-10 184055 EFT Deposit from ACME WIDGETS'],
      '2026-04-30 112 Interest Paid',
    ],
  ],
  [
    ...(['ca.eq.csv', 'EQ Bank', 'savings'] as const),
    [
      '2026-04-02 -6418 Bill payment to PUFFIN HYDRO',
      '2026-04-10 184055 Direct deposit from ACME WIDGETS',
      '2026-04-30 112 Interest received',
    ],
  ],
  [
    ...(['ca.wealthsimple.csv', 'Wealthsimple', 'chequing'] as const),
    [grocer, ...cafe, '2026-04-10 184055 Direct deposit from ACME WIDGETS'],
  ],
  [
    ...(['ca.amex.csv', 'American Express', 'credit_card'] as const),
    [
      ...Array(2).fill('2026-04-04 -475 Tiny Kettle Cafe Ottawa'),
      '2026-04-09 -2350 Copper Kite Cinema Toronto',
      '2026-04-14 25000 Payment Received - Thank You',
    ],
  ],
  [
    ...(['ca.amex.old.csv', 'Amex', 'credit_card'] as const),
    [
      ...Array(2).fill('2026-04-03 -475 Tiny Kettle Cafe Ottawa'),
      '2026-04-08 -2350 Copper Kite Cinema Toronto',
      '2026-04-13 25000 Payment Received - Thank You',
    ],
  ],
  [
    ...(['ca.pcfinancial.csv', 'PC Financial', 'credit_card'] as const),
    [...cafe, '2026-04-08 -2350 Copper Kite Cinema', '2026-04-13 25000 Payment'],
  ],
  [
    ...(['ca.rogers.csv', 'Rogers Bank', 'credit_card'] as const),
    [
      ...[...cafe, '2026-04-08 -2350 Copper Kite Cinema', '2026-04-13 25000 Payment, Thank You'],
      '2026-04-16 -3140 Hollow Oak Grocer',
    ],
  ],
  [
    ...(['ca.capitalone.csv', 'Capital One Canada', 'credit_card'] as const),
    [
      ...Array(2).fill('2026-04-04 -475 Tiny Kettle Cafe'),
      '2026-04-09 -2350 Copper Kite Cinema',
      '2026-04-14 25000 Capital One Payment',
    ],
  ],
];

describe('the file of', () => {
  it('every bank is tried here or with several accounts', () => {
    const tried = [...files.map(([id]) => id), 'ca.rbc.csv', 'ca.desjardins.csv'];
    expect(tried.toSorted()).toEqual(csvProfiles.map(({ id }) => id).toSorted());
  });

  it.each(files)('%s is asked about once and then adds nothing twice', async (...one) => {
    const [id, institution, type, rows] = one;
    const account = add(institution, type);
    const bank = csvProfiles.find((profile) => profile.id === id)?.bank;
    const first = await upload(nameOf(id), account);
    expect(first).toMatchObject({ bank: { name: bank, isVerified: false } });
    // An unverified profile never goes through by itself.
    expect(openIn(first).filter((open) => /^(?:sign|bank) /.test(open))).not.toEqual([]);
    await confirm(first.id);
    expect((await commit(first.id)).counts).toEqual({ ...nothing, added: rows.length });
    expect(saved()).toEqual(rows);

    const again = await upload(nameOf(id), account);
    expect(again).toMatchObject({
      ...{ blockers: [], bank: { name: bank } },
      counts: { ...nothing, duplicate: rows.length },
    });
    // The account is known by its number. Without one, the last account is suggested, unless only
    // the account tells whose file it is.
    const { routes, blockers } = await upload(nameOf(id), null);
    const isCommon = csvProfiles.some((one) => one.id === id && one.isCommon && one.row);
    const [route] = routes;
    if (route?.key) expect([route.accountId, blockers]).toEqual([account, []]);
    else {
      expect(blockers).toContainEqual(expect.objectContaining({ about: 'account' }));
      expect([route?.accountId, route?.suggestedId]).toEqual([
        undefined,
        isCommon ? undefined : account,
      ]);
    }
    expect(saved()).toHaveLength(rows.length);
  });

  it('Desjardins has several accounts, which can share a number', async () => {
    const [chequing, savings] = [add('Desjardins'), add('Desjardins', 'savings')];
    const { id, routes } = await upload('ca/desjardins.csv', null);
    expect(routes.map(({ key, name, rows }) => [key.slice(0, 4), name, rows])).toEqual([
      ['1110', 'EOP', 4],
      ['1110', 'ET1', 2],
    ]);
    const to = [chequing, savings];
    const chosen = routes.map(({ key, currency }, index) => ({
      ...{ key, currency, accountId: to[index] },
    }));
    await confirm(id, { routes: chosen });
    expect((await commit(id)).counts).toEqual({ ...nothing, added: 6 });
    expect(saved()).toEqual([
      '2026-04-02 -6418 Achat / ÉPICERIE CHÊNE CREUX',
      ...Array(2).fill('2026-04-03 -475 Achat / CAFÉ BOUILLOIRE'),
      '2026-04-10 184055 Paie / ACME WIDGETS',
      '2026-04-16 50000 Virement entre folios',
      '2026-04-30 112 Intérêt sur épargne',
    ]);
    const again = await upload('ca/desjardins.csv', null);
    expect(again).toMatchObject({ blockers: [], counts: { ...nothing, duplicate: 6 } });
    expect(again.routes.map(({ accountId }) => accountId)).toEqual(to);
  });
});

describe('a file that several banks could have written', () => {
  const common = csvProfiles.filter(({ isCommon }) => isCommon);

  it.each(common.map(({ id }) => id))('%s is only that of a bank for its account', (id) => {
    const other = detectCsv(text(id), today, 'cash', { institutions: ['Puffin Savings'] });
    expect(other.bank).toBeNull();
    const [bank] = csvProfiles.flatMap((profile) => (profile.id === id ? profile.bank : []));
    const own = detectCsv(text(id), today, 'cash', { institutions: ['Puffin', bank ?? ''] });
    expect(own.bank).toMatchObject({ id });
    // Names tell files apart by themselves.
    expect(own.signature === other.signature).toBe(own.mapping.hasHeader);
  });

  it('is that of the bank as soon as the account is chosen', async () => {
    const account = add('TD');
    const { id, bank, routes } = await upload('ca/td.csv', null);
    expect(bank).toBeNull();
    const [route] = routes;
    const wanted = { key: route?.key, currency: route?.currency, accountId: account };
    expect(await setUp(id, { routes: [wanted] })).toMatchObject({ bank: { name: 'TD' } });
  });

  it('does not go to the account of one of them, with the signs of that one', async () => {
    const account = add('Scotiabank', 'credit_card');
    const { id } = await upload('ca/scotia-old-card.csv', account);
    await confirm(id);
    await commit(id);
    // Another bank writes what was bought without a minus.
    const file = '5/4/2026,"SHOP A",4.75\n5/9/2026,"SHOP B",23.50\n5/14/2026,"PAID",-250.00';
    const { routes, blockers } = await upload(file, null);
    expect(routes[0]).not.toHaveProperty('accountId');
    expect(blockers[0]).toMatchObject({ about: 'account', reason: 'missing' });
  });

  it.each([null, 'Puffin Credit Union'])(
    'does not go to an account of a bank that is not known either: %s',
    async (institution) => {
      const { id: account } = addAccount(db, { name: 'Mine', institution });
      // The same bytes in the layouts of a card, of CIBC and of TD.
      for (const [ours, theirs] of [
        ['SHOP,-4.75|PAID,250.00', 'SHOP,4.75|PAID,-250.00'],
        ['SHOP,4.75,|PAID,,250.00', 'SHOP,,4.75|PAID,250.00,'],
        ['SHOP,4.75,,95.25|PAID,,250.00,345.25', 'SHOP,,4.75,95.25|PAID,250.00,,345.25'],
      ] as const) {
        const file = (rows: string) =>
          rows
            .split('|')
            .map((row, i) => `2026-05-1${3 + i},${row}\n`)
            .join('');
        const { id } = await upload(file(ours), account);
        await confirm(id);
        await commit(id);
        const { routes, blockers, mappingFrom } = await upload(file(theirs), null);
        expect(routes[0], theirs).not.toHaveProperty('accountId');
        expect(blockers[0]).toMatchObject({ about: 'account', reason: 'missing' });
        expect(mappingFrom).toBe('detected');
        // Its own files are still read the way it was agreed on, once it is chosen.
        expect(await upload(file(ours), account)).toMatchObject({
          ...{ mappingFrom: 'profile', blockers: [] },
        });
      }
    },
  );

  it('goes by the number of an account when the owner said where that is', async () => {
    const { id: account } = addAccount(db, { name: 'Mine' });
    const file = (key: string, name: string) =>
      `${key},2026-05-13,${name},-4.75\n${key},2026-05-14,PAID,250.00\n`;
    const { id, mapping } = await upload(file('00000-1110001', 'SHOP'), account);
    await setUp(id, {
      mapping: { ...mapping, accountKey: [0], checkNumber: null } as CsvMapping,
    });
    await confirm(id);
    await commit(id);
    const own = await upload(file('00000-1110001', 'CAFE'), null);
    expect([own.routes[0]?.accountId, own.blockers]).toEqual([account, []]);
    const other = await upload(file('00000-2220002', 'CAFE'), null);
    expect(other.routes[0]).not.toHaveProperty('accountId');
    expect(other.blockers[0]).toMatchObject({ about: 'account', reason: 'missing' });
  });

  it('needs the account to be chosen when two could have had it', async () => {
    for (const account of [add('TD'), add('TD', 'savings')]) {
      const { id } = await upload('ca/td.csv', account);
      await confirm(id);
      await commit(id);
    }
    const { routes, blockers } = await upload('ca/td.csv', null);
    expect(routes[0]).not.toHaveProperty('accountId');
    expect(blockers[0]).toMatchObject({ about: 'account' });
  });

  it('is nobody’s when it fits two banks that are both sure', () => {
    const twice = csvProfiles.flatMap((profile) =>
      profile.id === 'ca.eq.csv' ? [profile, { ...profile, id: 'other', names: /^other$/ }] : [],
    );
    const read = (institutions: string[]) =>
      detectCsv(text('ca.eq.csv'), today, 'cash', { institutions, profiles: twice }).bank?.id;
    expect([read([]), read(['Other']), read(['EQ Bank'])]).toEqual([
      undefined,
      'other',
      'ca.eq.csv',
    ]);
  });
});

describe('a built-in profile', () => {
  it('names each bank the way its account holders do, and no other', () => {
    const names = [
      ...['RBC Royal Bank', 'TD Canada Trust', 'CIBC', 'Simplii Financial', 'Banque Scotia'],
      ...['BMO Banque de Montréal', 'Banque Nationale', 'Caisse Desjardins du Lac', 'Tangerine'],
      ...['EQ Bank', 'Wealthsimple', 'American Express', "President's Choice Financial"],
      ...['Rogers Bank', 'Capital One', 'First National Bank of Elsewhere', 'Boreal Credit Union'],
    ];
    const banksOf = (name: string) => [
      ...new Set(
        [...csvProfiles, ...ofxProfiles].flatMap((profile) =>
          profile.names.test(name.normalize('NFD').replaceAll(/\p{M}/gu, '').toLowerCase())
            ? profile.bank
            : [],
        ),
      ),
    ];
    expect(names.map((name) => banksOf(name).join())).toEqual([
      ...['RBC', 'TD', 'CIBC', 'Simplii', 'Scotiabank', 'BMO', 'National Bank', 'Desjardins'],
      ...['Tangerine', 'EQ Bank', 'Wealthsimple', 'American Express', 'PC Financial'],
      ...['Rogers Bank', 'Capital One', '', ''],
    ]);
  });

  it('gives way to the words of a file whose amounts have no signs', () => {
    const file = text('ca.scotia.csv').replaceAll(',-', ',');
    const { bank, mapping } = detectCsv(file, today, 'cash');
    expect(bank).toMatchObject({ id: 'ca.scotia.csv', mapping });
    expect(mapping.amount).toMatchObject({ kind: 'typed', out: ['Debit'], in: ['Credit'] });
    // One way alone says nothing about the other.
    for (const word of ['DEBIT', 'CREDIT']) {
      const rest = text('ca.bmo.bank.csv')
        .replaceAll(',-', ',')
        .split('\n')
        .filter((line) => !line.includes(word));
      const { bank, mapping } = detectCsv(rest.join('\n'), today, 'cash');
      expect([bank?.id, mapping.amount?.kind], word).toEqual(['ca.bmo.bank.csv', 'signed']);
    }
  });

  it('finds its columns in any order where a file can have others', () => {
    const turned = text('ca.rogers.csv')
      .trimEnd()
      .replace('"PAYMENT, THANK YOU"', 'PAYMENT')
      .split('\n')
      .map((line) => line.split(',').toReversed().join(','));
    expect(detectCsv(turned.join('\n'), today, 'credit')).toMatchObject({
      bank: { id: 'ca.rogers.csv' },
      mapping: { date: 12, externalId: 10, status: 8, payee: [5], amount: { column: 2 } },
    });
    // With one of them missing, or there twice, it is another file.
    for (const [from, to] of [
      ['Merchant Name', 'Shop'],
      ['Rewards', 'Amount'],
    ] as const) {
      const other = text('ca.rogers.csv').replace(from, to);
      expect(detectCsv(other, today, 'credit').bank, to).toBeNull();
    }
  });

  it('never takes the number of a bank card for that of an account', async () => {
    const { routes } = await upload('ca/bmo-bank.csv', add('BMO'));
    expect(routes.map(({ key }) => key)).toEqual(['']);
  });

  it('shows and keeps no whole number that a file has in quotes', async () => {
    const card = '9000005780879999';
    const file = text('ca.bmo.bank.csv').replaceAll('0000000000009999', card);
    const preview = await upload(file, add('BMO'));
    expect(preview.columns[0]?.samples).toEqual([routeKey(card)]);
    // Also when the owner takes the column for something else.
    const mapping = { ...preview.mapping, memo: [0] };
    const next = await setUp(preview.id, { mapping });
    await confirm(preview.id);
    await commit(preview.id);
    const written = JSON.stringify([preview, next, db.select().from(transactions).all()]);
    expect(written).not.toContain(card);
  });

  it('knows a card by its number with and without quotes', async () => {
    const { routes } = await upload('ca/bmo-card.csv', add('BMO', 'credit_card'));
    expect(routes.map(({ key }) => key)).toEqual([routeKey('0000000000004242')]);
  });

  it('keeps both of two rows that share an id where a bank repeats them', async () => {
    const file = statement([
      ['T1', '2026-03-02', '-4.75', 'CAFE'],
      ['T1', '2026-03-03', '-9.50', 'DELI'],
    ]);
    const { id, mapping } = await upload(file, add('Tangerine'));
    expect(mapping).toMatchObject({ idsUnstable: true, memoAsPayee: false });
    await confirm(id);
    expect((await commit(id)).counts).toEqual({ ...nothing, added: 2 });
  });

  it('asks about the signs of an OFX file that is known to turn them round', async () => {
    const file = statement([['T1', '2026-03-02', '-4.75', 'CAFE']]);
    expect(openIn(await upload(file, add('PC Financial', 'credit_card')))).toEqual([
      'bank unproven',
    ]);
    const typed = file.replace('<DTPOSTED>', '<TRNTYPE>CREDIT<DTPOSTED>');
    expect(openIn(await upload(typed, add('PC Financial', 'credit_card')))).toContain(
      'sign contradicted',
    );
  });
});
