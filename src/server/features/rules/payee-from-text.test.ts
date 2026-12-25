import { eq } from 'drizzle-orm';
import { beforeEach, expect, it } from 'vitest';
import type { Database } from '../../../db/client.ts';
import { payees, transactions } from '../../../db/schema/index.ts';
import type { RuleItem } from '../../../shared/rules.ts';
import type { DraftTransaction } from '../../lib/hooks.ts';
import {
  addAccount,
  addPayee,
  addTransaction,
  createTestDb,
  requester,
  testApp,
} from '../../lib/testing.ts';
import { replacePayees, updatePayee } from '../payees/service.ts';
import { runOnDrafts } from './run.ts';

let db: Database;
let call: ReturnType<typeof requester>;
let accountId = '';

beforeEach(() => {
  db = createTestDb();
  call = requester(testApp({ db }).app, '/api/rules');
  accountId = addAccount(db).id;
});

const conditions = {
  payee: { field: 'original', match: 'starts_with', groups: [['Sent']] },
};
const add = async (values: object = {}): Promise<RuleItem> => {
  const rule = { conditions, actions: { payeeFromText: true }, ...values };
  const { status, body } = await call('POST', '', rule);
  expect(status, JSON.stringify(body)).toBe(201);
  return body;
};
const addRow = (originalDescription: string, payeeName = 'As it was') => {
  const known = db.select().from(payees).where(eq(payees.name, payeeName)).get();
  const payeeId = (known ?? addPayee(db, payeeName)).id;
  return addTransaction(db, { accountId, amount: -500, originalDescription, payeeId }).id;
};
const payeeOf = (id: string) =>
  db
    .select({ name: payees.name })
    .from(transactions)
    .innerJoin(payees, eq(payees.id, transactions.payeeId))
    .where(eq(transactions.id, id))
    .get()?.name;
const payeeNames = () =>
  db
    .select()
    .from(payees)
    .all()
    .map(({ name }) => name)
    .sort();
const run = async (ruleId?: string) => {
  const { body } = await call('POST', '/preview', { ruleId });
  const applied = await call('POST', '/apply', { ruleId, token: body.token });
  expect(applied.status, JSON.stringify(applied.body)).toBe(200);
  return body;
};
async function importing(...texts: string[]) {
  const drafts = texts.map(
    (originalDescription): DraftTransaction => ({
      ...{ accountId, date: '2026-03-10', amount: -500, originalDescription },
      ...{ payeeName: 'As it was', tagIds: [], status: 'cleared' },
    }),
  );
  await runOnDrafts(db, drafts);
  return drafts.map(({ payeeName }) => payeeName);
}

it('shows the payee in the preview, and then gives it to what is there', async () => {
  const [robin, alone] = [addRow('SENT ROBIN PUFFIN K7P2QX'), addRow('SENT')];
  const { id } = await add();
  const preview = await run(id);
  expect(preview).toMatchObject({ matched: 2, changed: 1 });
  expect(preview.samples[0]).toMatchObject({
    transactionId: robin,
    changes: { payeeName: 'Robin Puffin' },
    by: { payee: id },
  });
  expect([payeeOf(robin), payeeOf(alone)]).toEqual(['Robin Puffin', 'As it was']);
  expect((await run(id)).changed).toBe(0);
});

it('makes no payee of a rest that is empty, one character or a code', async () => {
  for (const text of ['SENT', 'SENT R', 'SENT K7P2QX', 'SENT 4510123412341234']) addRow(text);
  await add();
  expect((await run()).changed).toBe(0);
  expect(payeeNames()).toEqual(['As it was']);
});

it('takes the payee there is, whatever its case and accents', async () => {
  addPayee(db, 'ÉLOÏSE heron');
  const rows = ['SENT ELOISE HERON K7P2QX', 'SENT ÉLOÏSE HERON', 'SENT Eloïse Heron'].map((text) =>
    addRow(text),
  );
  await add();
  await run();
  expect(rows.map(payeeOf)).toEqual(rows.map(() => 'ÉLOÏSE heron'));
  expect(payeeNames()).toEqual(['As it was', 'ÉLOÏSE heron']);
  expect(await importing('SENT ELOISE HERON')).toEqual(['ÉLOÏSE heron']);
});

it('prefers the payee with the very name to one with other accents', async () => {
  for (const name of ['Élan', 'Elan']) addPayee(db, name);
  await add();
  expect(await importing('SENT ELAN', 'SENT ÉLAN')).toEqual(['Elan', 'Élan']);
});

it('makes one payee of names that are new and differ by accents', async () => {
  await add();
  expect(await importing('SENT ÉLOÏSE HERON', 'SENT ELOISE HERON')).toEqual([
    'Éloïse Heron',
    'Éloïse Heron',
  ]);
  const rows = [addRow('SENT ÉLOÏSE HERON'), addRow('SENT ELOISE HERON')];
  await run();
  expect(new Set(rows.map(payeeOf)).size).toBe(1);
  expect(payeeNames()).toHaveLength(2);
});

it('does not bring back a payee that was merged into another', async () => {
  const [old, kept] = [addPayee(db, 'Robin Puffin'), addPayee(db, 'Robin')];
  replacePayees(db, [old.id], kept.id);
  await add();
  expect(await importing('SENT ROBIN PUFFIN K7P2QX')).toEqual(['Robin']);
});

it('does not bring back the name that a payee had before', async () => {
  const { id } = addPayee(db, 'Robin Puffin');
  updatePayee(db, id, { name: 'Robin at work' });
  await add();
  expect(await importing('SENT ROBIN PUFFIN K7P2QX')).toEqual(['Robin at work']);
});

it('leaves a payee set by hand, and goes from the top down like other rules', async () => {
  const known = addPayee(db, 'My own');
  const values = { accountId, amount: -500, originalDescription: 'SENT ROBIN PUFFIN' };
  const row = addTransaction(db, { ...values, payeeId: known.id });
  db.update(transactions)
    .set({ manualFields: ['payee'] })
    .where(eq(transactions.id, row.id))
    .run();
  await add();
  await add({ actions: { payeeName: 'Somebody' } });
  expect(await run()).toMatchObject({ kept: 1, changed: 0 });
  // Where the first finds no name, the next one names the payee.
  expect(await importing('SENT ROBIN PUFFIN', 'SENT K7P2QX')).toEqual(['Robin Puffin', 'Somebody']);
});

it('is refused where no payee can follow, or with a name of its own', async () => {
  const contains = { payee: { ...conditions.payee, match: 'contains' } };
  const actions = { payeeFromText: true };
  for (const values of [
    { conditions: contains, actions },
    { conditions: { amount: { direction: 'in' } }, actions },
    { conditions, actions: { ...actions, payeeName: 'Somebody' } },
  ]) {
    expect((await call('POST', '', values)).status).toBe(400);
  }
  const { id, version } = await add();
  const changed = await call('PATCH', `/${id}`, { conditions: contains, version });
  expect([changed.status, changed.body.error.code]).toEqual([422, 'payee_not_in_text']);
});
