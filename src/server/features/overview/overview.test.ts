import { describe, expect, it } from 'vitest';
import { overviewLayout } from '../../../db/schema/index.ts';
import type { OverviewLayout } from '../../../shared/overview.ts';
import { requester, testApp } from '../../lib/testing.ts';

function setup() {
  const { app, db } = testApp();
  const call = requester(app, '/api/overview');
  const read = async (): Promise<OverviewLayout> => (await call('GET', '/layout')).body;
  return {
    ...{ db, read },
    stored: async () => (await read()).cards,
    put: (cards: unknown[], version: string) => call('PUT', '/layout', { cards, version }),
    /** Saves over whatever is there. */
    save: async (cards: unknown[]) =>
      call('PUT', '/layout', { cards, version: (await read()).version }),
  };
}
const shown = (id: string) => ({ id, visible: true });
const hidden = (id: string) => ({ id, visible: false });

describe('the layout of the overview', () => {
  it('is empty until the owner changes something', async () => {
    expect(await setup().stored()).toEqual([]);
  });

  it('keeps the order and what is hidden', async () => {
    const { save, read } = setup();
    const cards = [shown('to-review'), hidden('cash-flow'), shown('accounts')];
    const { status, body } = await save(cards);
    expect(status).toBe(200);
    expect(body, 'with the version for the next change').toEqual(await read());
    expect(body.cards).toEqual(cards);
    const next = [shown('cash-flow'), shown('to-review'), hidden('accounts')];
    await save(next);
    expect((await read()).cards).toEqual(next);
  });

  it('is read by its places, and not by how the rows were written', async () => {
    const { db, stored } = setup();
    db.insert(overviewLayout)
      .values([
        { cardId: 'a', visible: true, position: 2 },
        { cardId: 'c', visible: true, position: 0 },
        { cardId: 'b', visible: false, position: 1 },
      ])
      .run();
    expect(await stored()).toEqual([shown('c'), hidden('b'), shown('a')]);
  });

  it('refuses a change to one that is no longer there, and answers with what is', async () => {
    const { put, read, stored } = setup();
    const { version } = await read();
    const first = await put([hidden('accounts')], version);
    const second = await put([shown('to-review')], version);
    expect(second.status).toBe(409);
    expect(second.body.error).toMatchObject({ code: 'layout_changed', details: first.body });
    expect(second.body.error.message).toMatch(/changed in another/);
    expect(await stored()).toEqual([hidden('accounts')]);
    expect((await put([shown('to-review')], first.body.version)).status).toBe(200);
  });

  it('has another version for each order and each card that is hidden', async () => {
    const { save } = setup();
    const layouts = [
      [],
      [shown('a'), shown('b')],
      [shown('b'), shown('a')],
      [shown('a'), hidden('b')],
    ];
    const versions: string[] = [];
    for (const cards of layouts) versions.push((await save(cards)).body.version);
    expect(new Set(versions).size).toBe(layouts.length);
  });

  it('forgets what is left out, and all of it for an empty list', async () => {
    const { save, stored } = setup();
    await save([shown('gone'), shown('accounts')]);
    await save([shown('accounts')]);
    expect(await stored()).toEqual([shown('accounts')]);
    await save([]);
    expect(await stored()).toEqual([]);
  });

  it.each([
    ['a card twice', [shown('accounts'), hidden('accounts')]],
    ['something that is no id', [shown('Not an id')]],
    ['no word on whether it shows', [{ id: 'accounts' }]],
    ['more cards than there can be', Array.from({ length: 101 }, (_, at) => shown(`card-${at}`))],
  ])('refuses %s, and keeps what there was', async (_, cards) => {
    const { save, stored } = setup();
    await save([hidden('to-review')]);
    expect((await save(cards)).status).toBe(400);
    expect(await stored()).toEqual([hidden('to-review')]);
  });
});
