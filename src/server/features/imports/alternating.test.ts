import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { transactions } from '../../../db/schema/index.ts';
import type { ImportBatch, ImportPreview } from '../../../shared/imports.ts';
import { addAccount, testApp } from '../../lib/testing.ts';
import { readCsv, readTable } from './csv.ts';
import { scanFolder } from './folder.ts';
import { importCalls, negates, simpleMapping } from './testing.ts';

/* What is asked about the signs when rows of two accounts stand between each other. */

let { app, db } = testApp();
let cad: string;
let usd: string;
beforeEach(() => {
  ({ app, db } = testApp());
  cad = addAccount(db, { name: 'Everyday' }).id;
  usd = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
});
const { call, upload, commit, setUp, refused, rowsOf } = importCalls(() => ({
  app,
  accountId: cad,
}));

type Line = [mark: string, amount: number, balance: number];
/** An account that its amounts move, from what it held before them. */
const run = (mark: string, start: number, amounts: number[]): Line[] => {
  let left = start;
  return amounts.map((amount) => {
    left += amount;
    return [mark, amount, left];
  });
};
const canadian = (start = 500) => run('C$', start, [-5, -12.5, 100, -7.25]);
const american = (start = 900) => run('US$', start, [-7, -21, 50, -1.5]);
const inTurn = (one: Line[], other: Line[]) =>
  one.flatMap((line, i) => [line, ...other.slice(i, i + 1)]);

interface Layout {
  /** Whether money out is written without a minus, and money in with one. */
  isTurned?: boolean;
  month?: number;
  number?: string;
  dayOf?: (row: number) => number;
}
const file = (
  lines: Line[],
  { isTurned = false, month = 1, number, dayOf = (row) => row + 1 }: Layout = {},
) =>
  [
    `Date,Description,Amount,Balance${number ? ',Account number' : ''}`,
    ...lines.map(([mark, amount, balance], row) => {
      const day = `2026-0${month}-${`${dayOf(row)}`.padStart(2, '0')}`;
      const sign = amount < 0 === isTurned ? '' : '-';
      const cells = [
        day,
        'SHOP',
        `${sign}${mark}${Math.abs(amount).toFixed(2)}`,
        `${mark}${balance.toFixed(2)}`,
      ];
      return [...cells, ...(number ? [number] : [])].join();
    }),
    '',
  ].join('\n');

/** Sends the rows in US dollars to an account, or nowhere, and all others to another. */
const route = ({ id, routes }: ImportPreview, dollars: string | null = usd, others = cad) =>
  setUp(id, {
    routes: routes.map(({ key, currency }) => ({
      ...{ key, currency },
      accountId: currency === 'USD' ? dollars : others,
    })),
  });
const signsIn = ({ blockers }: ImportPreview) =>
  blockers.map(({ about, reason, account, rows }) => [
    `${about} ${reason}`,
    account?.currency ?? null,
    rows,
  ]);
/** Saves a file whose signs are as they should be, and agrees to all that is asked. */
const saveRight = async (text: string) => {
  const { id } = await route(await upload(text));
  return commit(id);
};
/** Tries to save it as it is, without an answer to what is asked. */
const saveAsIs = async ({ id, plan }: ImportPreview) =>
  (await refused('POST', `/${id}/commit`, { expect: plan })).code;
const amountsIn = (id: string) =>
  db
    .select()
    .from(transactions)
    .where(eq(transactions.accountId, id))
    .orderBy(asc(transactions.date))
    .all()
    .map(({ amount }) => amount);

const faulty = (layout: Layout = {}) =>
  file(inTurn(canadian(550), american(950)), { isTurned: true, month: 3, ...layout });
const bothAgainst = [
  ['sign contradicted', 'CAD', 4],
  ['sign contradicted', 'USD', 4],
];

