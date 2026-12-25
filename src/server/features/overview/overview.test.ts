import { describe, expect, it } from 'vitest';
import { requester, testApp } from '../../lib/testing.ts';

function setup() {
  const { app } = testApp();
  const call = requester(app, '/api/overview');
  return { call, stored: async () => (await call('GET', '/layout')).body.cards };
}
const shown = (id: string) => ({ id, visible: true });
const hidden = (id: string) => ({ id, visible: false });

describe('the layout of the overview', () => {
  it('is empty until the owner changes something', async () => {
    expect(await setup().stored()).toEqual([]);
  });

  it('keeps the order and what is hidden', async () => {
    const { call, stored } = setup();
    const cards = [shown('to-review'), hidden('cash-flow'), shown('accounts')];
    expect(await call('PUT', '/layout', { cards })).toEqual({ status: 204, body: null });
    expect(await stored()).toEqual(cards);
    const next = [shown('cash-flow'), shown('to-review'), hidden('accounts')];
    await call('PUT', '/layout', { cards: next });
    expect(await stored()).toEqual(next);
  });

  it('forgets what is left out, and all of it for an empty list', async () => {
    const { call, stored } = setup();
    await call('PUT', '/layout', { cards: [shown('gone'), shown('accounts')] });
    await call('PUT', '/layout', { cards: [shown('accounts')] });
    expect(await stored()).toEqual([shown('accounts')]);
    await call('PUT', '/layout', { cards: [] });
    expect(await stored()).toEqual([]);
  });

  it.each([
    ['a card twice', [shown('accounts'), hidden('accounts')]],
    ['something that is no id', [shown('Not an id')]],
    ['no word on whether it shows', [{ id: 'accounts' }]],
    ['more cards than there can be', Array.from({ length: 101 }, (_, at) => shown(`card-${at}`))],
  ])('refuses %s, and keeps what there was', async (_, cards) => {
    const { call, stored } = setup();
    await call('PUT', '/layout', { cards: [hidden('to-review')] });
    expect((await call('PUT', '/layout', { cards })).status).toBe(400);
    expect(await stored()).toEqual([hidden('to-review')]);
  });
});
