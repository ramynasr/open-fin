import { and, eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../../../db/client.ts';
import { accountBalanceAnchors, transactions } from '../../../db/schema/index.ts';
import type { UndoPlan } from '../../../shared/imports.ts';
import type { LinkUpdate, SyncConnection, WaitingRows } from '../../../shared/sync.ts';
import { addAccount, createTestDb, requester, testApp } from '../../lib/testing.ts';
import { updateTransactions } from '../../lib/transactions.ts';
import { removeTransaction } from '../transactions/write.ts';
import { configureSync } from './setup.ts';
import { accessUrl, answerSigns, fakeBridge, seconds, setupToken } from './testing.ts';

let db: Database;
let call: ReturnType<typeof requester>;
let bridge: ReturnType<typeof fakeBridge>;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-03-10T16:00:00Z'), toFake: ['Date'] });
  db = createTestDb();
  call = requester(testApp({ db }).app, '/api');
  bridge = fakeBridge();
  configureSync({ http: bridge.http });
});
afterEach(() => {
  configureSync({ http: null });
  vi.useRealTimers();
});

const here = 'bridge.example';
type Sent = Record<string, unknown>;
const at = (date: string) => seconds(`${date}T12:00:00Z`);
const posted = (id: string, date: string, amount: string, description = 'CAFE'): Sent => ({
  ...{ id, posted: at(date), amount, description },
});
const pending = (id: string, date: string, amount: string, description = 'CAFE'): Sent => ({
  ...{ id, posted: 0, transacted_at: at(date), pending: true, amount, description },
});
const sends = (...rows: Sent[]) => {
  Object.assign(bridge.set.accounts[0] ?? {}, { transactions: rows });
};
const days = (count: number) => vi.setSystemTime(Date.now() + count * 86_400_000);

async function ok(method: string, path: string, json?: object) {
  const { status, body } = await call(method, path, json);
  expect([200, 201], JSON.stringify(body)).toContain(status);
  return body;
}
const linkOf = ({ links }: SyncConnection, name = 'Chequing') =>
  links.find((link) => link.name.startsWith(name)) ?? expect.fail(`No ${name}`);
const pathOf = (connection: SyncConnection, name?: string) =>
  `/sync/links/${linkOf(connection, name).id}`;
const sync = ({ id }: SyncConnection): Promise<SyncConnection> =>
  ok('POST', `/sync/connections/${id}/sync`);
const waitingOf = (connection: SyncConnection, name?: string): Promise<WaitingRows> =>
  ok('GET', `${pathOf(connection, name)}/waiting`);
const update = (connection: SyncConnection, json: LinkUpdate, name?: string) =>
  call('PATCH', pathOf(connection, name), json);
const answer = (connection: SyncConnection, isInverted: boolean, host = here) =>
  ok('PATCH', pathOf(connection), { amounts: { host, isInverted } });
const agree = async (connection: SyncConnection, name?: string): Promise<SyncConnection> => {
  const { reading: checkedFor } = await waitingOf(connection, name);
  return ok('PATCH', pathOf(connection, name), { checkedFor });
};
const undo = async (id = '', edited: 'keep' | 'remove' = 'keep') => {
  const plan: UndoPlan = await ok('GET', `/imports/${id}/undo`);
  const choice = plan.edited > 0 ? { edited, expect: plan.editedPlan } : {};
  await ok('POST', `/imports/${id}/undo`, choice);
};

const connect = async (accountId = addAccount(db, { name: 'Everyday' }).id) => {
  const token = { provider: 'simplefin', credential: setupToken };
  const connection: SyncConnection = await ok('POST', '/sync/connections', token);
  await ok('PUT', `${pathOf(connection)}/mapping`, { to: 'account', accountId });
  return { accountId, connection };
};
/** The first rows are imported, read as the owner said. */
const started = async (isInverted: boolean, ...rows: Sent[]) => {
  const { accountId, connection } = await connect();
  sends(...rows);
  await sync(connection);
  await answer(connection, isInverted);
  const after = await agree(connection);
  return { accountId, connection, after };
};
const moveTo = async ({ id }: SyncConnection, host: string) => {
  const answers = [{ status: 200, body: accessUrl.replace(here, host) }];
  bridge.answer = () => answers.shift() ?? { status: 200, body: JSON.stringify(bridge.set) };
  await ok('POST', `/sync/connections/${id}/relink`, { credential: setupToken });
  bridge.answer = null;
};