describe('a file of two accounts in turn that writes money out without a minus', () => {
  it('is asked about as one that goes against its balances', async () => {
    const preview = await route(await upload(faulty()));
    expect(signsIn(preview)).toEqual(bothAgainst);
    // The question is all that changes: nothing turns the signs round by itself.
    expect(negates(preview.mapping)).toBe(false);
    expect(preview.balances).toEqual([]);
    expect(await saveAsIs(preview)).toBe('open_questions');
  });

  it('is asked about also after a file of each account with the usual signs', async () => {
    await saveRight(file(canadian(), { month: 1 }));
    await saveRight(file(american(), { month: 2 }));
    const preview = await route(await upload(faulty()));
    expect(preview.mappingFrom).toBe('profile');
    expect(signsIn(preview)).toEqual(bothAgainst);
    expect(await saveAsIs(preview)).toBe('open_questions');

    // Once the owner says that it went the other way, nothing goes against that.
    const turned = await setUp(preview.id, { mapping: { ...preview.mapping, negate: true } });
    expect(signsIn(turned)).toEqual([
      ['sign unproven', 'CAD', 4],
      ['sign unproven', 'USD', 4],
    ]);
    await commit(preview.id);
    expect(amountsIn(cad).slice(4)).toEqual([-500, -1250, 10_000, -725]);
    expect(amountsIn(usd).slice(4)).toEqual([-700, -2100, 5000, -150]);
  });

  it('is asked about also after a file of both with the usual signs', async () => {
    const number = '1234567';
    await saveRight(file(inTurn(canadian(), american()), { number }));
    const preview = await upload(faulty({ number }), null);
    expect(preview.routes.map(({ accountId }) => accountId)).toEqual([cad, usd]);
    expect(signsIn(preview)).toEqual(bothAgainst);
    expect(await saveAsIs(preview)).toBe('open_questions');
  });

  it('is asked about also when the rows of the other account are left out', async () => {
    await saveRight(file(canadian(), { month: 1 }));
    const preview = await route(await upload(faulty()), null);
    expect(signsIn(preview)).toEqual([['sign contradicted', 'CAD', 4]]);
    expect(await saveAsIs(preview)).toBe('open_questions');
  });

  it('is not saved by the watched folder, which saves one with the usual signs', async () => {
    const number = '1234567';
    await saveRight(file(inTurn(canadian(), american()), { number }));
    const path = mkdtempSync(join(tmpdir(), 'openfin-alternating-'));
    onTestFinished(() => rmSync(path, { recursive: true, force: true }));
    await call('PUT', '/folder', { path, autoSave: true, moveDone: false });
    const usual = file(inTurn(canadian(600), american(700)), { number, month: 2 });
    writeFileSync(join(path, 'usual.csv'), usual);
    writeFileSync(join(path, 'turned.csv'), faulty({ number }));
    for (const now of [1_800_000_000_000, 1_800_000_005_000]) await scanFolder(db, now);
    const { items } = await call<{ items: ImportBatch[] }>('GET', '');
    const found = items.map(({ fileName, status }) => [fileName, status]);
    expect(found).toContainEqual(['usual.csv', 'committed']);
    expect(found).toContainEqual(['turned.csv', 'preview']);
    expect([amountsIn(cad).length, amountsIn(usd).length]).toEqual([8, 8]);
  });
});

describe('the balances of one account alone', () => {
  const unproven = (rows: number) => [
    ['sign unproven', 'CAD', rows],
    ['sign unproven', 'USD', rows],
  ];

  it('prove nothing when they go up with money in', async () => {
    const usual = (month: number) => file(inTurn(canadian(), american()), { month });
    const preview = await route(await upload(usual(1)));
    expect(signsIn(preview)).toEqual(unproven(4));
    await commit(preview.id);
    // The answers settle the next one.
    expect(signsIn(await route(await upload(usual(2))))).toEqual([]);
  });

  it('say nothing after a single movement', async () => {
    // One balance for both, which a single step in each can fit either way.
    const lines: Line[] = [
      ['C$', -15, 985],
      ['US$', -10, 975],
      ['C$', 5, 980],
    ];
    const preview = await route(await upload(file(lines)));
    expect(signsIn(preview)).toEqual([
      ['sign unproven', 'CAD', 2],
      ['sign unproven', 'USD', 1],
    ]);
  });

  it('say nothing when they can be those before each row', async () => {
    const opening = (mark: string, start: number, amounts: number[]) =>
      run(mark, start, amounts).map(([, amount, left]): Line => [mark, amount, left - amount]);
    // Out and in again: with a balance from before each row, it seems to go down with money in.
    const amounts = [-5, 5, -5, 5];
    const lines = inTurn(opening('C$', 50, amounts), opening('US$', 950, amounts));
    expect(signsIn(await route(await upload(file(lines))))).toEqual(unproven(4));
    const isOneDay = { dayOf: () => 5 };
    const others = inTurn(opening('C$', 500, [-5, 5, -5]), opening('US$', 900, [-7, 7, -7]));
    expect(signsIn(await route(await upload(file(others, isOneDay))))).toEqual(unproven(3));
  });

  it('say nothing about a card, whose balance can be what is owed', async () => {
    const card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
    const dollarCard = addAccount(db, {
      ...{ name: 'Dollar card', type: 'credit_card', currency: 'USD' },
    }).id;
    // What is owed goes up with each purchase, which has a minus.
    const owed = (mark: string, purchases: number[]) =>
      run(mark, 500, purchases).map(([, size, left]): Line => [mark, -size, left]);
    const text = file(inTurn(owed('C$', [5, 12.5, -100, 7.25]), owed('US$', [7, 21, -50, 1.5])));
    // In accounts that hold money, the same file goes against its balances.
    expect(signsIn(await route(await upload(text)))).toEqual(bothAgainst);
    const preview = await route(await upload(text, card), dollarCard, card);
    expect(signsIn(preview)).toEqual(unproven(4));
  });

  it('are only looked at where rows of another account stand between them', () => {
    const accountsOf = (lines: Line[]) =>
      readCsv(
        readTable(file(lines, { isTurned: true }), ','),
        simpleMapping({ balance: 3 }),
        [],
        () => (account) => ({ ...account, accountId: account.currency ?? '' }),
      ).accounts.map(({ currency, isAgainst }) => [currency, isAgainst]);
    expect(accountsOf(inTurn(canadian(), american()))).toEqual([
      ['CAD', true],
      ['USD', true],
    ]);
    // Without any, `run` says it already.
    expect(accountsOf(canadian())).toEqual([['CAD', undefined]]);
  });
});

