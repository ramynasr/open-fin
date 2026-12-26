import { describe, expect, it } from 'vitest';
import { compareRows, contentKey, type Incoming, type Stored, type Tombstone } from './dedupe.ts';
import { withinTime } from './testing.ts';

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

/** What is known of a transaction that was deleted for good. */
const gone = (values: Partial<Tombstone>): Tombstone => ({
  ...{ id: 'gone', externalIds: [], fingerprints: [] },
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
    const fingerprints = [`${contentKey(base)}:0`];
    for (const changed of [{ date: '2026-01-01' }, { amount: -700 }]) {
      const existing = known('x', '1', { ...changed, fingerprints });
      expect(compare([id('1')], [existing])).toEqual(['duplicate x']);
    }
    expect(compare([id('1')], [known('x', '1', { deleted: true })])).toEqual(['deleted x']);
    const tombstones = [gone({ externalIds: ['a|1'], fingerprints })];
    expect(compare([id('1')], [], { tombstones })).toEqual(['deleted']);
  });

  it('tell an equal purchase that is gone from one that was added again, once both have posted', () => {
    const externalIds = ['a|1', 'a|2'];
    const again = known('x', '1', { externalIds, formerIds: ['w'] });
    expect(compare([id('1'), id('2')], [again])).toEqual(['duplicate x', 'deleted']);
    // A bank gives a row another id when it posts, so these can be one.
    const pending = { pending: true };
    for (const rows of [
      [id('1'), id('2', pending)],
      [id('1', pending), id('2')],
      [id('1', pending), id('2', pending)],
    ]) {
      expect(compare(rows, [again])).toEqual(['duplicate x', 'duplicate x']);
    }
  });

  it('say so when a row is skipped for them alone', () => {
    const later = { date: '2026-04-10' };
    expect(compare([id('1', later)], [known('x', '1')])).toEqual(['duplicate x id_reused']);
    expect(compare([id('1', later)], [known('x', '1', { deleted: true })])).toEqual([
      'deleted x id_reused',
    ]);
    const tombstones = [gone({ externalIds: ['a|1'], fingerprints: [`${contentKey(base)}:0`] })];
    expect(compare([id('1', later)], [], { tombstones })).toEqual(['deleted id_reused']);
    // A day later is what banks do, and so is a hold that changes.
    expect(compare([id('1', { date: '2026-03-11' })], [known('x', '1')])).toEqual(['duplicate x']);
    const hold = known('x', '1', { pending: true });
    expect(compare([id('1', { amount: -600, pending: true })], [hold])).toEqual(['duplicate x']);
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

  it('are not trusted when neither the amount nor the text is the same', () => {
    const cafe = known('x', '1', { date: '2026-03-06', amount: -500 });
    const hydro = { amount: -9900, description: 'MOSSY PINE HYDRO' };
    expect(compare([id('1', hydro)], [cafe])).toEqual(['new id_repeated']);
    // One of the two is enough, and so is a text that says nothing.
    const skipped = ['duplicate x id_reused'];
    expect(compare([id('1', { ...hydro, amount: -500 })], [cafe])).toEqual(skipped);
    expect(compare([id('1', { amount: -9900 })], [cafe])).toEqual(skipped);
    expect(compare([id('1', { ...hydro, description: '' })], [cafe])).toEqual(skipped);
  });

  it('give way to the content of another row that was added under the same one', () => {
    const later = { date: '2026-04-10', description: 'MOSSY PINE HYDRO' };
    for (const deleted of [false, true]) {
      const existing = [known('x', '1', { deleted }), stored('y', later)];
      expect(compare([id('1', later)], existing)).toEqual(['duplicate y']);
      // That one is taken by its own id, so this row is asked about as before.
      const taken = [known('x', '1', { deleted }), known('y', '2', later)];
      expect(compare([id('1', later), id('2', later)], taken)).toEqual([
        `${deleted ? 'deleted' : 'duplicate'} x id_reused`,
        'duplicate y',
      ]);
    }
    const tombstones = [gone({ externalIds: ['a|1'], fingerprints: [`${contentKey(base)}:0`] })];
    expect(compare([id('1', later)], [stored('y', later)], { tombstones })).toEqual([
      'duplicate y',
    ]);
  });

  it('never give one transaction to two rows with ids of their own', () => {
    const later = { date: '2026-04-10', description: 'MOSSY PINE HYDRO' };
    const rows = [id('1', later), id('2', later), id('3')];
    const second = known('y', '2', later);
    for (const [how, is] of [
      [{ pending: true }, 'match'],
      [{ deleted: true }, 'deleted'],
      [{}, 'duplicate'],
    ] as const) {
      const existing = [known('x', '1', how), second];
      expect(compare(rows, existing), is).toEqual(['new', 'duplicate y', `${is} x`]);
    }
    const tombstones = [gone({ externalIds: ['a|1'], fingerprints: [`${contentKey(base)}:0`] })];
    expect(compare(rows, [second], { tombstones })).toEqual(['new', 'duplicate y', 'deleted']);
  });

  it('do not decide anything when they are said to be unstable', () => {
    const hand = byHand('x', { externalIds: ['a|1'] });
    expect(compare([id('1')], [hand], { idsUnstable: true })).toEqual(['match x']);
    const reused = known('x', '1', { fingerprints: [], description: 'HYDRO' });
    expect(compare([id('1')], [reused], { idsUnstable: true })).toEqual(['match x']);
  });

  it('are not found in what has none', () => {
    const tombstones = [gone({ fingerprints: ['other:0'] })];
    expect(compare([id('null')], [], { tombstones })).toEqual(['new']);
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
    const tombstones = [gone({ fingerprints: [`${contentKey(base)}:0`] })];
    expect(compare([row(), row()], [], { tombstones })).toEqual(['deleted', 'new']);
    // One removed row, remembered by its id and its content, is still one row.
    const print = `${contentKey(base)}:0`;
    const both = [gone({ externalIds: ['a|1'], fingerprints: [print] })];
    const rows = [row({ externalId: '1' }), row({ externalId: '2' })];
    expect(compare(rows, [], { tombstones: both })).toEqual(['deleted', 'new']);
    expect(compare(rows.toReversed(), [], { tombstones: both })).toEqual(['new', 'deleted']);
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

it('finds as many matches whatever the order of the file', () => {
  const texts = ['TINY KETTLE', 'KETTLE CAFE', 'MOSSY PINE', 'PINE CAFE'];
  let state = 1;
  const pick = (count: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * count);
  };
  const values = () => ({
    date: `2026-03-${10 + pick(9)}`,
    amount: [-500, -500, -600][pick(3)] as number,
    description: texts[pick(4)] as string,
  });
  for (let run = 0; run < 500; run++) {
    const known = Array.from({ length: 5 }, (_, i) => {
      const { description, ...rest } = values();
      return pick(2)
        ? byHand(`x${i}`, { ...rest, payeeName: description })
        : stored(`x${i}`, { ...rest, description, pending: pick(2) === 1, fingerprints: [] });
    });
    const rows = Array.from({ length: 6 }, () => row(values()));
    const found = compare(rows, known);
    const other = rows.map((_, i) => i).sort(() => pick(3) - 1);
    const shuffled = compare(
      other.map((i) => rows[i] as Incoming),
      known.toReversed(),
    );
    // Equal rows may trade places.
    const said = (list: string[], order: number[]) =>
      list.map((text, i) => `${rows[order[i] as number]?.key} ${text}`).sort();
    expect(said(shuffled, other)).toEqual(
      said(
        found,
        rows.map((_, i) => i),
      ),
    );
  }
});

it.each([
  [30, 'SAME'],
  [20_000, 'SAME'],
])('matches %i equal rows, each with its own', (length, description) => {
  const many = Array.from({ length }, () => row({ description }));
  const known = many.map((_, index) => byHand(String(index)));
  const found = withinTime(2000, () => compare(many, known));
  expect(new Set(found).size).toBe(length);
  expect(found.every((text) => text.startsWith('match'))).toBe(true);
});

it('compares many rows of one amount and day with texts of their own quickly', () => {
  const word = (index: number) =>
    index
      .toString(26)
      .replaceAll(/./g, (digit) => 'abcdefghijklmnopqrstuvwxyz'[Number.parseInt(digit, 26)] ?? '');
  const many = Array.from({ length: 20_000 }, (_, i) =>
    row({ description: `shop ${word(i + 9e5)}` }),
  );
  const known = many.map((_, i) => byHand(String(i), { payeeName: `store ${word(i + 5e6)}` }));
  const found = withinTime(5000, () => compare(many, known));
  expect(new Set(found).size).toBe(20_000);
});

it('compares many pending rows whose amounts changed quickly', () => {
  const names = Array.from(
    { length: 4000 },
    (_, i) =>
      `shop ${i
        .toString(4)
        .padStart(6, '0')
        .replaceAll(/./g, (digit) => 'abcd'[Number(digit)] ?? '')}`,
  );
  const many = names.map((description, i) => row({ description, amount: -1000 - i }));
  const known = names.map((payeeName, i) =>
    stored(String(i), {
      ...{ payeeName, description: payeeName, pending: true },
      amount: -9e5 - i,
    }),
  );
  const found = withinTime(1000, () => compare(many, known.toReversed()));
  expect(found).toEqual(names.map((_, i) => `match ${i} amount_changed`));
});

it('takes the removed row with the same content when several had the same id', () => {
  const texts = ['TINY KETTLE CAFE', 'OTHER'];
  const both = texts.map((description, i) => ({
    ...{ id: String(i), externalIds: ['a|X'] },
    fingerprints: [`${row({ description }).key}:0`],
  }));
  for (const tombstones of [both, both.toReversed()]) {
    for (const withId of [0, 1]) {
      // The other row has no id, and is known by its content.
      const rows = texts.map((description, i) =>
        row({ description, externalId: i === withId ? 'X' : null }),
      );
      const known = { stored: [], tombstones, periods: new Map(), idsUnstable: false };
      const found = compareRows(rows, known).map(({ tombstone }) => tombstone?.id);
      expect(found).toEqual(['0', '1']);
    }
  }
});
