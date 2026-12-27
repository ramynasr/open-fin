import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import {
  accounts,
  accountBalanceAnchors as anchors,
  transactions,
} from '../../../db/schema/index.ts';
import type { ImportBatch, ImportPreview } from '../../../shared/imports.ts';
import { addAccount, testApp } from '../../lib/testing.ts';
import { scanFolder } from './folder.ts';
import { importCalls, negates, openIn, simpleMapping } from './testing.ts';

/* Which account a file goes to that nobody uploaded for one. */

let { app, db } = testApp();
let accountId: string;
let other: string;
beforeEach(() => {
  ({ app, db } = testApp());
  accountId = addAccount(db, { name: 'Everyday' }).id;
  other = addAccount(db, { name: 'Rainy days', type: 'savings' }).id;
});
const { call, upload, commit, confirm, setUp, refused } = importCalls(() => ({ app, accountId }));

/** Says where the only account in a file goes. */
const choose = ({ id, routes }: ImportPreview, accountId: string) =>
  setUp(id, { routes: routes.map(({ key, currency }) => ({ key, currency, accountId })) });
const saved = () => db.select().from(transactions).all().length;

describe('a file with the number of an account that is new here', () => {
  const file = (key: string, day: string) =>
    `Account Number,Date,Description,Amount\n${key},${day},TINY KETTLE,-4.75\n${key},${day},PAY,20.00\n`;
  const teach = async () =>
    commit((await choose(await upload(file('1234567-0001', '2026-03-02'), null), accountId)).id);

  it.each(['1234567-0002', 'Holidays'])(
    'is not given the account of the last one like it, and asks (%s)',
    async (key) => {
      await teach();
      const known = await upload(file('1234567-0001', '2026-03-09'), null);
      expect(known).toMatchObject({ mappingFrom: 'profile', routes: [{ accountId }] });

      const preview = await upload(file(key, '2026-03-09'), null);
      expect(preview.routes).toHaveLength(1);
      expect(preview.routes[0]).not.toHaveProperty('accountId');
      // It is another account, so the one of the last file is no good guess either.
      expect(preview.routes[0]).not.toHaveProperty('suggestedId');
      expect(openIn(preview)).toContain('account missing');
      // The owner says otherwise.
      const chosen = await choose(preview, accountId);
      expect(chosen.routes).toMatchObject([{ accountId }]);
    },
  );

  it('goes to the account that the owner uploads it for', async () => {
    await teach();
    const preview = await upload(file('1234567-0002', '2026-03-09'), other);
    expect(preview.routes).toMatchObject([{ accountId: other }]);
  });

  it('is never saved by the watched folder', async () => {
    await teach();
    const path = mkdtempSync(join(tmpdir(), 'openfin-routing-'));
    onTestFinished(() => rmSync(path, { recursive: true, force: true }));
    await call('PUT', '/folder', { path, autoSave: true, moveDone: false });
    writeFileSync(join(path, 'known.csv'), file('1234567-0001', '2026-03-09'));
    writeFileSync(join(path, 'new.csv'), file('1234567-0002', '2026-03-09'));
    for (const now of [1_800_000_000_000, 1_800_000_005_000]) await scanFolder(db, now);
    const { items } = await call<{ items: ImportBatch[] }>('GET', '');
    const found = items.map(({ fileName, status, accountIds }) => [fileName, status, accountIds]);
    expect(found).toContainEqual(['known.csv', 'committed', [accountId]]);
    expect(found).toContainEqual(['new.csv', 'preview', []]);
    expect(saved()).toBe(4);
  });

  it('stays with the account that was chosen when it is then read without the number', async () => {
    // The owner said for the first account that the number is in a column that has no such name.
    const text = (key: string) => `Ref,Date,Description,Amount\n${key},2026-03-02,KETTLE,-4.75\n`;
    const first = await upload(text('1234567-0001'));
    const mapping = simpleMapping({
      date: 1,
      payee: [2],
      amount: { kind: 'signed', column: 3 },
      accountKey: [0],
    });
    await confirm(first.id, { mapping });
    await commit(first.id);
    const next = await upload(text('1234567-0002'), null);
    expect(next.routes[0]).not.toHaveProperty('accountId');
    const chosen = await choose(next, other);
    expect(chosen).toMatchObject({ mappingFrom: 'detected', routes: [{ accountId: other }] });
  });
});