const live = (accountId?: string) =>
  db
    .select()
    .from(transactions)
    .where(
      and(
        isNull(transactions.deletedAt),
        accountId ? eq(transactions.accountId, accountId) : undefined,
      ),
    )
    .orderBy(transactions.date, transactions.amount)
    .all();
const amounts = (accountId?: string) => live(accountId).map(({ amount }) => amount);

describe('the question', () => {
  it('has no answer of its own, and nothing is imported without one', async () => {
    const { connection } = await connect();
    sends(posted('T1', '2026-03-09', '12.00'));
    expect(linkOf(await sync(connection))).toMatchObject({ needsCheck: true, invertAmounts: null });
    const { signs, rows, reading } = await waitingOf(connection);
    expect(signs).toEqual([{ host: here, isInverted: null }]);
    expect(rows).toMatchObject([{ amount: 1200 }]);
    expect(await update(connection, { checkedFor: reading })).toMatchObject({
      ...{ status: 422, body: { error: { code: 'sign_unknown' } } },
    });
    expect(live()).toEqual([]);
  });

  it('has to be agreed with as it was shown', async () => {
    const { connection } = await connect();
    sends(posted('T1', '2026-03-09', '12.00'));
    await sync(connection);
    await answer(connection, false);
    const { reading } = await waitingOf(connection);
    await answer(connection, true);
    expect((await update(connection, { checkedFor: reading })).status).toBe(409);
    expect((await waitingOf(connection)).rows).toMatchObject([{ amount: -1200 }]);
    await agree(connection);
    expect(amounts()).toEqual([-1200]);
  });

  it('is one for each account', async () => {
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' });
    const { connection } = await connect();
    const mapping = { to: 'account', accountId: dollars.id };
    await ok('PUT', `${pathOf(connection, 'US')}/mapping`, mapping);
    sends(posted('T1', '2026-03-09', '12.00'));
    await sync(connection);
    await answer(connection, true);
    await agree(connection);
    const { signs, reading } = await waitingOf(connection, 'US');
    expect(signs).toEqual([{ host: here, isInverted: null }]);
    expect((await update(connection, { checkedFor: reading }, 'US')).status).toBe(422);
    expect(live(dollars.id)).toEqual([]);
  });

  it('comes with the first rows when there were none to look at', async () => {
    const { connection } = await connect();
    sends();
    await sync(connection);
    expect((await waitingOf(connection)).signs).toEqual([]);
    expect(linkOf(await agree(connection)).needsCheck).toBe(false);
    days(1);
    sends(posted('T1', '2026-03-10', '12.00'));
    expect(linkOf(await sync(connection))).toMatchObject({ needsCheck: true, waiting: 1 });
    expect(live()).toEqual([]);
    await answer(connection, true);
    await agree(connection);
    expect(amounts()).toEqual([-1200]);
  });

  it('waits for a row that shows the answer when all are zero', async () => {
    const { connection } = await connect();
    const check = posted('T0', '2026-03-09', '0.00', 'CARD CHECK');
    sends(check);
    await sync(connection);
    expect((await waitingOf(connection)).signs).toEqual([]);
    await agree(connection);
    days(1);
    sends(check, posted('T1', '2026-03-10', '12.00'));
    expect(linkOf(await sync(connection))).toMatchObject({ needsCheck: true, waiting: 1 });
    expect(amounts()).toEqual([0]);
  });

  it('is asked again when the rows go to another account here', async () => {
    const { connection } = await started(true, posted('T1', '2026-03-09', '12.00'));
    const { id: accountId } = addAccount(db, { name: 'Other' });
    await ok('PUT', `${pathOf(connection)}/mapping`, { to: 'account', accountId });
    expect(linkOf(await sync(connection))).toMatchObject({ needsCheck: true, invertAmounts: null });
  });

  it('is asked for each host whose rows wait, and compares them as they were meant', async () => {
    const { connection } = await connect();
    sends(posted('T1', '2026-03-01', '12.00'), posted('T2', '2026-03-09', '30.00', 'BAKERY'));
    await sync(connection);
    await moveTo(connection, 'other.example');
    // It goes back less far, and has one of them on a day of its own.
    sends(posted('N2', '2026-03-09', '-30.00', 'BAKERY'));
    await sync(connection);
    const other = 'other.example';
    expect((await waitingOf(connection)).signs).toEqual([
      { host: other, isInverted: null },
      { host: here, isInverted: null },
    ]);
    await answer(connection, false, other);
    const { reading } = await waitingOf(connection);
    expect((await update(connection, { checkedFor: reading })).status).toBe(422);
    await answer(connection, true);
    await agree(connection);
    expect(amounts()).toEqual([-1200, -3000]);
    expect(
      await update(connection, { amounts: { host: 'third.example', isInverted: true } }),
      'a host that sent nothing',
    ).toMatchObject({ status: 409, body: { error: { code: 'link_changed' } } });
  });

  it('finds the same purchase of two hosts by the amount that each meant', async () => {
    const { connection } = await connect();
    sends(posted('T1', '2026-01-02', '12.00'));
    await sync(connection);
    await moveTo(connection, 'other.example');
    // Only a part of an answer has it, so nothing but its day and amount tells.
    bridge.set.errlist = [{ code: 'act.failed', msg: 'F', conn_id: 'C1', account_id: 'A1' }];
    sends(posted('N1', '2026-01-02', '-12.00'));
    await sync(connection);
    days(57);
    bridge.set.errlist = [];
    sends(posted('N2', '2026-05-05', '-5.00', 'BAKERY'));
    await sync(connection);
    await answer(connection, true);
    await answer(connection, false, 'other.example');
    expect(await waitingOf(connection)).toMatchObject({ replaced: 1, rows: { length: 3 } });
  });
});

