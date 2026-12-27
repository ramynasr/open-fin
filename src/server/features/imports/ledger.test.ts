import { getTableName, type Table } from 'drizzle-orm';
import { expect, it } from 'vitest';
import {
  accounts,
  accountBalanceAnchors as anchors,
  categories,
  importProfiles,
  importTombstones,
  payeeAliases,
  payees,
  tags,
  transactionExternalIds,
  transactions,
  transactionTags,
  transfers,
} from '../../../db/schema/index.ts';
import { randomFor } from '../../../db/seed/index.ts';
import type { ImportAction, ImportRow, UndoPlan } from '../../../shared/imports.ts';
import { saveAnchor } from '../../lib/anchors.ts';
import { quick, seeds } from '../../lib/test-mode.ts';
import { addAccount, addCategory, addPayee, addTag, testApp } from '../../lib/testing.ts';
import { createTransaction, setParts, updateTransactions } from '../../lib/transactions.ts';
import { createRule } from '../rules/service.ts';
import { importCalls, negates, statement } from './testing.ts';

/** All that an import can touch. */
const tables: Table[] = [
  ...[transactions, transactionExternalIds, transactionTags, transfers, importTombstones],
  ...[anchors, accounts, payees, payeeAliases, categories, tags, importProfiles],
];

const shops = ['ALPHA MART', 'BETA CAFE', 'GAMMA PAY', 'DELTA FUEL', 'EPSILON BOOKS'];
const amounts = [-1000, -500, -475, -2000, 12_000];