describe('a file that names no account', () => {
  const file = (day: string) =>
    `Date,Description,Amount\n${day},TINY KETTLE,4.75\n${day},PAY,-20.00\n`;
  /** The owner said that this file has its signs the other way round. */
  async function teach() {
    const { id, mapping } = await upload(file('2026-03-02'));
    await confirm(id, { mapping: { ...mapping, negate: true } });
    await commit(id);
  }

  it('suggests the account of the last one like it, for the owner to agree to', async () => {
    await teach();
    const preview = await upload(file('2026-03-09'), null);
    expect(preview).toMatchObject({ accountIds: [], routes: [{ suggestedId: accountId }] });
    expect(preview.routes[0]).not.toHaveProperty('accountId');
    expect(openIn(preview)).toContain('account missing');

    const chosen = await choose(preview, accountId);
    expect(chosen).toMatchObject({ mappingFrom: 'profile', blockers: [], routes: [{ accountId }] });
    expect(chosen.routes[0]).not.toHaveProperty('suggestedId');
    expect(negates(chosen.mapping)).toBe(true);
  });

  it('is read afresh for another account, and asks which way its money went', async () => {
    await teach();
    const chosen = await choose(await upload(file('2026-03-09'), null), other);
    expect(chosen).toMatchObject({ mappingFrom: 'detected', routes: [{ accountId: other }] });
    expect(negates(chosen.mapping)).toBe(false);
    expect(openIn(chosen)).toEqual(['sign unproven']);
  });

  it('asks nothing when it is uploaded for the account', async () => {
    await teach();
    expect(await upload(file('2026-03-09'))).toMatchObject({
      ...{ mappingFrom: 'profile', blockers: [], routes: [{ accountId }] },
    });
  });

  it('keeps the suggestion while the owner changes how it is read', async () => {
    await teach();
    const { id, mapping } = await upload(file('2026-03-09'), null);
    const next = await setUp(id, { mapping: { ...mapping, negate: false } });
    expect(next).toMatchObject({ mappingFrom: 'owner', routes: [{ suggestedId: accountId }] });
  });

  it('suggests no account that is gone or has another currency by now', async () => {
    await teach();
    const { id } = await upload(file('2026-03-09'), null);
    const inDollars = `Date,Description,Amount,Currency\n2026-03-02,KETTLE,-4.75,CAD\n`;
    await commit((await upload(inDollars)).id);
    const next = await upload(inDollars.replace('CAD', 'USD'), null);
    expect(next.routes[0]).not.toHaveProperty('suggestedId');
    db.delete(transactions).run();
    db.delete(accounts).where(eq(accounts.id, accountId)).run();
    const { routes } = await call<ImportPreview>('GET', `/${id}`);
    expect(routes[0]).not.toHaveProperty('suggestedId');
  });
});