describe('a bank that writes money out above zero', () => {
  it('has its rows and its balance as everywhere else', async () => {
    const { accountId } = await started(
      true,
      posted('T1', '2026-03-09', '30.00'),
      posted('T2', '2026-03-10', '-2140.50', 'PAYROLL'),
    );
    expect(amounts()).toEqual([-3000, 214_050]);
    const anchors = db.select().from(accountBalanceAnchors).all();
    // 1520.75 at the bank, less what came in that day.
    const known = anchors.map(({ accountId, date, balance }) => ({ accountId, date, balance }));
    expect(known).toEqual([{ accountId, date: '2026-03-09', balance: 152_075 - 214_050 }]);
  });

  it('corrects an amount, and posts a pending row', async () => {
    const hold = pending('P1', '2026-03-10', '4.50', 'CAFE');
    const { connection } = await started(true, posted('T1', '2026-03-09', '10.00', 'SHOP'), hold);
    expect(amounts()).toEqual([-1000, -450]);
    days(1);
    sends(posted('T1', '2026-03-09', '12.00', 'SHOP'), posted('P1', '2026-03-10', '4.75', 'CAFE'));
    const { runs } = await sync(connection);
    expect(live().map(({ amount, status }) => [amount, status])).toEqual([
      [-1200, 'cleared'],
      [-475, 'cleared'],
    ]);
    expect(runs[0]?.errors.map(({ message }) => message)).toEqual([
      expect.stringMatching(/corrected the amount of Shop/),
    ]);
  });

  it('asks about a deleted pending one that posts, and brings it back as it is here', async () => {
    const { connection } = await started(true, pending('P1', '2026-03-10', '4.50'));
    const id = live()[0]?.id ?? '';
    removeTransaction(db, id);
    days(1);
    sends(posted('N1', '2026-03-11', '4.75'));
    expect(linkOf(await sync(connection)).posted).toMatchObject([{ id, amount: -475 }]);
    await ok('POST', `${pathOf(connection)}/posted`, { transactionId: id, action: 'add' });
    expect(amounts()).toEqual([-475]);
  });

  it('keeps the owner’s amount on a pending row that posts as it was', async () => {
    const { connection } = await started(true, pending('P1', '2026-03-10', '4.50'));
    updateTransactions(db, [live()[0]?.id ?? ''], { amount: -500 }, 'manual');
    days(1);
    sends(posted('P1', '2026-03-11', '4.50'));
    await sync(connection);
    expect(live()).toMatchObject([{ amount: -500, status: 'cleared' }]);
  });

  it('gives way to an amount that the bank changed after the owner did', async () => {
    const { connection } = await started(true, pending('P1', '2026-03-10', '4.50'));
    updateTransactions(db, [live()[0]?.id ?? ''], { amount: -500 }, 'manual');
    for (const row of [pending('P1', '2026-03-10', '4.80'), posted('P1', '2026-03-11', '4.80')]) {
      days(1);
      sends(row);
      await sync(connection);
    }
    expect(live()).toMatchObject([{ amount: -480, status: 'cleared' }]);
  });

  it('is asked about once when another host sends the same purchase', async () => {
    const other = posted('T0', '2026-03-09', '1.00', 'KIOSK');
    const { connection } = await started(true, other, pending('P1', '2026-03-10', '4.50'));
    const id = live().find(({ amount }) => amount === -450)?.id ?? '';
    removeTransaction(db, id);
    days(1);
    sends(other, posted('N1', '2026-03-11', '4.50'));
    await sync(connection);
    await moveTo(connection, 'other.example');
    sends(posted('X0', '2026-03-09', '-1.00', 'KIOSK'), posted('X1', '2026-03-11', '-4.50'));
    await sync(connection);
    await answer(connection, false, 'other.example');
    expect(linkOf(await agree(connection)).posted).toMatchObject([{ id, amount: -450 }]);
    expect(amounts()).toEqual([-100]);
  });

  it('adds an equal purchase of the same day that comes in a later sync', async () => {
    const first = posted('T1', '2026-03-10', '4.50');
    const { connection } = await started(true, first);
    sends(first, posted('T2', '2026-03-10', '4.50'));
    await sync(connection);
    expect(amounts()).toEqual([-450, -450]);
  });

  it('matches what is in the account from the same purchase at another host', async () => {
    const { connection } = await started(false, posted('T1', '2026-03-09', '-30.00'));
    await moveTo(connection, 'other.example');
    sends(posted('N1', '2026-03-09', '30.00'));
    await sync(connection);
    await answer(connection, true, 'other.example');
    await agree(connection);
    expect(amounts()).toEqual([-3000]);
  });
});

