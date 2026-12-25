import { eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  accounts,
  accountBalanceAnchors as anchors,
  tags,
  transactions,
  transactionTags,
} from '../../../db/schema/index.ts';
import type { ImportPreview } from '../../../shared/imports.ts';
import { registerListener } from '../../lib/hooks.ts';
import { addAccount, addPayee, testApp } from '../../lib/testing.ts';
import { createTransaction, updateTransactions } from '../../lib/transactions.ts';
import { importCalls, openIn, statement } from './testing.ts';

let { app, db } = testApp();
let accountId: string;
beforeEach(() => {
  ({ app, db } = testApp());
  accountId = addAccount(db, { name: 'Everyday' }).id;
});
const { upload, commit, undo, importFile, refused, setUp, seen, decide } = importCalls(() => ({
  app,
  accountId,
}));

const live = () =>
  db
    .select()
    .from(transactions)
    .orderBy(transactions.date)
    .all()
    .filter((row) => row.deletedAt === null);
const change = (id = '', changes = {}) => updateTransactions(db, [id], changes, 'manual');
const deletedAt = '2026-04-01T00:00:00Z';
const lines = (...rows: string[]) => `${rows.join('\n')}\n`;
const balancesIn = ({ balances }: ImportPreview) =>
  balances.map(({ date, balance }) => [date, balance]);

describe('money in that no balance has yet', () => {
  const file = (month: number, last: string) =>
    lines(
      'Date,Description,Amount,Balance,Status',
      `2026-0${month}-02,SHOP,-10.00,90.00,Posted`,
      `2026-0${month}-03,CAFE,-20.00,70.00,Posted`,
      `2026-0${month}-04,PAY,30.00,100.00,Posted`,
      `2026-0${month}-05,${last}`,
    );

  it('is asked about in every file, whatever was said about earlier ones', async () => {
    for (const month of [1, 2, 3]) {
      const { id, blockers } = await upload(file(month, 'GARAGE,45.00,,Pending'));
      expect(blockers, `month ${month}`).toMatchObject([
        { about: 'sign', reason: 'unproven', lines: [2, 5] },
      ]);
      await commit(id);
    }
    // What was said is kept for all the rest, and so is that a purchase has its minus.
    expect(openIn(await upload(file(4, 'GARAGE,-45.00,,Pending')))).toEqual([]);
  });

  it('is asked about when only the missing balance says that it is pending', async () => {
    const plain = (month: number, last: string) => file(month, last).replaceAll(/,\w+$/gm, '');
    await importFile(plain(1, 'PAY,5.00,105.00,Posted'));
    expect(openIn(await upload(plain(2, 'PAY,5.00,105.00,Posted')))).toEqual([]);
    expect(openIn(await upload(plain(3, 'GARAGE,45.00,,Posted')))).toEqual(['sign unproven']);
  });
});

describe('the balance after the rows', () => {
  it('is of the latest day, also when the newest row is of an earlier one', async () => {
    const rows = [
      '2026-01-02,SHOP,-10.00,90.00',
      '2026-01-03,CAFE,-20.00,70.00',
      '2026-01-05,PAY,30.00,100.00',
      '2026-01-04,SHOP,-5.00,95.00',
    ];
    for (const own of [rows, rows.toReversed()]) {
      const preview = await upload(lines('Date,Description,Amount,Balance', ...own));
      expect(balancesIn(preview)).toEqual([['2026-01-05', 9500]]);
    }
  });

  it('is not what a card has left to spend', async () => {
    accountId = addAccount(db, { name: 'Card', type: 'credit_card' }).id;
    const card = (first: string, second: string) =>
      lines(
        'Date,Description,Amount,Balance',
        `2026-01-02,SHOP,-10.00,${first}`,
        `2026-01-03,CAFE,-20.00,${second}`,
      );
    await importFile(card('4990.00', '4970.00'));
    expect(db.select().from(anchors).where(eq(anchors.accountId, accountId)).all()).toEqual([]);
    const owed = await upload(card('10.00', '30.00'));
    expect(balancesIn(owed)).toEqual([['2026-01-03', -3000]]);
  });

  it.each(['Available Balance,Balance', 'Solde disponible,Solde'])(
    'is not what is available when the file has both: %s',
    async (names) => {
      const preview = await upload(
        lines(
          `Date,Description,Amount,${names}`,
          '2026-01-02,SHOP,-10.00,1490.00,990.00',
          '2026-01-03,CAFE,-20.00,1470.00,970.00',
        ),
      );
      expect(balancesIn(preview)).toEqual([['2026-01-03', 97_000]]);
    },
  );
});

it('adds a row whose id the bank had used for one that was deleted', async () => {
  await importFile(statement([['K1', '2026-03-03', '-5.00', 'CAFE']]));
  change(live()[0]?.id, { deletedAt });
  const { id, proposed } = await upload(statement([['K1', '2026-03-20', '-5.00', 'GARAGE']]));
  expect(proposed).toMatchObject({ deleted: 1 });
  const chosen = await decide(id, { action: 'add', rows: { lines: [1] } });
  expect(chosen.counts).toMatchObject({ added: 1, restored: 0 });
  await commit(id);
  expect(live()).toMatchObject([{ date: '2026-03-20', originalDescription: 'GARAGE' }]);
});

