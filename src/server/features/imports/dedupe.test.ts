import { describe, expect, it } from 'vitest';
import { compareRows, contentKey, type Incoming, type Stored } from './dedupe.ts';

const base = { accountId: 'a', date: '2026-03-10', amount: -500, description: 'TINY KETTLE CAFE' };
let line = 0;
type Text = { description?: string };
const row = (values: Partial<Incoming> & Text = {}): Incoming => {
  const all = { ...base, ...values };
  line++;
  return {
    ...{ line, externalId: null, pending: false, key: contentKey(all), text: all.description },
    ...all,
  };
};
/** An existing row from an earlier file, unless told otherwise. */
const stored = (id: string, values: Partial<Stored> & Text = {}): Stored => {
  const all = { ...base, ...values };
  return {
    ...{ id, payeeName: null, text: all.description, pending: false, deleted: false },
    ...{ byHand: false, hasParts: false, isLinked: false, externalIds: [] },
    fingerprints: [`${contentKey(all)}:0`],
    ...all,
  };
};
const byHand = (id: string, values: Partial<Stored> = {}) =>
  stored(id, {
    byHand: true,
    fingerprints: [],
    text: null,
    payeeName: 'Tiny Kettle Cafe',
    ...values,
  });

const compare = (rows: Incoming[], known: Stored[] = [], more = {}) =>
  compareRows(rows, {
    stored: known,
    tombstones: [],
    periods: new Map(),
    idsUnstable: false,
    ...more,
  }).map(({ proposal, existing, notes }) =>
    [proposal, existing?.id, ...notes].filter(Boolean).join(' '),
  );

describe('ids of the bank', () => {
  const id = (externalId: string, values: Partial<Incoming> & Text = {}) =>
    row({ externalId, ...values });
  const known = (name: string, externalId: string, values: Partial<Stored> & Text = {}) =>
    stored(name, { externalIds: [`a|${externalId}`], ...values });

  it('recognise a row whatever the owner changed on it', () => {
    const changed = known('x', '1', { date: '2026-01-01', fingerprints: [] });
    expect(compare([id('1')], [changed])).toEqual(['duplicate x']);
    expect(compare([id('1')], [known('x', '1', { deleted: true })])).toEqual(['deleted x']);
    expect(compare([id('1')], [], { tombstones: [{ accountId: 'a', externalId: '1' }] })).toEqual([
      'deleted',
    ]);
  });

  it('belong to one account', () => {
    expect(compare([id('1', { accountId: 'b' })], [known('x', '1')])).toEqual(['new']);
  });

  it('let a pending row post, with another amount too', () => {
    const pending = known('x', '1', { pending: true });
    expect(compare([id('1')], [pending])).toEqual(['match x']);
    expect(compare([id('1', { amount: -600 })], [pending])).toEqual(['match x amount_changed']);
    expect(compare([id('1', { pending: true })], [pending])).toEqual(['duplicate x']);
  });

  it('are not trusted when they clearly name another transaction', () => {
    const other = known('x', '1', { date: '2026-01-05', amount: -900, description: 'HYDRO' });
    expect(compare([id('1')], [other])).toEqual(['new id_repeated']);
  });

  it('are not trusted when one file gives them twice', () => {
    const rows = [id('1'), id('1'), id('1', { amount: -700, description: 'HYDRO' })];
    expect(compare(rows)).toEqual(Array(3).fill('new id_repeated'));
  });

  it('may change from file to file', () => {
    expect(compare([id('2')], [known('x', '1')])).toEqual(['duplicate x']);
    expect(compare([id('1')], [known('x', '1'), stored('y')])).toEqual(['duplicate x']);
    const unstable = { idsUnstable: true };
    expect(compare([id('1', { amount: -9 })], [known('x', '1')], unstable)).toEqual(['new']);
  });

  it('keep two purchases apart that are otherwise the same', () => {
    expect(compare([id('1'), id('2')], [known('x', '1')])).toEqual(['duplicate x', 'new']);
    expect(compare([id('2'), id('1')], [known('x', '1')])).toEqual(['new', 'duplicate x']);
  });
});

describe('rows entered by hand', () => {
  it('are offered within seven days, for the same amount', () => {
    for (const [date, expected] of [
      ['2026-03-03', 'match x'],
      ['2026-03-17', 'match x'],
      ['2026-03-02', 'new'],
      ['2026-03-18', 'new'],
    ]) {
      expect(compare([row()], [byHand('x', { date })]), date).toEqual([expected]);
    }
    expect(compare([row()], [byHand('x', { amount: -501 })])).toEqual(['new']);
    expect(compare([row()], [byHand('x', { accountId: 'b' })])).toEqual(['new']);
    expect(compare([row()], [byHand('x', { deleted: true })])).toEqual(['new']);
  });

  it('go to one row each, the same payee first and then the nearest day', () => {
    const rows = [row({ date: '2026-03-11' }), row({ date: '2026-03-12' })];
    expect(compare(rows, [byHand('x')])).toEqual(['match x', 'new']);
    expect(compare(rows, [byHand('x', { date: '2026-03-12' })])).toEqual(['new', 'match x']);
    const other = byHand('other', { payeeName: 'Hydro' });
    expect(compare([row()], [other, byHand('x', { date: '2026-03-15' })])).toEqual(['match x']);
    expect(compare([row()], [other])).toEqual(['match other']);
  });

  it('are left alone by a row that was imported before', () => {
    expect(compare([row()], [stored('x'), byHand('y')])).toEqual(['duplicate x']);
  });
});

