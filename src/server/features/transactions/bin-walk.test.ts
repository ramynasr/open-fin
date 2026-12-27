import { expect, it } from 'vitest';
import { transactions } from '../../../db/schema/index.ts';
import { randomFor } from '../../../db/seed/index.ts';
import type { UndoPlan } from '../../../shared/imports.ts';
import { quick } from '../../lib/test-mode.ts';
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

/** What an own export has of a purchase: the row that it was then, and the words of which file. */
interface Exported {
  id: string;
  accountId: string;
  kind: Kind;
}

/** What the files are known to have of a purchase that was not forgotten since. */
interface About {
  /** The files that had it in the usual account. */
  by: Set<Kind>;
  /** What an own export can call it. */
  ids: Set<string>;
  /** Whether it came from an own export. Then one with another id is another purchase. */
  isOwn: boolean;
  /** Whether one that is not here is gone for good. */
  isGone: boolean;
}

/** How a walk begins. Few get this far by chance, and each has gone wrong. */
const openings = [
  [],
  ['list', 'export', 'undo', 'list', 'delete', 'purge', 'list'],
  ['statement', 'list', 'move', 'delete', 'purge', 'statement', 'move'],
  ['statement', 'delete', 'purge', 'statement', 'move', 'keep', 'delete', 'purge'],
] as const;
type Step = (typeof openings)[number][number];

/**
 * Imports, exports, moves, deletes, deletes for good, restores and undoes in some order. After each step a
 * purchase is here once at most, and each file that had it, an own export too, says what the owner did
 * with it last, and that of one purchase.
 */
