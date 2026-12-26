import { expect, it } from 'vitest';
import { transactions } from '../../../db/schema/index.ts';
import { randomFor } from '../../../db/seed/index.ts';
import type { UndoPlan } from '../../../shared/imports.ts';
import { addAccount, requester, testApp } from '../../lib/testing.ts';
import { importCalls, statement } from '../imports/testing.ts';

/** Purchases that two files know, each in its own words. The amount tells them apart. */
const purchases = [
  { id: 'K1', day: '2026-03-03', amount: -500, names: ['CAFE LUNA', 'Cafe Luna Toronto'] },
  { id: 'K2', day: '2026-03-09', amount: -700, names: ['ALPHA MART', 'Alpha Mart 12'] },
] as const;
type Purchase = (typeof purchases)[number];
const money = (amount: number) => (amount / 100).toFixed(2);

/** Each purchase once for each of the `ends` of its id. */
const files = {
  statement: (some: readonly Purchase[], ends = ['']) =>
    statement(
      some.flatMap(({ id, day, amount, names }) =>
        ends.map((end): Parameters<typeof statement>[0][number] => [
          `${id}${end}`,
          day,
          money(amount),
          names[0],
        ]),
      ),
    ),
  /** Without ids. */
  list: (some: readonly Purchase[], ends = ['']) => {
    const rows = some.flatMap(({ day, amount, names }) =>
      ends.map(() => [day, names[1], money(amount)].join()),
    );
    return ['Date,Description,Amount', ...rows, ''].join('\n');
  },
};
type Kind = keyof typeof files;
const kinds = Object.keys(files) as Kind[];

/**
 * Imports, deletes, deletes for good, restores and undoes in some order. After each step a purchase is here
 * once at most, and each file that had it says what the owner did with it last, and that of one purchase.
 */
async function walk(seed: string) {
  const random = randomFor(seed);
  const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)] as T;
  const { app, db } = testApp();
  const accountId = addAccount(db).id;
  const { call, upload, rowsOf, decide, commit } = importCalls(() => ({ app, accountId }));
  const change = async (path: string, json: object) =>
    expect((await requester(app, '/api/transactions')('POST', path, json)).status).toBe(200);

  const steps: string[] = [];
  const why = () => `${seed}: ${steps.join(', ')}`;
  /** The files that had each purchase, and whether one that is not here is gone for good. */
  const known = new Map(purchases.map((one) => [one, { by: new Set<Kind>(), isGone: false }]));
  const about = (purchase: Purchase) => known.get(purchase) ?? expect.fail();
  /** Transactions that were added for a purchase that was gone for good. */
  const again = new Set<string>();
  /** The imports in place, with the purchases that such a file had for the first time. */
  const imports: { id: string; kind: Kind; taught: Set<Purchase> }[] = [];
  const find = () => {
    const rows = db.select().from(transactions).all();
    return new Map(
      purchases.map((purchase) => {
        const [row, ...others] = rows.filter(({ amount }) => amount === purchase.amount);
        expect(others, why()).toEqual([]);
        return [purchase, row];
      }),
    );
  };

  const importSome = async () => {
    const [kind, before] = [pick(kinds), find()];
    const some = pick([purchases, purchases.slice(0, 1), purchases.slice(1)]);
    const { id } = await upload(files[kind](some));
    const taken: Purchase[] = [];
    for (const { line, amount, proposal } of await rowsOf(id)) {
      const purchase = some.find((one) => one.amount === amount) ?? expect.fail();
      const { by, isGone } = about(purchase);
      const row = before.get(purchase);
      const isDeleted = row ? row.deletedAt !== null : isGone;
      // Nothing tells that a file means a deleted one that no such file had before.
      const isSkipped = isDeleted && (!by.has(kind) || random() < 0.7);
      if (isSkipped && proposal === 'deleted') continue;
      if (isDeleted) {
        await decide(id, { action: isSkipped ? 'skip' : 'add', rows: { lines: [line] } });
      }
      if (!isSkipped) taken.push(purchase);
    }
    await commit(id);
    steps.push(`${kind} ${imports.length} of ${taken.map((one) => one.id).join('+')}`);
    const after = find();
    for (const purchase of taken) {
      const row = after.get(purchase) ?? expect.fail(why());
      if (!before.get(purchase) && about(purchase).isGone) again.add(row.id);
    }
    imports.push({ id, kind, taught: new Set(taken.filter((one) => !about(one).by.has(kind))) });
    for (const purchase of taken) about(purchase).by.add(kind);
  };

  const undoOne = async () => {
    const one = pick(imports);
    if (!one) return;
    const { blockedBy, edited } = await call<UndoPlan>('GET', `/${one.id}/undo`);
    if (blockedBy.length > 0) return;
    expect(edited, why()).toBe(0);
    const before = find();
    await call('POST', `/${one.id}/undo`, {});
    steps.push(`undo ${imports.indexOf(one)}`);
    imports.splice(imports.indexOf(one), 1);
    const after = find();
    for (const [purchase, row] of before) {
      if (!row) continue;
      const mine = about(purchase);
      if (!after.get(purchase)) {
        mine.isGone = row.deletedAt !== null || again.has(row.id);
        if (!mine.isGone) mine.by.clear();
      } else if (row.deletedAt === null && one.taught.has(purchase)) mine.by.delete(one.kind);
    }
  };

  const changeOne = async () => {
    const [purchase, row] = pick([...find()]);
    if (!row) return;
    const ids = [row.id];
    const step = row.deletedAt === null ? 'delete' : random() < 0.7 ? 'purge' : 'restore';
    if (step === 'delete') await change('/bulk/delete', { target: { kind: 'rows', ids } });
    else await change(step === 'purge' ? '/deleted/purge' : '/bulk/restore', { ids });
    if (step === 'purge') about(purchase).isGone = true;
    steps.push(`${step} ${purchase.id}`);
  };

  while (steps.length < 25) {
    await pick([importSome, changeOne, changeOne, undoOne])();
    const now = find();
    for (const kind of kinds) {
      // The second one of each is always another purchase.
      const rows = await rowsOf((await upload(files[kind](purchases, ['', '-other']))).id);
      for (const purchase of purchases) {
        const { by, isGone } = about(purchase);
        if (!by.has(kind)) continue;
        const row = now.get(purchase);
        const said = rows.filter(({ amount }) => amount === purchase.amount);
        const old = said.flatMap(({ proposal }) => (proposal === 'new' ? [] : [proposal]));
        const isDeleted = row ? row.deletedAt !== null : isGone;
        expect(old, `${why()}: ${kind} of ${purchase.id}`).toHaveLength(1);
        expect(old[0] === 'deleted', `${why()}: ${kind} of ${purchase.id}`).toBe(isDeleted);
      }
    }
  }
  return steps;
}

it('brings back nothing that is gone for good, and has nothing twice, in any order', async () => {
  const steps: string[] = [];
  for (let index = 0; index < 12; index++) steps.push(...(await walk(`bin-${index}`)));
  // Otherwise the walks would show nothing.
  for (const step of ['purge', 'undo', 'restore']) {
    expect(steps.filter((one) => one.startsWith(step)).length, step).toBeGreaterThan(8);
  }
});
