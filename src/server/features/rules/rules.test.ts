import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../../../db/client.ts';
import { rules } from '../../../db/schema/index.ts';
import { mostRules, type RuleItem } from '../../../shared/rules.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
  createTestDb,
  heardDuring,
  requester,
  testApp,
} from '../../lib/testing.ts';

let db: Database;
let call: ReturnType<typeof requester>;
let send: ReturnType<typeof requester>;
let [accountId, food, fun, tagId] = ['', '', '', ''];

beforeEach(() => {
  db = createTestDb();
  const test = testApp({ db });
  call = requester(test.app, '/api/rules');
  send = requester(test.app, '/api');
  accountId = addAccount(db).id;
  food = addCategory(db, 'Food').id;
  fun = addCategory(db, 'Fun').id;
  tagId = addTag(db, 'Trip').id;
});

const looksFor = (word: string) => ({
  payee: { field: 'original', match: 'contains', groups: [[word]] },
});
const lune = () => ({ conditions: looksFor('lune'), actions: { categoryId: food } });
const add = async (values: object): Promise<RuleItem> => {
  const { status, body } = await call('POST', '', values);
  expect(status, JSON.stringify(body)).toBe(201);
  return body;
};
const list = async (): Promise<RuleItem[]> => (await call('GET', '')).body;
const versionOf = async (id: string | undefined) =>
  (await list()).find((rule) => rule.id === id)?.version ?? '';
/** Changes a rule as it is now. */
const patch = async (id: string | undefined, changes: object) =>
  call('PATCH', `/${id}`, { ...changes, version: await versionOf(id) });
const move = async (id: string | undefined, after: string | null | undefined) =>
  call('POST', `/${id}/move`, { after, version: await versionOf(id) });
const names = async () => (await list()).map(({ name }) => name);
const bakery = (values: object = {}) =>
  addTransaction(db, {
    ...{ accountId, amount: -450, originalDescription: 'BAKERY LUNE 12', ...values },
  }).id;