describe('a deleted transaction whose id comes again', () => {
  const bank: Sent = ['K1', '2026-03-03', '-5.00', 'CAFE'];
  /** Imports one row, changes and deletes it, and adds what the bank sends next. */
  async function sendAgain(changes: object, next: Sent, hasPrint = true) {
    await importFile(statement([bank]));
    const id = live()[0]?.id ?? '';
    change(id, { notes: 'Mine', ...changes });
    change(id, { deletedAt });
    if (!hasPrint) db.update(transactions).set({ fingerprint: null }).run();
    const before = db.select().from(transactions).get();
    const preview = await upload(statement([next]));
    // Nothing comes back or comes in before the owner says so.
    expect(preview.counts).toMatchObject({ added: 0, restored: 0, deleted: 1 });
    await decide(preview.id, { action: 'add', rows: { lines: [1] } });
    const { counts } = await commit(preview.id);
    return { id, before, noted: preview.reusedIds, counts };
  }

  it.each([
    ['nothing', {}],
    ['the day', { date: '2026-03-20' }],
    ['the amount', { amount: -700 }],
    ['the day and the amount', { date: '2026-03-20', amount: -700 }],
  ])('comes back as the owner left it when they had changed %s', async (_, changes) => {
    const { before, counts } = await sendAgain(changes, bank);
    expect(counts).toMatchObject({ restored: 1, added: 0 });
    expect(live()).toEqual([{ ...before, deletedAt: null, updatedAt: expect.any(String) }]);
  });

  it('comes back with the payee and the notes that the owner gave it', async () => {
    const payeeId = addPayee(db, 'Tiny Kettle').id;
    const { id, noted, counts } = await sendAgain({ payeeId }, bank);
    expect([noted, counts]).toMatchObject([0, { restored: 1, added: 0 }]);
    expect(live()).toMatchObject([{ id, payeeId, notes: 'Mine' }]);
  });

  it('comes back too when the bank dates it a day later', async () => {
    const { id, counts } = await sendAgain({}, ['K1', '2026-03-04', '-5.00', 'CAFE']);
    expect(counts).toMatchObject({ restored: 1, added: 0 });
    expect(live()).toMatchObject([{ id, notes: 'Mine' }]);
  });

  it.each<[string, object, Sent]>([
    ['another amount', {}, ['K1', '2026-03-03', '-9.00', 'CAFE']],
    ['another text', {}, ['K1', '2026-03-03', '-5.00', 'GARAGE']],
    ['a much later day', {}, ['K1', '2026-03-20', '-5.00', 'CAFE']],
    ['the amount the owner gave it', { amount: -700 }, ['K1', '2026-03-03', '-7.00', 'CAFE']],
    ['the day the owner gave it', { date: '2026-03-20' }, ['K1', '2026-03-20', '-5.00', 'CAFE']],
  ])('stays deleted when the row has %s, which comes in as a new one', async (_, changes, next) => {
    const { id, before, noted, counts } = await sendAgain(changes, next);
    expect([noted, counts]).toMatchObject([1, { restored: 0, added: 1 }]);
    const [, date, , originalDescription] = next;
    expect(live()).toMatchObject([{ date, originalDescription, notes: null }]);
    expect(db.select().from(transactions).where(eq(transactions.id, id)).get()).toEqual(before);
    // From then on it is the new one that the file has.
    const again = await upload(statement([next]));
    expect(again).toMatchObject({ counts: { duplicate: 1, deleted: 0 }, reusedIds: 0 });
    // Also when that is deleted in its turn.
    const added = live()[0]?.id;
    change(added, { deletedAt });
    const last = await upload(statement([next]));
    await decide(last.id, { action: 'add', rows: { lines: [1] } });
    expect((await commit(last.id)).counts).toMatchObject({ restored: 1, added: 0 });
    expect(live().map((row) => row.id)).toEqual([added]);
  });

  it('comes back without a content key only for a row that is the same in all', async () => {
    const same = await sendAgain({}, bank, false);
    expect([same.noted, same.counts]).toMatchObject([0, { restored: 1, added: 0 }]);
  });

  it.each<[string, object, Sent]>([
    ['a day later', {}, ['K1', '2026-03-04', '-5.00', 'CAFE']],
    ['after the owner changed the amount', { amount: -700 }, bank],
  ])('is not guessed without a content key: %s', async (_, changes, next) => {
    const { id, noted, counts } = await sendAgain(changes, next, false);
    expect([noted, counts]).toMatchObject([1, { restored: 0, added: 1 }]);
    expect(live().map((row) => row.id)).not.toContain(id);
  });

  it('is one entered by hand that the bank sent later', async () => {
    const mine = createTransaction(
      db,
      { accountId, date: '2026-03-01', amount: -500, notes: 'Mine' },
      'manual',
    );
    await importFile(statement([bank]));
    expect(live()).toMatchObject([{ id: mine.id }]);
    change(mine.id, { deletedAt });
    const { id } = await upload(statement([bank]));
    await decide(id, { action: 'add', rows: { lines: [1] } });
    expect((await commit(id)).counts).toMatchObject({ restored: 1, added: 0 });
    expect(live()).toMatchObject([{ id: mine.id, notes: 'Mine' }]);
  });
});
type Sent = [id: string, day: string, amount: string, name: string];