/** A ledger with a history, imports on top of it, and all of those undone in some order. */
async function tryLedger(seed: string) {
  const random = randomFor(seed);
  const int = (below: number) => Math.floor(random() * below);
  const pick = <T>(values: readonly T[]) => values[int(values.length)] as T;
  const chance = (share: number) => random() < share;
  const times = <T>(count: number, make: (index: number) => T) =>
    Array.from({ length: count }, (_, index) => make(index));
  const day = () => `2026-03-${String(1 + int(20)).padStart(2, '0')}`;
  const money = (amount: number) => (amount / 100).toFixed(2);

  const { app, db } = testApp();
  const own = [addAccount(db).id, addAccount(db, { type: 'credit_card' }).id];
  let accountId = own[0] as string;
  const { call, upload, setUp, confirm, commit, rowsOf, decide } = importCalls(() => ({
    app,
    accountId,
  }));
  const dump = () =>
    Object.fromEntries(
      tables.map((table) => {
        const rows = db.select().from(table).all();
        const plain = rows.map(({ updatedAt: _, ...row }) => JSON.stringify(row));
        return [getTableName(table), plain.sort()];
      }),
    );

  const food = addCategory(db, 'Food').id;
  const moves = addCategory(db, 'Moves', { kind: 'transfer' }).id;
  const trip = addTag(db, 'Trip').id;
  addPayee(db, 'Beta Cafe');
  db.update(payees).set({ defaultCategoryId: food }).run();
  const all = () => db.select().from(transactions).all();
  for (const shop of shops) {
    if (chance(0.5)) continue;
    createRule(db, {
      ...{ name: shop, enabled: true, stopProcessing: false, applyToManual: false, place: 'last' },
      conditions: { payee: { field: 'original', match: 'contains', groups: [[shop]] } },
      actions: {
        ...{ reviewed: chance(0.3) },
        ...(chance(0.6) && { categoryId: pick([food, moves]) }),
        ...(chance(0.4) && { addTagIds: [trip] }),
        ...(chance(0.3) && { excludeFromPlan: chance(0.5) }),
        ...(chance(0.3) && { addNote: 'From a rule' }),
      },
    });
  }
  for (let count = int(8); count > 0; count--) {
    const { id } = createTransaction(
      db,
      {
        ...{ accountId: pick(own), date: day(), amount: pick(amounts) },
        ...(chance(0.5) && { status: 'pending', originalDescription: pick(shops) }),
        ...(chance(0.3) && { categoryId: pick([food, moves]) }),
        ...(chance(0.2) && { tagIds: [trip] }),
      },
      chance(0.5) ? 'manual' : 'import',
    );
    const { amount } = all().find((row) => row.id === id) ?? expect.fail('gone');
    if (chance(0.15)) {
      setParts(db, id, [{ amount: 1, categoryId: food }, { amount: amount - 1 }], 'manual');
    }
    if (chance(0.15)) updateTransactions(db, [id], { deletedAt: '2026-03-30T00:00:00Z' }, 'manual');
  }
  if (chance(0.4)) {
    const source = pick(['manual', 'import'] as const);
    saveAnchor(db, { accountId: pick(own), date: '2026-03-31', balance: 777, source });
  }

  const row = () => {
    const [description, category] = [pick(shops), pick(['', '', 'New > Sub', 'Food'])];
    const [tag, note] = [pick(['', '', 'Trip', 'Fresh']), pick(['', '', 'Noted'])];
    const status = chance(0.2) ? 'Pending' : 'Posted';
    return [day(), description, money(pick(amounts)), category, tag, note, status].join();
  };
  const ids = times(12, (index) => {
    const values = [`K${index}`, day(), money(pick(amounts)), pick(shops)] as const;
    return [...values] as [string, string, string, string];
  });
  const twoStatements = () => {
    const [first, second] = ['00-1', '00-2'].map((account) => {
      const balance = money(int(90_000));
      return statement(
        ids.filter(() => chance(0.3)),
        { account, balance },
      );
    });
    return `${first?.replace('</OFX>', '')}${second?.replace('<OFX>', '')}`;
  };
  const importSome = async () => {
    accountId = pick(own);
    const isOfx = chance(0.5);
    const names = 'Date,Description,Amount,Category,Tags,Notes,Status';
    const text = isOfx ? twoStatements() : `${[names, ...times(2 + int(8), row)].join('\n')}\n`;
    let preview = await upload(text, isOfx ? null : accountId);
    // Both statements can go to one account, with a balance for the same day.
    const target = chance(0.5) ? own : [accountId, accountId];
    const routes = preview.routes.map(({ key, currency }, index) => ({
      ...{ key, currency, accountId: isOfx ? target[index % 2] : accountId },
    }));
    const categories = preview.categories.map(({ path, categoryId }) => ({
      ...{ path, categoryId, create: !categoryId && chance(0.7) },
    }));
    preview = await setUp(preview.id, { routes, categories });
    if (preview.mapping && chance(0.3)) {
      const negate = !negates(preview.mapping);
      preview = await setUp(preview.id, { mapping: { ...preview.mapping, negate } });
    }
    preview = await confirm(preview.id);
    if (preview.blockers.length > 0) return null;
    for (const { line, actions } of (await rowsOf(preview.id)) as ImportRow[]) {
      if (chance(0.7)) continue;
      const action: ImportAction = pick(actions);
      await decide(preview.id, { action, rows: { lines: [line] } });
    }
    await commit(preview.id, chance(0.3) ? { profileName: pick(['Mine', 'Yours']) } : {});
    return preview.id;
  };
  const undo = async (id: string, status = 200) => {
    const response = await app.request(`/api/imports/${id}/undo`, {
      ...{ method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
    });
    expect(response.status, `${seed}: ${await response.text()}`).toBe(status);
  };

  // What came before: one import that stays, and one that was undone after some rows were deleted.
  await importSome();
  const gone = await importSome();
  if (gone) {
    for (const { id } of all().filter((row) => row.importBatchId === gone)) {
      if (chance(0.4)) {
        updateTransactions(db, [id], { deletedAt: '2026-03-30T00:00:00Z' }, 'manual');
      }
    }
    await undo(gone);
  }

  const before = dump();
  const done: string[] = [];
  for (let count = 1 + int(4); count > 0; count--) {
    const id = await importSome();
    if (id) done.push(id);
  }
  const changed = JSON.stringify(dump()) !== JSON.stringify(before);
  const left = new Set(done);
  while (left.size > 0) {
    const id = pick([...left]);
    const { blockedBy, edited } = await call<UndoPlan>('GET', `/${id}/undo`);
    if (blockedBy.some((other) => left.has(other.id))) await undo(id, 409);
    else {
      expect(edited, `${seed}: nobody worked on these`).toBe(0);
      await undo(id);
      left.delete(id);
    }
  }
  expect(dump(), seed).toEqual(before);
  return { imports: done.length, changed };
}

it('is as it was once all imports are undone, in any order', { timeout: 180_000 }, async () => {
  let [imports, changed] = [0, 0];
  for (const index of seeds(30)) {
    const result = await tryLedger(`ledger-${index}`);
    imports += result.imports;
    changed += Number(result.changed);
  }
  // Otherwise the ledgers would show nothing.
  expect(imports).toBeGreaterThan(quick ? 0 : 60);
  expect(changed).toBeGreaterThan(quick ? 0 : 25);
});