describe('keeping rules', () => {
  it('adds, changes and deletes one', async () => {
    const rule = await add({ ...lune(), name: ' Bakery ' });
    expect(rule).toEqual({
      ...{ id: rule.id, name: 'Bakery', ...lune(), enabled: true, stopProcessing: false },
      ...{ applyToManual: false, matchCount: 0, lastMatchedAt: null, problems: [] },
      version: rule.version,
    });
    const changed = await patch(rule.id, { enabled: false });
    expect(changed.body).toEqual({ ...rule, enabled: false });
    expect(await list()).toEqual([changed.body]);
    expect((await call('DELETE', `/${rule.id}`)).status).toBe(204);
    expect(await list()).toEqual([]);
    expect((await patch(rule.id, { enabled: true })).status).toBe(404);
    expect((await call('DELETE', `/${rule.id}`)).status).toBe(404);
  });

  it('refuses one without conditions, without actions, or for records that are gone', async () => {
    const gone = '01900000-0000-7000-8000-000000000000';
    const refused = async (values: object) => {
      const { status, body } = await call('POST', '', { ...lune(), ...values });
      return [status, body.error.code];
    };
    expect(await refused({ conditions: {} })).toEqual([400, 'validation']);
    expect(await refused({ actions: {} })).toEqual([400, 'validation']);
    expect(await refused({ conditions: { accountIds: [gone] } })).toEqual([422, 'account_gone']);
    expect(await refused({ actions: { categoryId: gone } })).toEqual([422, 'category_gone']);
    expect(await refused({ actions: { addTagIds: [tagId, gone] } })).toEqual([422, 'tag_gone']);
    const { id } = await add(lune());
    for (const change of [{ actions: {} }, { actions: { addTagIds: [] } }]) {
      expect((await patch(id, change)).body.error.code).toBe('no_action');
    }
  });

  it('refuses a change to a rule as it is no longer, and one that does not say', async () => {
    const seen = await add({ ...lune(), name: 'Bread' });
    const others = await add({ ...lune(), conditions: looksFor('moon') });
    const elsewhere = { conditions: { ...lune().conditions, accountIds: [accountId] } };
    expect((await patch(seen.id, elsewhere)).status).toBe(200);
    const stale = { conditions: looksFor('moon'), version: seen.version };
    for (const { path, method, json } of [
      { method: 'PATCH', path: '', json: stale },
      { method: 'PATCH', path: '', json: { enabled: false, version: seen.version } },
      { method: 'POST', path: '/move', json: { after: others.id, version: seen.version } },
    ]) {
      const { status, body } = await call(method, `/${seen.id}${path}`, json);
      expect([status, body.error.code]).toEqual([409, 'rule_changed']);
      const { version: _, ...unsaid } = json;
      expect((await call(method, `/${seen.id}${path}`, unsaid)).status).toBe(400);
    }
    expect(await list()).toMatchObject([{ id: seen.id, ...elsewhere, enabled: true }, {}]);

    // What the form does not hold leaves the version as it is: the switch, the place and the counts.
    const { version } = (await list())[0] as RuleItem;
    bakery();
    await patch(seen.id, { enabled: false });
    await patch(seen.id, { enabled: true });
    await move(seen.id, others.id);
    const { body } = await call('POST', '/preview', {});
    await call('POST', '/apply', { token: body.token });
    expect((await list())[1]).toMatchObject({ id: seen.id, version, matchCount: 1 });
    // And a new name of the payee, a tag that is gone and the like are changes.
    await patch(seen.id, { actions: { addTagIds: [tagId], categoryId: food } });
    const before = await versionOf(seen.id);
    await send('DELETE', `/tags/${tagId}`);
    expect(await versionOf(seen.id)).not.toBe(before);
  });

  it.each([
    ['its name', { name: 'Bread' }],
    ['whether it stops the others', { stopProcessing: true }],
    ['whether it is for entries by hand', { applyToManual: true }],
    ['what it looks for', { conditions: looksFor('moon') }],
    ['what it does', { actions: { reviewed: true } }],
  ])('refuses an outdated form after a change elsewhere to %s', async (_, elsewhere) => {
    const seen = await add(lune());
    expect((await patch(seen.id, elsewhere)).status).toBe(200);
    const { status, body } = await call('PATCH', `/${seen.id}`, {
      ...{ name: '', ...lune(), stopProcessing: false, applyToManual: false },
      version: seen.version,
    });
    expect([status, body.error?.code]).toEqual([409, 'rule_changed']);
    expect(await list()).toMatchObject([elsewhere]);
  });

  it('has room for a limited number', async () => {
    const values = { name: 'R', conditions: {}, actions: {} };
    db.insert(rules)
      .values(Array.from({ length: mostRules - 1 }, () => values))
      .run();
    await add(lune());
    const { status, body } = await call('POST', '', lune());
    expect([status, body.error.code]).toEqual([422, 'too_many_rules']);
  });

  it('puts a new one last or first, and moves one at a time', async () => {
    for (const name of ['b', 'c']) await add({ ...lune(), name });
    await add({ ...lune(), name: 'a', place: 'first' });
    expect(await names()).toEqual(['a', 'b', 'c']);
    const [a, b, c] = (await list()).map(({ id }) => id);
    // Two windows that both still show a, b, c: the second move does not undo the first.
    await move(c, null);
    await move(a, b);
    expect(await names()).toEqual(['c', 'b', 'a']);
    await call('DELETE', `/${b}`);
    expect((await move(c, b)).body.error.code).toBe('order_changed');
    expect((await move(b, null)).status).toBe(404);
    expect((await move(c, c)).status).toBe(422);
    expect(await names()).toEqual(['c', 'a']);
  });

  it('shows what is wrong with one, and never runs it on everything', async () => {
    const id = bakery();
    const other = addAccount(db, { name: 'Old card' });
    const forOther = await add({ ...lune(), conditions: { accountIds: [other.id] } });
    await send('DELETE', `/accounts/${other.id}`, { name: 'Old card' });
    const broken = await add(lune());
    db.$client.prepare(`update rules set conditions = '{"payee"' where id = ?`).run(broken.id);
    const empty = await add(lune());
    db.update(rules)
      .set({ conditions: {} as never })
      .where(eq(rules.id, empty.id))
      .run();
    expect((await list()).map(({ id, problems }) => [id, problems])).toEqual([
      [forOther.id, ['account_gone']],
      [broken.id, ['unreadable']],
      [empty.id, ['unreadable']],
    ]);
    expect((await call('POST', '/preview', {})).body).toMatchObject({ matched: 0, samples: [] });
    // Other pages read the rules as well.
    const payee = addPayee(db, 'Lune').id;
    expect((await send('PATCH', `/payees/${payee}`, { name: 'Luna' })).status).toBe(204);
    expect((await call('DELETE', `/${broken.id}`)).status).toBe(204);
    expect(id).toBeTruthy();
  });

  it('is counted where a category, tag or payee is about to be deleted', async () => {
    const payee = addPayee(db, 'Bakery').id;
    const actions = { categoryId: food, addTagIds: [tagId], payeeName: 'bakery' };
    const { id } = await add({ ...lune(), actions });
    for (const path of [`/tags/${tagId}`, `/payees/${payee}`, `/categories/${food}`]) {
      expect((await send('GET', `${path}/usage`)).body.rules, path).toBe(1);
    }
    await send('DELETE', `/tags/${tagId}`);
    await send('DELETE', `/payees/${payee}`);
    expect((await list())[0]).toMatchObject({ id, actions: { categoryId: food, addTagIds: [] } });
    await patch(id, { actions: { addNote: 'x' } });
    expect((await send('GET', `/categories/${food}/usage`)).body.rules).toBe(0);
  });
});

