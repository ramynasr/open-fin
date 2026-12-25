import { beforeAll, describe, expect, it, vi } from 'vitest';
import { transactions } from '../../../db/schema/index.ts';
import { randomFor } from '../../../db/seed/index.ts';
import { ruleCreate } from '../../../shared/rules.ts';
import { type DraftTransaction, emit } from '../../lib/hooks.ts';
import { addAccount, createTestDb, requester, testApp } from '../../lib/testing.ts';
import { createRule, listRules } from './service.ts';

/** A tenth of the real ones, so that a busy machine has time for these tests. */
vi.mock('./limits.ts', async (load) => {
  const real = await load<Record<string, number>>();
  return Object.fromEntries(Object.entries(real).map(([name, limit]) => [name, limit / 10]));
});

const addRule = (db: ReturnType<typeof createTestDb>, values: object) =>
  createRule(db, ruleCreate.parse(values));

describe('rules that take long', () => {
  const db = createTestDb();
  const accountId = addAccount(db).id;
  const random = randomFor('long texts');
  const letters = 'ABCDEFGHIJKLM';
  const text = () =>
    Array.from({ length: 200 }, () => letters[Math.floor(random() * letters.length)]).join('');
  const texts = Array.from({ length: 10_000 }, text);
  // As large as a rule may be, on texts that keep every way through it open.
  const slow = {
    conditions: {
      payee: { field: 'original', match: 'regex', groups: Array(20).fill(['[a-m].{25}!']) },
    },
    actions: { reviewed: true },
  };
  const quick = {
    conditions: { payee: { field: 'original', match: 'starts_with', groups: [['a']] } },
    actions: { addNote: 'Quick' },
  };
  let ids: string[] = [];
  beforeAll(() => {
    db.transaction((tx) => {
      for (const originalDescription of texts) {
        const values = { accountId, date: '2026-03-10', amount: -100, originalDescription };
        tx.insert(transactions).values(values).run();
      }
    });
    ids = Array.from({ length: 20 }, () => addRule(db, slow).id);
    addRule(db, quick);
  });

  /** How often others got their turn. It follows from the steps, not from the time they take. */
  const turnsDuring = async (work: () => Promise<unknown>) => {
    let [turns, isOver] = [0, false];
    const tick = () => {
      turns++;
      if (!isOver) setImmediate(tick);
    };
    setImmediate(tick);
    await work();
    isOver = true;
    return turns;
  };

  it.each([
    ['/preview', {}],
    ['/apply', { token: 'x' }],
  ])(
    'are refused when one is asked for at %s, and let others through until then',
    async (path, json) => {
      const turns = await turnsDuring(async () => {
        const { app } = testApp({ db });
        // The last one, after others have used up what there is for them all.
        const ruleId = ids.at(-1);
        const { status, body } = await requester(app, '/api/rules')('POST', path, {
          ruleId,
          ...json,
        });
        expect([status, body.error.code]).toEqual([422, 'rule_too_slow']);
        expect(body.error.details).toEqual({ ruleId });
      });
      // What there is for one rule is fifty slices.
      expect(turns).toBeGreaterThan(50);
    },
  );

  it('do not stand in the way of a new rule below them', async () => {
    const { app } = testApp({ db });
    const call = requester(app, '/api/rules');
    // A new rule below them all, larger than what they leave of the time for all.
    const wide = {
      conditions: {
        payee: {
          ...{ field: 'original', match: 'contains' },
          groups: Array.from({ length: 50 }, (_, index) => [`z${index}`]).with(-1, ['a']),
        },
      },
      actions: { reviewed: true },
    };
    const { status, body } = await call('POST', '/preview', { draft: wide });
    expect([status, body.changed]).toEqual([200, texts.filter((t) => t.includes('A')).length]);
    expect(body.slowRuleIds).toEqual(ids);
  });

  it('do not stand in the way of others, and are named', async () => {
    const { app } = testApp({ db });
    const call = requester(app, '/api/rules');
    const isQuick = texts.filter((text) => text.startsWith('A')).length;
    const all = await call('POST', '/preview', {});
    expect(all.body).toMatchObject({ changed: isQuick, slowRuleIds: ids });
    const { token } = all.body;
    expect((await call('POST', '/apply', { token })).body).toMatchObject({ changed: isQuick });
    const changed = db.select().from(transactions).all();
    expect(changed.filter(({ notes }) => notes === 'Quick')).toHaveLength(isQuick);
    expect(changed.some(({ reviewed }) => reviewed)).toBe(false);
  });

  it('are left out as a whole when they have matched some rows already', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const slowRuleIds: string[] = [];
    // The first is what the rule looks for, and it takes too long only later on.
    const drafts = [`${'a'.repeat(26)}!`, ...texts.slice(0, 5000)].map(
      (originalDescription): DraftTransaction => ({
        ...{ accountId, date: '2026-03-10', amount: -100, status: 'cleared', tagIds: [] },
        ...{ originalDescription, payeeName: null },
      }),
    );
    const alone = drafts.slice(0, 1).map((draft) => ({ ...draft }));
    await emit('import.normalise', { db, drafts: alone });
    const quickId = listRules(db).at(-1)?.id;
    expect(alone[0]).toMatchObject({
      reviewed: true,
      ruleIds: expect.arrayContaining([ids[0], quickId]),
    });
    await emit('import.normalise', { db, drafts, slowRuleIds });
    expect(slowRuleIds).toEqual(ids);
    expect(drafts[0]).toMatchObject({ ruleIds: [quickId], notes: 'Quick' });
    expect(drafts[0]?.reviewed).toBeUndefined();
    warn.mockRestore();
  });

  it('are part of what a preview showed, so a run that leaves out others is refused', async () => {
    const other = createTestDb();
    const { app } = testApp({ db: other });
    const call = requester(app, '/api/rules');
    const values = { accountId: addAccount(other).id, date: '2026-03-10', amount: -100 };
    const add = (originalDescription: string) =>
      other
        .insert(transactions)
        .values({ ...values, originalDescription })
        .returning()
        .get().id;
    other.transaction(() => void texts.slice(0, 3000).map(add));
    addRule(other, slow);
    addRule(other, quick);
    const { token, slowRuleIds, changed } = (await call('POST', '/preview', {})).body;
    expect(slowRuleIds).toHaveLength(1);
    // Now it is quick enough, and still changes nothing, so the changes themselves are the same.
    other.$client
      .prepare(`update rules set conditions = ? where id = ?`)
      .run(
        JSON.stringify({ payee: { field: 'original', match: 'exact', groups: [['nothing']] } }),
        slowRuleIds[0],
      );
    const later = (await call('POST', '/preview', {})).body;
    expect([later.slowRuleIds, later.changed]).toEqual([[], changed]);
    expect(later.token).not.toBe(token);
    expect((await call('POST', '/apply', { token })).status).toBe(409);
  });

  it('stop when whoever asked for a preview has left', async () => {
    const { app } = testApp({ db });
    const request = new AbortController();
    const asked = app.request('/api/rules/preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal: request.signal,
    });
    setImmediate(() => request.abort());
    const answer = await asked;
    expect([answer.status, (await answer.json()).error.code]).toEqual([409, 'stopped']);
  });

  it('are left out of an import, which goes on', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const drafts = texts.slice(0, 5000).map((originalDescription): DraftTransaction => {
      const values = { date: '2026-03-10', amount: -100, status: 'cleared' as const, tagIds: [] };
      return { accountId, ...values, originalDescription, payeeName: null };
    });
    const slowRuleIds: string[] = [];
    const turns = await turnsDuring(() => emit('import.normalise', { db, drafts, slowRuleIds }));
    expect(turns).toBeGreaterThan(50);
    expect(slowRuleIds).toEqual(ids);
    expect(warn).toHaveBeenCalledTimes(ids.length);
    warn.mockRestore();
    const isQuick = (text: string | null) => text?.startsWith('A');
    for (const { originalDescription, notes, reviewed } of drafts) {
      expect([notes, reviewed]).toEqual([
        isQuick(originalDescription) ? 'Quick' : undefined,
        undefined,
      ]);
    }
  });
});