describe('a later change', () => {
  const first = [posted('T1', '2026-02-20', '12.00', 'SHOP'), posted('T2', '2026-03-09', '30.00')];

  it('leaves what was imported, names its import, and holds for what comes next', async () => {
    const { connection } = await started(false, ...first);
    const changed = linkOf(await answer(connection, true));
    expect(amounts(), 'nothing is flipped').toEqual([1200, 3000]);
    expect(changed).toMatchObject({ invertAmounts: true, importedOtherwise: [{}] });

    days(1);
    sends(...first, posted('T3', '2026-03-11', '7.00', 'BAKERY'));
    expect(linkOf(await sync(connection)).needsCheck, 'the owner looks again').toBe(true);
    const { runs } = await agree(connection);
    expect(amounts(), 'nothing twice').toEqual([1200, 3000, -700]);
    expect(runs[0]).toMatchObject({ added: 1, errors: [] });
  });

  it('says nothing of imports when none was made', async () => {
    const { connection } = await connect();
    sends(...first);
    await sync(connection);
    await answer(connection, false);
    const link = linkOf(await answer(connection, true));
    expect(link.importedOtherwise).toEqual([]);
    expect(link.lastSyncedAt, 'and reads nothing again').not.toBeNull();
  });

  it.each(['before the next sync', 'long after', 'after a later one', 'before the change'])(
    'brings the rows of an import undone %s again, the right way round',
    async (when) => {
      const { connection } = await started(false, ...first);
      const [{ importBatchId } = expect.fail()] = live();
      const undoFirst = () => undo(importBatchId ?? '');
      if (when === 'before the change') await undoFirst();
      const { importedOtherwise } = linkOf(await answer(connection, true));
      expect(importedOtherwise.map(({ id }) => id)).toEqual(
        when === 'before the change' ? [] : [importBatchId],
      );
      if (when === 'before the next sync') await undoFirst();
      days(1);
      const newer = posted('T3', '2026-03-11', '7.00', 'BAKERY');
      sends(...first, newer);
      // A balance of the same day ties a later import to this one.
      if (when === 'long after') {
        Object.assign(bridge.set.accounts[0] ?? {}, { 'balance-date': at('2026-03-11') });
      }
      await sync(connection);
      await agree(connection);
      if (when === 'long after' || when === 'after a later one') {
        days(3);
        await sync(connection);
        expect(amounts()).toEqual([1200, 3000, -700]);
        const later = live().find(({ amount }) => amount === -700)?.importBatchId;
        if (when === 'after a later one') await undo(later ?? '');
        await undoFirst();
        expect(linkOf(await sync(connection)).importedOtherwise).toEqual([]);
      }
      expect(amounts()).toEqual([-1200, -3000, -700]);
      days(1);
      await sync(connection);
      expect(amounts(), 'and only once').toEqual([-1200, -3000, -700]);
    },
  );

  it('brings the rows of the other accounts of that sync again too, and none that was deleted', async () => {
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' });
    const { connection } = await connect();
    const mapping = { to: 'account', accountId: dollars.id };
    await ok('PUT', `${pathOf(connection, 'US')}/mapping`, mapping);
    sends(posted('T0', '2026-03-08', '1.00', 'KIOSK'));
    await sync(connection);
    for (const name of ['Chequing', 'US']) {
      await answerSigns(call, pathOf(connection, name));
      await agree(connection, name);
    }
    days(1);
    const usd = posted('U2', '2026-03-11', '-5.00', 'BOOKS');
    bridge.set.accounts[1]?.transactions.push(usd as never);
    sends(posted('T0', '2026-03-08', '1.00', 'KIOSK'), posted('T2', '2026-03-11', '30.00'));
    await sync(connection);
    expect(amounts(dollars.id)).toEqual([-999, -500]);
    removeTransaction(db, live(dollars.id).find(({ amount }) => amount === -999)?.id ?? '');

    const { importedOtherwise } = linkOf(await answer(connection, true));
    expect(importedOtherwise).toHaveLength(2);
    await undo(importedOtherwise[0]?.id);
    expect(amounts(dollars.id)).toEqual([]);
    days(1);
    await sync(connection);
    expect(amounts(dollars.id)).toEqual([-500]);
    await agree(connection);
    expect(live().map(({ amount }) => amount)).toEqual([100, -3000, -500]);
  });

  it('says what stays away when the owner undid the import first', async () => {
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' });
    const { connection } = await connect();
    const mapping = { to: 'account', accountId: dollars.id };
    await ok('PUT', `${pathOf(connection, 'US')}/mapping`, mapping);
    const undoneOf = (after: SyncConnection, name?: string) => linkOf(after, name).undoneImports;
    const old = posted('T0', '2026-03-08', '1.00', 'KIOSK');
    sends(old);
    await sync(connection);
    for (const name of ['Chequing', 'US']) {
      await answerSigns(call, pathOf(connection, name));
      await agree(connection, name);
    }
    const next = async (day: string, id: string) => {
      days(1);
      const usd = posted(`U${id}`, day, '-5.00', 'BOOKS');
      bridge.set.accounts[1]?.transactions.push(usd as never);
      bridge.set.accounts[0]?.transactions.push(posted(`T${id}`, day, '30.00') as never);
      const after = await sync(connection);
      const importBatchId = live(dollars.id).at(-1)?.importBatchId ?? '';
      return { after, importBatchId };
    };
    const { after, importBatchId } = await next('2026-03-11', '2');
    expect(undoneOf(after)).toEqual([]);
    await undo(importBatchId);
    const isIt = { id: importBatchId, committedAt: expect.any(String), hasOthers: true };
    const undone = await sync(connection);
    expect([undoneOf(undone), undoneOf(undone, 'US')]).toEqual([[isIt], [isIt]]);

    const changed: SyncConnection = await answer(connection, true);
    // Its rows are on their way, so only those of the dollars are left.
    const alone = { ...isIt, hasOthers: false };
    expect([undoneOf(changed), undoneOf(changed, 'US')]).toEqual([[], [alone]]);
    days(1);
    await sync(connection);
    await agree(connection);
    expect(amounts(), 'without the five dollars').toEqual([100, -999, -3000]);

    // The first one is back, so only the next one is named. One undone after a change comes by itself.
    const later = await next('2026-03-13', '3');
    await undo(later.importBatchId);
    expect(undoneOf(await sync(connection))).toMatchObject([{ id: later.importBatchId }]);
    expect(undoneOf(await answer(connection, false))).toEqual([]);
  });

  it('names an undone import only for the account whose rows are gone, and at that host', async () => {
    const dollars = addAccount(db, { name: 'Dollars', currency: 'USD' });
    const { connection } = await started(false, posted('T1', '2026-03-09', '30.00'));
    const [{ importBatchId } = expect.fail()] = live();
    const mapping = { to: 'account', accountId: dollars.id };
    await ok('PUT', `${pathOf(connection, 'US')}/mapping`, mapping);
    await sync(connection);
    await answerSigns(call, pathOf(connection, 'US'));
    await agree(connection, 'US');
    const dollarImport = live(dollars.id)[0]?.importBatchId;
    await undo(importBatchId ?? '');
    const undoneOf = (after: SyncConnection) =>
      ['Chequing', 'US'].map((name) => linkOf(after, name).undoneImports);
    const isIt = { id: importBatchId, hasOthers: false };
    expect(undoneOf(await sync(connection))).toMatchObject([[isIt], []]);
    await undo(dollarImport ?? '');
    const both = undoneOf(await sync(connection));
    expect(both[0]).toContainEqual(expect.objectContaining(isIt));
    expect(both[1]?.map(({ id }) => id)).toEqual([dollarImport]);
    await moveTo(connection, 'other.example');
    expect(undoneOf(await sync(connection))).toEqual([[], []]);
  });

  it('names the other imports when it is taken back', async () => {
    const { connection } = await started(false, ...first);
    await answer(connection, true);
    days(1);
    sends(...first, posted('T3', '2026-03-11', '7.00', 'BAKERY'));
    await sync(connection);
    await agree(connection);
    const { importedOtherwise } = linkOf(await answer(connection, false));
    const wrong = live().find(({ amount }) => amount === -700);
    expect(importedOtherwise.map(({ id }) => id)).toEqual([wrong?.importBatchId]);
  });

  it('has a correction of one from before it read as that was, and says so', async () => {
    const { connection } = await started(false, ...first);
    await answer(connection, true);
    days(1);
    sends(first[0] ?? {}, posted('T2', '2026-03-09', '31.00'));
    await sync(connection);
    const { runs } = await agree(connection);
    expect(amounts()).toEqual([1200, 3100]);
    expect(runs[0]?.errors).toMatchObject([
      { code: 'notice', message: expect.stringMatching(/corrected the amount of Cafe/) },
    ]);
  });

  it.each([
    ['4.50', -450],
    ['4.75', -475],
  ])(
    'lets a pending row from before it post the right way round as %s, once',
    async (sent, amount) => {
      const { connection } = await started(false, pending('P1', '2026-03-10', '4.50'));
      await answer(connection, true);
      days(1);
      sends(posted('P1', '2026-03-10', sent));
      await sync(connection);
      const { runs } = await agree(connection);
      expect(live().map((row) => [row.amount, row.status])).toEqual([[amount, 'cleared']]);
      expect(runs[0]?.errors.map(({ message }) => message)).toEqual([
        'Your bank posted Cafe. Its amount is read the way you chose since.',
      ]);
    },
  );
});