describe('the content of a row', () => {
  it('counts how often the same one comes, so that repeats survive', () => {
    const three = () => [row(), row(), row()];
    expect(compare(three())).toEqual(['new', 'new', 'new']);
    const two = [stored('x'), stored('y', { fingerprints: [`${contentKey(base)}:1`] })];
    expect(compare(three(), two)).toEqual(['duplicate x', 'duplicate y', 'new']);
    const one = [stored('x', { deleted: true }), two[1] as Stored];
    expect(compare(three().slice(1), one)).toEqual(['deleted x', 'duplicate y']);
  });

  it('ignores capitals, accents and spaces, and nothing else', () => {
    expect(contentKey({ ...base, description: ' Tiny  kettle CAFÉ' })).toBe(contentKey(base));
    expect(contentKey({ ...base, description: 'TINY KETTLE CAFE 2' })).not.toBe(contentKey(base));
  });

  it('remembers what was removed for good', () => {
    const tombstones = [{ accountId: 'a', fingerprint: `${contentKey(base)}:0` }];
    expect(compare([row(), row()], [], { tombstones })).toEqual(['deleted', 'new']);
  });
});

describe('pending rows', () => {
  const pending = (id: string, values: Partial<Stored> & Text = {}) =>
    stored(id, { pending: true, ...values });

  it('post with the same content', () => {
    expect(compare([row()], [pending('x')])).toEqual(['match x']);
    expect(compare([row({ pending: true })], [pending('x')])).toEqual(['duplicate x']);
    expect(compare([row({ pending: true })], [stored('x')])).toEqual(['duplicate x']);
  });

  it('post on another day, with another text or another amount', () => {
    const later = { date: '2026-03-13', externalId: '9' };
    const same = pending('x', { externalIds: ['a|1'] });
    expect(compare([row({ ...later, description: 'KETTLE' })], [same])).toEqual(['match x']);
    expect(compare([row({ ...later, amount: -575 })], [same])).toEqual(['match x amount_changed']);
    expect(compare([row({ ...later, amount: -575, description: 'HYDRO' })], [same])).toEqual([
      'new',
    ]);
    expect(compare([row({ ...later, amount: 500 })], [same])).toEqual(['new']);
    expect(compare([row({ date: '2026-03-20', amount: -575 })], [same])).toEqual(['new']);
  });

  it('keep their amount when it is split or mirrored elsewhere', () => {
    const posted = () => row({ amount: -600 });
    expect(compare([posted()], [pending('x', { hasParts: true })])).toEqual(['match x split']);
    expect(compare([posted()], [pending('x', { isLinked: true })])).toEqual(['match x transfer']);
    expect(compare([row()], [pending('x', { hasParts: true })])).toEqual(['match x']);
  });
});

describe('the same period from another source', () => {
  const other = (id: string, values: Partial<Stored> & Text = {}) =>
    stored(id, { description: 'Kettle purchase', ...values });

  it('finds the rows again although the text differs', () => {
    expect(compare([row({ externalId: '1' })], [other('x')])).toEqual(['match x']);
    expect(compare([row()], [other('x', { externalIds: ['a|1'] })])).toEqual(['match x']);
  });

  it('keeps rows apart that have different ids from the same source', () => {
    const known = other('x', { externalIds: ['a|1'] });
    expect(compare([row({ externalId: '2' })], [known])).toEqual(['new']);
  });

  it('only looks at the days the source covers', () => {
    // The coffee of the day before the file begins is not today's.
    const yesterday = other('x', { date: '2026-03-09' });
    expect(compare([row()], [yesterday])).toEqual(['new']);
    const before = row({ date: '2026-03-01', description: 'HYDRO', amount: -1 });
    expect(compare([before, row()], [yesterday])).toEqual(['new', 'match x']);
    const periods = new Map([['a', { from: '2026-03-01', to: '2026-03-31' }]]);
    expect(compare([row()], [yesterday], { periods })).toEqual(['match x']);
    expect(compare([row()], [other('y', { date: '2026-03-06' })], { periods })).toEqual(['new']);
  });
});

it('compares many equal rows quickly', () => {
  const many = Array.from({ length: 20_000 }, () => row({ description: 'SAME' }));
  const known = many.map((_, index) => byHand(String(index)));
  const start = performance.now();
  compare(many, known);
  expect(performance.now() - start).toBeLessThan(2000);
});