describe('a run over what is there', () => {
  const preview = async (body: object = {}) => (await call('POST', '/preview', body)).body;
  const apply = async (body: object = {}) => {
    const { token } = await preview(body);
    return call('POST', '/apply', { ...body, token });
  };
  const read = async (id: string) => (await send('GET', `/transactions/${id}`)).body;

  it('makes the changes of the preview, and counts and tells about them', async () => {
    const ids = [bakery(), bakery()];
    bakery({ categoryId: food });
    const { id: ruleId } = await add(lune());
    const seen = await preview();
    expect(seen).toMatchObject({ matched: 3, changed: 2, kept: 0, partly: 0, unchanged: 1 });
    expect(seen.samples).toHaveLength(3);
    expect(seen.samples[0]).toMatchObject({
      ...{ changes: { categoryId: food }, by: { category: ruleId }, currency: 'CAD' },
    });
    expect((await list())[0], 'a preview is no run').toMatchObject({ matchCount: 0 });

    const heard = await heardDuring(() => call('POST', '/apply', { token: seen.token }));
    expect(heard).toEqual([ids.toSorted()]);
    expect(await read(ids[0] as string)).toMatchObject({ categoryId: food });
    expect((await list())[0]).toMatchObject({ matchCount: 2 });
    expect((await list())[0]?.lastMatchedAt).toMatch(/^\d{4}-/);
    expect((await apply()).body).toMatchObject({ matched: 3, changed: 0 });
    expect((await list())[0], 'nothing was left to do').toMatchObject({ matchCount: 2 });
  });

  it('is refused when something changed since the preview', async () => {
    bakery();
    const rule = await add(lune());
    const { token } = await preview();
    const second = bakery();
    const late = await call('POST', '/apply', { token });
    expect([late.status, late.body.error.code]).toEqual([409, 'preview_outdated']);
    expect(await read(second)).toMatchObject({ categoryId: null });
    const next = await preview();
    expect(next.changed).toBe(2);
    await patch(rule.id, { actions: { categoryId: fun } });
    expect((await call('POST', '/apply', { token: next.token })).status).toBe(409);
  });

  it('is refused when it would replace something else than the preview showed', async () => {
    const moves = addCategory(db, 'Moves', { kind: 'transfer' }).id;
    const id = bakery({ categoryId: fun });
    await add({ ...lune(), actions: { categoryId: food, excludeFromPlan: true } });
    const all = { overwriteManual: true };
    const seen = await preview(all);
    expect(seen.samples[0].changes).toEqual({ categoryId: food, excludeFromPlan: true });
    await send('PATCH', `/transactions/${id}`, { categoryId: moves });
    const late = await call('POST', '/apply', { ...all, token: seen.token });
    expect([late.status, late.body.error.code]).toEqual([409, 'preview_outdated']);
    expect(await read(id)).toMatchObject({ categoryId: moves, excludeFromReports: true });

    // The answer to another question, even where both would now make the same changes.
    const other = await preview();
    for (const { body, status } of [
      { body: { ...all, token: other.token }, status: 409 },
      { body: { token: (await preview(all)).token }, status: 409 },
      { body: { ...all, token: (await preview(all)).token }, status: 200 },
    ]) {
      expect((await call('POST', '/apply', body)).status).toBe(status);
    }
  });

  it('goes on from a draft to the rule it is saved as', async () => {
    const id = bakery();
    const draft = { ...lune(), name: 'Bread' };
    const { token } = await preview({ draft });
    const rule = await add(draft);
    expect((await call('POST', '/apply', { ruleId: rule.id, token })).status).toBe(200);
    expect(await read(id)).toMatchObject({ categoryId: food });
  });

  it('leaves alone what the owner set, unless asked, field by field', async () => {
    const byHand = bakery();
    await send('PATCH', `/transactions/${byHand}`, { categoryId: fun });
    const same = bakery();
    await send('PATCH', `/transactions/${same}`, { categoryId: fun, tagIds: [tagId] });
    await add({ ...lune(), actions: { categoryId: food, addTagIds: [tagId] } });
    const { body } = await apply();
    expect(body).toEqual({ matched: 2, changed: 1, partly: 1, kept: 1, unchanged: 0 });
    expect(await read(byHand)).toMatchObject({ categoryId: fun, tagIds: [tagId] });
    expect((await apply({ overwriteManual: true })).body).toMatchObject({ changed: 2, kept: 0 });
    expect(await read(byHand)).toMatchObject({ categoryId: food });
  });

  it('leaves out splits, their parts, and what is deleted', async () => {
    const { id } = addTransaction(db, {
      ...{ accountId, amount: -900, originalDescription: 'LUNE' },
      parts: [{ amount: -400, categoryId: fun }, { amount: -500 }],
    });
    await send('DELETE', `/transactions/${bakery()}`);
    await add({ ...lune(), actions: { categoryId: food, reviewed: true } });
    expect((await apply({ overwriteManual: true })).body).toMatchObject({ matched: 0 });
    expect(await read(id)).toMatchObject({ reviewed: false, parts: [{ categoryId: fun }, {}] });
  });

  it('lets the exclusions a rule names win over those of a transfer', async () => {
    const moves = addCategory(db, 'Moves', { kind: 'transfer' }).id;
    const id = bakery();
    await add({ ...lune(), actions: { categoryId: moves, excludeFromPlan: false } });
    await apply();
    expect(await read(id)).toMatchObject({
      ...{ categoryId: moves, excludeFromPlan: false, excludeFromReports: true },
      derivedExclusions: ['excludeFromReports'],
    });
  });

  it('adds a payee once, and finds one that is there', async () => {
    const { id: known } = addPayee(db, 'Bakery');
    const ids = [bakery(), bakery()];
    await add({ ...lune(), actions: { payeeName: 'BAKERY' } });
    await apply();
    for (const id of ids) expect(await read(id)).toMatchObject({ payeeId: known });
    await patch((await list())[0]?.id, { actions: { payeeName: 'Moon' } });
    await apply();
    const [one, two] = [await read(ids[0] as string), await read(ids[1] as string)];
    expect(one.payeeName).toBe('Moon');
    expect(two.payeeId).toBe(one.payeeId);
    // A merge or a new name reaches the rule, or it would bring the old one back.
    await send('POST', '/payees/merge', { fromIds: [one.payeeId], toId: known });
    expect((await list())[0]?.actions).toEqual({ payeeName: 'Bakery' });
  });

  it('shows what one rule would do before it is saved, in its place among the others', async () => {
    bakery();
    const above = await add(lune());
    const draft = { ...lune(), actions: { categoryId: fun, addNote: 'Bread' } };
    expect(await preview({ draft })).toMatchObject({
      samples: [{ changes: { notes: 'Bread' }, by: { notes: 'draft' } }],
    });
    expect((await preview({ draft: { ...draft, place: 'first' } })).samples[0].changes).toEqual({
      ...{ categoryId: fun, notes: 'Bread' },
    });
    expect((await preview({ draft, ruleId: above.id })).samples[0].changes).toEqual({
      ...{ categoryId: fun, notes: 'Bread' },
    });
    expect(await list()).toHaveLength(1);
  });

  it('previews a new order', async () => {
    bakery();
    await add({ ...lune(), name: 'first' });
    const second = await add({ ...lune(), actions: { categoryId: fun } });
    expect((await preview()).samples[0].changes.categoryId).toBe(food);
    expect(await preview({ ruleId: second.id })).toMatchObject({ matched: 1, changed: 0 });
    await move(second.id, null);
    expect((await preview()).samples[0].changes.categoryId).toBe(fun);
  });

  it('can be of one rule that is off', async () => {
    const id = bakery();
    const rule = await add({ ...lune(), enabled: false });
    expect(await preview()).toMatchObject({ matched: 0 });
    await apply({ ruleId: rule.id });
    expect(await read(id)).toMatchObject({ categoryId: food });
  });
});

describe('an entry by hand', () => {
  const entry = { date: '2026-03-10', amount: -450, payeeName: 'Bakery Lune' };
  const enter = async (more: object = {}) =>
    (await send('POST', '/transactions', { ...entry, accountId, ...more })).body;

  it('gets what a rule for entries by hand says, except what the owner chose', async () => {
    await add({ ...lune(), actions: { categoryId: fun } });
    await add({
      ...lune(),
      actions: { categoryId: food, addTagIds: [tagId] },
      applyToManual: true,
    });
    expect(await enter()).toMatchObject({ categoryId: food, tagIds: [tagId] });
    expect(await enter({ categoryId: fun })).toMatchObject({ categoryId: fun, tagIds: [tagId] });
    expect((await list()).map(({ matchCount }) => matchCount)).toEqual([0, 2]);
  });

  it('is not changed again when the owner edits it', async () => {
    await add({ ...lune(), actions: { addTagIds: [tagId] }, applyToManual: true });
    const { id } = await enter();
    const edited = await send('PATCH', `/transactions/${id}`, { tagIds: [], amount: -500 });
    expect(edited.body).toMatchObject({ tagIds: [] });
  });
});