describe('a row from before a change that comes in another form', () => {
  const other = posted('T0', '2026-03-09', '1.00', 'KIOSK');
  const lines = () =>
    live()
      .filter(({ originalDescription }) => originalDescription !== 'KIOSK')
      .map(({ amount, status }) => [amount, status]);
  /** The first rows came the wrong way round. The owner deleted the last one, or not, and then said so. */
  const changed = async (row: Sent, isDeleted = false) => {
    const { connection } = await started(false, other, row);
    const id = live().find(({ amount }) => amount !== 100)?.id ?? '';
    if (isDeleted) removeTransaction(db, id);
    await answer(connection, true);
    return { connection, id };
  };
  const next = async (connection: SyncConnection, ...rows: Sent[]) => {
    days(1);
    sends(other, ...rows);
    const after = await sync(connection);
    return linkOf(after).needsCheck ? agree(connection) : after;
  };

  it.each([
    ['its own id and another text', posted('P1', '2026-03-11', '4.50', 'BLUE HERON')],
    ['another id', posted('N1', '2026-03-11', '4.50', 'AUTH HOLD')],
    ['another id and a tip', posted('N1', '2026-03-11', '4.75', 'AUTH HOLD')],
  ])('posts once with %s', async (_, row) => {
    const { connection } = await changed(pending('P1', '2026-03-10', '4.50', 'AUTH HOLD'));
    const { runs } = await next(connection, row);
    expect(lines()).toEqual([[row.amount === '4.75' ? -475 : -450, 'cleared']]);
    expect(runs[0]?.errors.map(({ message }) => message)).toEqual([
      'Your bank posted Auth Hold. Its amount is read the way you chose since.',
    ]);
  });

  it('is there once when the bank gives it another text', async () => {
    const { connection } = await changed(posted('T1', '2026-03-10', '4.50', 'AUTH HOLD'));
    await next(connection, posted('T1', '2026-03-10', '4.50', 'BLUE HERON'));
    expect(lines()).toEqual([[450, 'cleared']]);
  });

  it.each([
    ['a posted one', posted('T1', '2026-03-10', '4.50', 'AUTH HOLD')],
    ['a pending one', pending('T1', '2026-03-10', '4.50', 'AUTH HOLD')],
  ])('stays deleted when it was %s and has another text', async (_, row) => {
    const { connection } = await changed(row, true);
    await next(connection, posted('T1', '2026-03-10', '4.50', 'BLUE HERON'));
    expect(lines()).toEqual([]);
  });

  it.each(['4.50', '4.75'])(
    'is a question when it was deleted while pending and posts as %s under another id',
    async (amount) => {
      const { connection, id } = await changed(pending('P1', '2026-03-10', '4.50'), true);
      const after = await next(connection, posted('N1', '2026-03-11', amount));
      expect(lines()).toEqual([]);
      const now = Math.round(Number(amount) * -100);
      expect(linkOf(after).posted).toMatchObject([{ id, amount: now }]);
      await ok('POST', `${pathOf(connection)}/posted`, { transactionId: id, action: 'add' });
      expect(lines()).toEqual([[now, 'cleared']]);
    },
  );

  it.each(['4.50', '4.75'])('is a question when it posts as %s after ten days', async (amount) => {
    const hold = pending('P1', '2026-03-10', '4.50');
    const { connection, id } = await changed(hold, true);
    for (let day = 0; day < 10; day += 1) await next(connection, hold);
    const after = await next(connection, posted('N1', '2026-03-20', amount));
    expect(linkOf(after).posted).toMatchObject([{ id, amount: Math.round(Number(amount) * -100) }]);
    expect(lines()).toEqual([]);
  });

  it.each([true, false])(
    'is not lost when it posts late, with a day before those asked for again (from before: %s)',
    async (isBefore) => {
      const hold = pending('P1', '2026-03-10', '4.50', 'AUTH HOLD');
      const { connection } = isBefore ? await changed(hold) : await started(true, other, hold);
      const daily = () =>
        posted(`D${Date.now()}`, new Date().toISOString().slice(0, 10), '2.00', 'KIOSK');
      for (let day = 0; day < 10; day += 1) await next(connection, daily(), hold);
      const row = posted('N1', '2026-03-11', '4.50', 'BLUE HERON');
      for (let day = 0; day < 3; day += 1) await next(connection, daily(), row);
      expect(lines()).toEqual([[-450, 'cleared']]);
    },
  );

  it('is a question also when nothing else came with it', async () => {
    const { connection } = await started(false, pending('P1', '2026-03-10', '4.50'));
    const id = live()[0]?.id ?? '';
    removeTransaction(db, id);
    expect(linkOf(await answer(connection, true)).importedOtherwise, 'none to undo').toEqual([]);
    const after = await next(connection, posted('N1', '2026-03-11', '4.50'));
    expect(linkOf(after).posted).toMatchObject([{ id }]);
  });

  it('is not doubled at another host, and one that was deleted stays deleted', async () => {
    const { connection } = await started(
      false,
      ...[other, posted('T1', '2026-03-05', '4.50'), posted('T2', '2026-03-06', '9.00', 'BOOKS')],
    );
    removeTransaction(db, live().find(({ amount }) => amount === 900)?.id ?? '');
    await answer(connection, true);
    await moveTo(connection, 'other.example');
    // Two that are alike are two.
    const twins = ['N1', 'N3'].map((id) => posted(id, '2026-03-05', '-4.50'));
    sends(...twins, posted('N2', '2026-03-06', '-9.00', 'BOOKS'));
    await sync(connection);
    await answer(connection, false, 'other.example');
    await agree(connection);
    expect(lines()).toEqual([
      [-450, 'cleared'],
      [450, 'cleared'],
    ]);
  });

  it('does not hide another purchase of the same amount', async () => {
    const hold = pending('P1', '2026-03-10', '4.50');
    const { connection } = await changed(hold);
    const same = [posted('N1', '2026-03-10', '4.50'), posted('N2', '2026-03-10', '4.50')];
    await next(connection, hold, ...same);
    expect(lines()).toEqual([
      [-450, 'cleared'],
      [-450, 'cleared'],
      [450, 'pending'],
    ]);
  });

  it('does not hide an equal purchase that comes later', async () => {
    const first = posted('T1', '2026-03-10', '4.50');
    const { connection } = await changed(first);
    await next(connection, first, posted('T2', '2026-03-10', '4.50'));
    expect(lines()).toEqual([
      [-450, 'cleared'],
      [450, 'cleared'],
    ]);
  });

  it('follows the bank after it posted, and is named again after a change back', async () => {
    const { connection } = await changed(pending('P1', '2026-03-10', '4.50'));
    await next(connection, posted('P1', '2026-03-10', '4.50'));
    await next(connection, posted('P1', '2026-03-10', '4.75'));
    expect(lines()).toEqual([[-475, 'cleared']]);
    const [{ importBatchId } = expect.fail()] = live();
    const { importedOtherwise } = linkOf(await answer(connection, false));
    expect(importedOtherwise.map(({ id }) => id)).toEqual([importBatchId]);
  });

  it('is there once when all days are read again and the owner had moved it', async () => {
    const first = [other, posted('T1', '2026-03-01', '4.50')];
    const { connection } = await started(false, ...first);
    updateTransactions(db, [live()[0]?.id ?? ''], { date: '2026-02-10' }, 'manual');
    const books = posted('T2', '2026-03-10', '9.00', 'BOOKS');
    await next(connection, ...first.slice(1), books);
    const { importedOtherwise } = linkOf(await answer(connection, true));
    await undo(importedOtherwise[0]?.id);
    await next(connection, ...first.slice(1), books);
    expect(lines()).toEqual([
      [450, 'cleared'],
      [-900, 'cleared'],
    ]);
  });
});