describe('a file whose amounts name their currency', () => {
  const file = (mark: string, more = '') =>
    `Date,Description,Amount${more && ',Currency'}\n2026-03-02,KETTLE,${mark}-4.75${more}\n2026-03-03,PAY,${mark}20.00${more}\n`;

  it('does not go to an account of another one, also when it is uploaded for that', async () => {
    const preview = await upload(file('USD '));
    expect(preview.routes).toEqual([{ key: '', name: null, currency: 'USD', rows: 2 }]);
    expect(openIn(preview)).toContain('account missing');
    const chosen = [{ key: '', currency: 'USD', accountId }];
    expect((await refused('PUT', `/${preview.id}/setup`, { routes: chosen })).code).toBe(
      'other_currency',
    );
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
    await choose(preview, dollars);
    expect(await commit(preview.id)).toMatchObject({ accountIds: [dollars], counts: { added: 2 } });
  });

  it('goes to one of the same as before', async () => {
    const preview = await upload(file('C$'));
    expect(preview.routes).toMatchObject([{ currency: 'CAD', accountId }]);
    expect(await commit(preview.id)).toMatchObject({ counts: { added: 2 } });
  });

  const mixed = (...amounts: string[]) =>
    `Date,Description,Amount\n${amounts.map((amount, i) => `2026-03-0${i + 2},SHOP ${'ABCDEFG'[i]},${amount}\n`).join('')}`;
  const amountsIn = (id: string) =>
    db
      .select()
      .from(transactions)
      .where(eq(transactions.accountId, id))
      .orderBy(transactions.date)
      .all()
      .map(({ amount }) => amount);

  it.each([
    ['last', ['-$4.75', '-$20.00', '-US$5.00', '$30.00']],
    ['first', ['-US$5.00', '-$4.75', '-$20.00', '$30.00']],
  ])('takes no other row along when one amount names another: %s', async (_, amounts) => {
    const preview = await upload(mixed(...amounts));
    expect(preview.routes).toHaveLength(2);
    expect(preview.routes).toContainEqual({
      ...{ key: '', name: null, currency: null, rows: 3, accountId },
    });
    expect(preview.routes).toContainEqual({ key: '', name: null, currency: 'USD', rows: 1 });
    expect(openIn(preview)).toContain('account missing');
    await setUp(preview.id, {
      routes: [
        { key: '', currency: null, accountId },
        { key: '', currency: 'USD', accountId: null },
      ],
    });
    expect(await commit(preview.id)).toMatchObject({ counts: { added: 3 } });
    expect(amountsIn(accountId)).toEqual([-475, -2000, 3000]);
  });

  it.each([
    ['US dollars first', ['-US$5.00', '-$4.75', '-$20.00', '-C$6.00', '$30.00']],
    ['Canadian ones first', ['-C$6.00', '-$4.75', '-$20.00', '-US$5.00', '$30.00']],
  ])('leaves the rows without one open beside two of them: %s', async (_, amounts) => {
    const alone = await upload(mixed(...amounts), null);
    const rowsOf = ({ routes }: ImportPreview) =>
      Object.fromEntries(routes.map(({ currency, rows }) => [currency ?? 'none', rows]));
    expect(rowsOf(alone)).toEqual({ USD: 1, CAD: 1, none: 3 });
    expect(alone.routes.every((route) => !('accountId' in route))).toBe(true);
    expect(openIn(alone)).toContain('account missing');

    const { id, routes } = await upload(mixed(...amounts), other);
    const accountOf = (currency: string | null) =>
      routes.find((route) => route.currency === currency)?.accountId;
    expect([accountOf(null), accountOf('CAD'), accountOf('USD')]).toEqual([
      ...[other, other],
      undefined,
    ]);
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
    await setUp(id, {
      routes: routes.map(({ key, currency, accountId = dollars }) => ({
        key,
        currency,
        accountId,
      })),
    });
    expect(await commit(id)).toMatchObject({ counts: { added: 5 } });
    expect(amountsIn(dollars)).toEqual([-500]);
    expect(amountsIn(other).toSorted((a, b) => a - b)).toEqual([-2000, -600, -475, 3000]);
  });

  describe('and has a running balance', () => {
    const file = (rows: [day: number, amount: string, balance: string][]) =>
      `Date,Description,Amount,Balance\n${rows.map(([day, ...cells], i) => `2026-03-0${day},SHOP ${'ABCDEFG'[i]},${cells.join()}\n`).join('')}`;
    const balancesOf = (id: string) =>
      db
        .select({ date: anchors.date, balance: anchors.balance })
        .from(anchors)
        .where(and(eq(anchors.accountId, id), eq(anchors.source, 'import')))
        .all();

    it.each<[string, Parameters<typeof file>[0], { date: string; balance: number }[]]>([
      [
        'a marked row in the middle',
        [
          [2, '-5.00', '95.00'],
          [3, '-C$5.00', '90.00'],
          [4, '-10.00', '80.00'],
        ],
        [{ date: '2026-03-04', balance: 8000 }],
      ],
      [
        'the newest row marked, on the day of the one before',
        [
          [2, '-5.00', '95.00'],
          [3, '-C$5.00', '90.00'],
          [4, '-20.00', '70.00'],
          [5, '30.00', '100.00'],
          [5, '-C$1.00', '99.00'],
        ],
        [{ date: '2026-03-05', balance: 9900 }],
      ],
      [
        'marks at the balances only, and none after the newest row',
        [
          [2, '-5.00', 'C$95.00'],
          [3, '5.00', 'C$100.00'],
          [4, '-1.00', ''],
        ],
        [],
      ],
      [
        'a balance of a marked row that is wrong',
        [
          [2, '-5.00', '95.00'],
          [3, '-5.00', '90.00'],
          [4, '-C$20.00', '71.00'],
          [5, '30.00', '100.00'],
        ],
        [],
      ],
    ])('that all rows of one account share: %s', async (_, rows, balances) => {
      const saved = async (text: string, account: string) => {
        const preview = await upload(text, account);
        expect(preview.routes.every((route) => route.accountId === account)).toBe(true);
        const asked = openIn(preview);
        await commit(preview.id);
        return { asked, disagrees: preview.balanceDisagrees, balances: balancesOf(account) };
      };
      const marked = await saved(file(rows), accountId);
      expect(marked.balances).toEqual(balances);
      // Just as without the marks.
      expect(marked).toEqual(await saved(file(rows).replaceAll('C$', ''), other));
    });

    it.each([
      [
        'in the middle',
        ['-5.00,95.00', '-US$5.00,90.00', '-10.00,80.00', '30.00,110.00'],
        ['2026-03-05', 11_000],
      ],
      ['at the end', ['-5.00,95.00', '-10.00,85.00', '-US$5.00,80.00'], ['2026-03-03', 8500]],
      [
        'at another rate',
        ['-5.00,95.00', '-US$5.00,88.20', '-10.00,78.20', '30.00,108.20'],
        ['2026-03-05', 10_820],
      ],
    ])('that runs on past a row of another account: %s', async (_, lines, [date, balance]) => {
      const rows = lines.map((line, i): [number, string, string] => {
        const [amount = '', after = ''] = line.split(',');
        return [i + 2, amount, after];
      });
      const { id, balanceDisagrees } = await upload(file(rows));
      expect(balanceDisagrees).toBe(false);
      await setUp(id, {
        routes: [
          { key: '', currency: null, accountId },
          { key: '', currency: 'USD', accountId: null },
        ],
      });
      await commit(id);
      expect(balancesOf(accountId)).toEqual([{ date, balance }]);
    });

    const spent = [
      '20.00,120.00',
      '30.00,150.00',
      'US$10.00,160.00',
      '5.00,165.00',
      '15.00,180.00',
    ];
    const owed = [{ date: '2026-03-06', balance: -18_000 }];
    it.each([
      ['with a minus', spent.map((line) => `-${line}`), owed],
      ['without one', spent, owed],
      ['without a balance', spent.map((line) => line.replace(/,.*/, ',')), []],
    ])('of a card, whose purchases stay money out: %s', async (_, lines, balances) => {
      const card = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
      const rows = lines.map((line, i): [number, string, string] => {
        const [amount = '', after = ''] = line.split(',');
        return [i + 2, amount, after];
      });
      const text = balances.length > 0 ? file(rows) : mixed(...rows.map(([, amount]) => amount));
      const { id } = await upload(text, card);
      await setUp(id, {
        routes: [
          { key: '', currency: null, accountId: card },
          { key: '', currency: 'USD', accountId: null },
        ],
      });
      await commit(id);
      expect(amountsIn(card)).toEqual([-2000, -3000, -500, -1500]);
      expect(balancesOf(card)).toEqual(balances);
    });
  });

  it.each([
    ['Canadian ones first', ['-C$5.00', '-US$6.00', '-C$7.00']],
    ['US dollars first', ['-US$6.00', '-C$5.00', '-C$7.00']],
  ])(
    'keeps the account it is uploaded for when every amount has a mark: %s',
    async (_, amounts) => {
      const { id, routes, blockers } = await upload(mixed(...amounts));
      expect(routes).toHaveLength(2);
      expect(routes).toContainEqual({ key: '', name: null, currency: 'CAD', rows: 2, accountId });
      expect(routes).toContainEqual({ key: '', name: null, currency: 'USD', rows: 1 });
      expect(openIn({ blockers })).toContain('account missing');
      const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' }).id;
      await setUp(id, {
        routes: [
          { key: '', currency: 'CAD', accountId },
          { key: '', currency: 'USD', accountId: dollars },
        ],
      });
      expect(await commit(id)).toMatchObject({ counts: { added: 3 } });
      expect([amountsIn(accountId), amountsIn(dollars)]).toEqual([[-500, -700], [-600]]);
    },
  );

  it('leaves a row that cannot be read with those that have none', async () => {
    const { routes } = await upload(mixed('-US$5.00', 'x', '-$4.75'));
    expect(routes).toContainEqual({ key: '', name: null, currency: null, rows: 2, accountId });
    const marked = await upload(mixed('-US$5.00', 'x'), null);
    expect(marked.routes).toMatchObject([{ currency: 'USD', rows: 2 }]);
  });

  it('is no word on blank cells in the column for it, which go with the others', async () => {
    const lines = ['-US$5.00,', '-4.75,', '-20.00,CAD'];
    const text = lines.map((line, i) => `2026-03-0${i + 2},SHOP,${line}\n`).join('');
    const { routes } = await upload(`Date,Description,Amount,Currency\n${text}`, null);
    expect(routes.map(({ currency, rows }) => [currency, rows]).sort()).toEqual([
      ['CAD', 2],
      ['USD', 1],
    ]);
  });

  it('is not read where its column says another one', async () => {
    const preview = await upload(file('USD ', ',CAD'));
    expect(preview).toMatchObject({ routes: [{ currency: 'CAD', accountId }] });
    expect(preview.counts).toMatchObject({ added: 0, invalid: 2 });
    expect(openIn(preview)).toContain('rows unread');
  });
});

describe('the days in a file with the names of a bank that Open Fin knows', () => {
  const file = (...days: string[]) =>
    ['Date,Transaction,Description,Amount,Balance']
      .concat(days.map((day, index) => `${day},SPEND,KETTLE,-1.00,${99 - index}.00`))
      .join('\n')
      .concat('\n');

  it('are read when the bank’s own order cannot, and are asked about', async () => {
    const preview = await upload(file('03/05/2026', '03/06/2026'));
    expect(preview.proposed).toMatchObject({ new: 2, invalid: 0 });
    expect(preview).toMatchObject({ firstDate: '2026-03-05', lastDate: '2026-03-06' });
    expect(openIn(preview)).toContain('dateOrder unproven');
  });

  it('are read in the bank’s order when that fits', async () => {
    const preview = await upload(file('2026-03-05', '2026-03-06'));
    expect(preview).toMatchObject({ firstDate: '2026-03-05', bank: { name: 'Wealthsimple' } });
    expect(openIn(preview)).not.toContain('dateOrder unproven');
  });
});