describe('another purchase that was added under an id of the bank', () => {
  const cafe: Sent = ['K1', '2026-03-03', '-5.00', 'CAFE'];
  const garage: Sent = ['K1', '2026-03-20', '-5.00', 'GARAGE'];
  const names = () => live().map((row) => row.originalDescription);
  async function add(row: Sent) {
    const { id, reusedIds } = await upload(statement([row]));
    expect(reusedIds).toBe(1);
    await decide(id, { action: 'add', rows: { lines: [1] } });
    await commit(id);
  }

  it('is known in the next file, and no other row is taken for it', async () => {
    await importFile(statement([cafe]));
    await add(garage);
    const next = await upload(statement([garage, ['K2', '2026-03-21', '-5.00', 'BOOKS']]));
    expect(next).toMatchObject({ counts: { duplicate: 1, added: 1, matched: 0 }, reusedIds: 0 });
    await commit(next.id);
    expect(names()).toEqual(['CAFE', 'GARAGE', 'BOOKS']);
  });

  it('does not bring back the one whose import was undone', async () => {
    const first = await importFile(statement([cafe]));
    change(live()[0]?.id, { deletedAt });
    await undo(first.id);
    await add(['K1', '2026-03-20', '-9.00', 'GARAGE']);
    expect((await importFile(statement([cafe]))).counts).toMatchObject({ added: 0, restored: 0 });
    expect(names()).toEqual(['GARAGE']);
  });
});

it('knows a purchase entered by hand again when it posts under another id', async () => {
  const mine = createTransaction(db, { accountId, date: '2026-03-02', amount: -4210 }, 'manual');
  const file = (row: string) => lines('Date,Description,Amount,Reference,Status', row);
  const first = await importFile(file('2026-03-02,GARAGE,-42.10,P1,Pending'));
  expect(live()).toMatchObject([{ id: mine.id, status: 'pending' }]);
  const second = await importFile(file('2026-03-04,GARAGE,-42.10,T9,Posted'));
  expect(second.counts).toMatchObject({ matched: 1, added: 0 });
  expect(live()).toMatchObject([{ id: mine.id, status: 'cleared', clearedAt: '2026-03-04' }]);
  await undo(second.id);
  await undo(first.id);
  expect(live()).toEqual([{ ...mine, updatedAt: expect.any(String) }]);
});

it('leaves a tag on a deleted transaction, which can still come back', async () => {
  const file = (day: number) =>
    lines('Date,Description,Amount,Tags', `2026-03-0${day},SHOP ${day},-${day}.00,Fresh`);
  const first = await importFile(file(2));
  await importFile(file(3));
  const second = live().at(-1)?.id;
  change(second, { deletedAt });
  await undo(first.id);
  expect(db.select().from(tags).all()).toMatchObject([{ name: 'Fresh' }]);
  expect(db.select().from(transactionTags).all()).toMatchObject([{ transactionId: second }]);
});

it('takes no answer about an account that becomes a card at that moment', async () => {
  const { id, blockers } = await upload(lines('Date,Description,Amount', '2026-01-02,SHOP,-10.00'));
  const answers = blockers.map(({ about, reason, account }) => ({ about, reason, account }));
  const setup = await seen(id, { answers });
  const remove = registerListener(
    'import.normalise',
    () => {
      db.update(accounts).set({ type: 'credit_card' }).where(eq(accounts.id, accountId)).run();
    },
    { name: 'test.becomes-card', phase: 'notify' },
  );
  const late = await refused('PUT', `/${id}/setup`, setup, 409);
  remove();
  expect(late.code).toBe('preview_changed');
  expect(openIn(await setUp(id, {}))).toEqual(['sign unproven']);
});

it('finds the account in the currency of the file when two have the same number', async () => {
  const [dollars, own] = (['USD', 'CAD'] as const).map(
    (currency) => addAccount(db, { name: `Joint ${currency}`, currency }).id,
  );
  db.update(accounts)
    .set({ importKeys: ['001'] })
    .where(inArray(accounts.id, [dollars ?? '', own ?? '']))
    .run();
  const { routes } = await upload(statement([['K1', '2026-03-03', '-5.00', 'CAFE']]), null);
  expect(routes).toMatchObject([{ key: '00-1', accountId: own }]);
});