describe('a file whose signs are right, though its balances can seem to say otherwise', () => {
  type Asked = [question: string, currency: string | null, rows: number][];
  const shared = (rows: number): Asked => [['sign contradicted', null, rows]];

  // Each row is a day, an amount and a balance. All but the first are of one account.
  it.each<[string, string, { asked: Asked; left?: number[] }]>([
    [
      'balances from before each row, with all rows of an account on one day',
      `05,-C$5.00,C$500.00 05,-C$12.50,C$495.00 05,-C$7.25,C$482.50 05,C$100.00,C$475.25
       05,-US$7.00,US$900.00 05,-US$21.00,US$893.00 05,US$50.00,US$872.00`,
      {
        asked: [
          ['sign contradicted', 'CAD', 4],
          ['sign contradicted', 'USD', 3],
        ],
        left: [-50_000, -90_000],
      },
    ],
    [
      'one movement in each currency',
      '03,-C$15.00,985.00 04,-10.00,975.00 05,C$5.00,980.00 06,-5.00,980.00',
      { asked: shared(4) },
    ],
    [
      'a row missing, and amounts that halve',
      `03,-3.00,497.00 04,C$23.00,513.00 05,-8.00,505.00 06,C$4.00,509.00 07,-2.00,507.00
       08,C$1.00,508.00`,
      { asked: shared(6) },
    ],
    [
      'a balance from before each row, and amounts that come again and add up to zero',
      `03,100.00,100.00 04,-C$60.00,200.00 05,-40.00,140.00 06,C$100.00,100.00 07,-60.00,200.00
       08,-C$40.00,140.00`,
      { asked: shared(6) },
    ],
    [
      'rows without a balance',
      `03,5.00,505.00 04,C$100.00,633.00 05,-64.00,569.00 06,C$32.00, 07,-16.00,585.00
       08,C$8.00,593.00 09,-4.00, 10,C$2.00,591.00 11,-1.00,590.00`,
      { asked: shared(9) },
    ],
    [
      'days of one currency that run ahead of those of the other',
      `08,1.00,285.00 13,-C$2.00,284.00 07,29.00,286.00 12,-C$33.00,282.00 04,66.00,315.00
       09,-C$4.00,249.00`,
      { asked: shared(6) },
    ],
    [
      'the newest day first, and the oldest row first within a day',
      `05,C$10.00,145.00 05,5.00,155.00 05,-5.00,160.00 05,-C$5.00,155.00 04,-10.00,155.00
       03,C$5.00,150.00`,
      { asked: shared(6) },
    ],
  ])('is read as it is written, and asked about: %s', async (_, text, { asked, left = [] }) => {
    const rows = text.split(/\s+/).map((row) => row.split(','));
    const written = rows.map(([day, ...cells]) => `2026-01-${day},SHOP,${cells.join()}\n`);
    const preview = await route(
      await upload(`Date,Description,Amount,Balance\n${written.join('')}`),
    );
    expect(negates(preview.mapping)).toBe(false);
    const read = await rowsOf(preview.id);
    expect(read.map(({ accountId, amount }) => [accountId, amount])).toEqual(
      rows.map(([, amount = '']) => [
        amount.includes('US$') ? usd : cad,
        Math.round(Number(amount.replace(/[A-Z]+\$/, '')) * 100),
      ]),
    );
    expect(signsIn(preview)).toEqual(asked);
    expect(preview.balances.map(({ balance }) => balance)).toEqual(left);
    expect(preview.balanceDisagrees).toBe(asked.length === 1);
    expect(await saveAsIs(preview)).toBe('open_questions');
  });

  it('is asked about each time when two accounts share one balance that seems to go down', async () => {
    const lines: Line[] = [
      ['C$', -5, 95],
      ['US$', -20, 75],
      ['C$', 10, 85],
      ['US$', 10, 95],
      ['C$', -5, 90],
    ];
    for (const month of [1, 2]) {
      const preview = await route(await upload(file(lines, { month })));
      expect(signsIn(preview)).toContainEqual(['sign contradicted', 'CAD', 3]);
      expect(await saveAsIs(preview)).toBe('open_questions');
      await commit(preview.id);
    }
    expect(amountsIn(cad)).toEqual([-500, 1000, -500, -500, 1000, -500]);
  });
});