async function walk(seed: string, opening: readonly Step[], length = 25) {
  const random = randomFor(seed);
  const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)] as T;
  const { app, db } = testApp();
  const accountId = addAccount(db).id;
  const other = addAccount(db, { name: 'Other' }).id;
  const { call, upload, rowsOf, decide, commit, undo } = importCalls(() => ({ app, accountId }));
  const send = async (method: string, path: string, json: object) =>
    expect((await requester(app, '/api/transactions')(method, path, json)).status).toBeLessThan(
      300,
    );

  const steps: string[] = [];
  const why = () => `${seed}: ${steps.join(', ')}`;
  const nothing = (): About => ({ by: new Set(), ids: new Set(), isOwn: false, isGone: false });
  const known = new Map(purchases.map((one) => [one, nothing()]));
  const about = (purchase: Purchase) => known.get(purchase) ?? expect.fail();
  /** Transactions that were added for a purchase that was gone for good. */
  const again = new Set<string>();
  /** The imports in place, the rows each added, and how to forget what it was the first to say of a purchase. */
  const imports: { id: string; added: Set<string>; taught: Map<Purchase, () => void> }[] = [];
  const exports: { text: string; rows: Map<Purchase, Exported> }[] = [];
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
  const isDeleted = (purchase: Purchase, row: { deletedAt: string | null } | undefined) =>
    row ? row.deletedAt !== null : about(purchase).isGone;
  /** Whether an own export says for sure which purchase it means. */
  const isKnown = (purchase: Purchase, own: Exported) => {
    const { by, ids, isOwn } = about(purchase);
    return ids.has(own.id) || (!isOwn && own.accountId === accountId && by.has(own.kind));
  };

  /** All of an opening is about both, and takes both. */
  const importSome = async (from: Kind | 'own', isOpening = false) => {
    const [own, before] = [from === 'own' ? pick(exports) : undefined, find()];
    const kind = from === 'own' ? pick(kinds) : from;
    const some = own
      ? [...own.rows.keys()]
      : isOpening
        ? purchases
        : pick([purchases, purchases.slice(0, 1), purchases.slice(1)]);
    const { id } = await (own ? upload(own.text, null) : upload(files[kind](some)));
    const taken: { purchase: Purchase; proposal: string }[] = [];
    for (const { line, amount, proposal, rowNotes } of await rowsOf(id)) {
      const purchase = some.find((one) => one.amount === amount) ?? expect.fail();
      const row = before.get(purchase);
      const isAway = row !== undefined && row.accountId !== accountId;
      const it = own?.rows.get(purchase);
      // Nothing tells that a file means one that is deleted or moved when no such file had it before.
      const isClear = it
        ? isKnown(purchase, it) ||
          (it.accountId === accountId &&
            !isAway &&
            !isDeleted(purchase, row) &&
            !(row && about(purchase).isOwn))
        : about(purchase).by.has(kind) || (!isAway && !isDeleted(purchase, row));
      const isWanted =
        !isDeleted(purchase, row) || (rowNotes.length === 0 && (isOpening || random() < 0.6));
      if (isClear && isWanted) taken.push({ purchase, proposal });
      if (proposal === 'duplicate') continue;
      const action = isClear && isWanted ? (proposal === 'match' ? 'match' : 'add') : 'skip';
      await decide(id, { action, rows: { lines: [line] } });
    }
    await commit(id);
    const names = taken.map(({ purchase }) => purchase.id).join('+');
    steps.push(`${own ? `own ${exports.indexOf(own)}` : kind} as ${id.slice(-4)} of ${names}`);
    const [after, taught] = [find(), new Map<Purchase, () => void>()];
    const added = new Set<string>();
    for (const { purchase, proposal } of taken) {
      const row = after.get(purchase) ?? expect.fail(why());
      const mine = about(purchase);
      const isNew = !before.get(purchase);
      if (isNew && mine.isGone) again.add(row.id);
      if (isNew) mine.ids.add(row.id);
      if (isNew) added.add(row.id);
      const it = own?.rows.get(purchase);
      // One that is known already teaches nothing new, and neither does one that comes back.
      if (it && !isNew && proposal !== 'match') continue;
      const words = it ? it.kind : kind;
      const [hasWords, hasId] = [mine.by.has(words), !it || mine.ids.has(it.id)];
      mine.by.add(words);
      if (it) mine.ids.add(it.id);
      if (it) mine.isOwn = true;
      taught.set(purchase, () => {
        if (!hasWords) mine.by.delete(words);
        if (it && !hasId) mine.ids.delete(it.id);
      });
    }
    imports.push({ id, added, taught });
  };

  const undoOne = async (keeps = random() < 0.5) => {
    const one = pick(imports);
    if (!one) return;
    const { blockedBy, edited } = await call<UndoPlan>('GET', `/${one.id}/undo`);
    if (blockedBy.length > 0) return;
    const before = find();
    // Only a move is work on it here.
    const choice = edited > 0 ? (keeps ? 'keep' : 'remove') : undefined;
    await undo(one.id, choice);
    steps.push(`${choice === 'keep' ? 'keep' : 'undo'} ${one.id.slice(-4)}`);
    imports.splice(imports.indexOf(one), 1);
    const after = find();
    for (const [purchase, row] of before) {
      // What the owner deleted stays known by all.
      if (!row || row.deletedAt !== null) {
        if (row && !after.get(purchase)) about(purchase).isGone = true;
        continue;
      }
      const isLeft = after.get(purchase) !== undefined;
      // One that this import added and that the owner kept goes on being known by all.
      if (isLeft && one.added.has(row.id)) {
        expect(choice, why()).toBe('keep');
        continue;
      }
      if (isLeft || again.has(row.id)) one.taught.get(purchase)?.();
      else known.set(purchase, nothing());
      if (!isLeft) about(purchase).ids.delete(row.id);
    }
  };

  const change = async (
    step: 'delete' | 'purge' | 'restore' | 'move',
    some: readonly Purchase[] = purchases,
  ) => {
    for (const [purchase, row] of find()) {
      if (!row || !some.includes(purchase)) continue;
      const ids = [row.id];
      if (step === 'move') {
        const to = row.accountId === other ? accountId : other;
        await send('PATCH', `/${row.id}`, { accountId: to });
      } else if (step === 'delete') {
        await send('POST', '/bulk/delete', { target: { kind: 'rows', ids } });
      } else await send('POST', step === 'purge' ? '/deleted/purge' : '/bulk/restore', { ids });
      if (step === 'purge') about(purchase).isGone = true;
      steps.push(`${step} ${purchase.id}`);
    }
  };
  const changeOne = async () => {
    // Mostly the same one, as the long stories are those that go wrong.
    const [purchase, row] = pick([...find()].slice(0, random() < 0.7 ? 1 : 2));
    const inBin = ['purge', 'purge', 'restore'] as const;
    if (row) await change(pick(row.deletedAt ? inBin : (['delete', 'move'] as const)), [purchase]);
  };

  const exportAll = async () => {
    const rows = new Map(
      [...find()].flatMap(([purchase, row]): [Purchase, Exported][] => {
        if (!row || row.deletedAt) return [];
        const kind = row.originalDescription === purchase.names[0] ? 'statement' : 'list';
        return [[purchase, { id: row.id, accountId: row.accountId, kind }]];
      }),
    );
    if (rows.size === 0) return;
    const text = await (await app.request('/api/transactions/export')).text();
    // An old one is as good as a new one, and three are enough to look at after each step.
    const place = exports.length < 3 ? exports.length : Math.floor(random() * 3);
    exports[place] = { text, rows };
    steps.push(`export ${place} of ${[...rows.keys()].map(({ id }) => id).join('+')}`);
  };

  const check = async () => {
    const now = find();
    const expectOne = (purchase: Purchase, said: string[], from: string) => {
      const old = said.filter((proposal) => proposal !== 'new');
      const where = `${why()}: ${from} of ${purchase.id}`;
      expect(old, where).toHaveLength(1);
      expect(old[0] === 'deleted', where).toBe(isDeleted(purchase, now.get(purchase)));
    };
    const saysOf = async ({ id }: { id: string }) =>
      Map.groupBy(await rowsOf(id), ({ amount }) => amount);
    for (const kind of kinds) {
      // The second one of each is always another purchase.
      const said = await saysOf(await upload(files[kind](purchases, ['', '-other'])));
      for (const one of purchases) {
        const proposals = said.get(one.amount)?.map(({ proposal }) => proposal) ?? [];
        if (about(one).by.has(kind)) expectOne(one, proposals, kind);
      }
    }
    for (const [place, { text, rows }] of exports.entries()) {
      const said = await saysOf(await upload(text, null));
      for (const [one, own] of rows) {
        const proposals = said.get(one.amount)?.map(({ proposal }) => proposal) ?? [];
        if (isKnown(one, own)) expectOne(one, proposals, `own ${place}`);
      }
    }
  };

  for (const step of opening) {
    if (step === 'export') await exportAll();
    else if (step === 'undo' || step === 'keep') await undoOne(step === 'keep');
    else if (step === 'list' || step === 'statement') await importSome(step, true);
    else await change(step);
    await check();
  }
  const importAny = () => importSome(exports.length > 0 && random() < 0.35 ? 'own' : pick(kinds));
  while (steps.length < length) {
    const had = steps.length;
    const changes = [changeOne, changeOne, changeOne, changeOne];
    await pick([...changes, importAny, importAny, () => undoOne(), exportAll])();
    if (steps.length > had) await check();
  }
  return steps;
}

// It takes some 10 s, and several times that on a slow machine.
it('brings back nothing that is gone for good, and has nothing twice, in any order', {
  timeout: 120_000,
}, async () => {
  const steps: string[] = [];
  const histories = quick ? openings.length : 16;
  for (let index = 0; index < histories; index++) {
    steps.push(...(await walk(`bin-${index}`, openings[index % openings.length] ?? [])));
  }
  // Otherwise the walks would show nothing.
  for (const step of ['purge', 'undo', 'keep', 'restore', 'move', 'export', 'own']) {
    const count = steps.filter((one) => one.startsWith(step)).length;
    const minimum = step === 'keep' ? 3 : 8;
    expect(count, step).toBeGreaterThan(quick ? 0 : minimum);
  }
});
