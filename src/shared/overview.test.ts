import { describe, expect, it } from 'vitest';
import { arrange } from './overview.ts';

const known = ['a', 'b', 'c', 'd'];
const show = (...ids: string[]) => ids.map((id) => ({ id, visible: true }));
const order = (stored: ReturnType<typeof show>) => arrange(known, stored).map(({ id }) => id);

describe('arrange', () => {
  it('gives the default order without a stored layout', () => {
    expect(arrange(known, [])).toEqual(show('a', 'b', 'c', 'd'));
  });

  it('gives the stored order, and says what is hidden', () => {
    const stored = [...show('d', 'b'), { id: 'a', visible: false }, ...show('c')];
    expect(arrange(known, stored)).toEqual(stored);
  });

  it('leaves out a card that no longer exists', () => {
    expect(order(show('d', 'gone', 'b', 'a', 'c'))).toEqual(['d', 'b', 'a', 'c']);
  });

  it('puts a card the layout does not know behind the one it follows by default', () => {
    expect(order(show('d', 'b', 'a'))).toEqual(['d', 'b', 'c', 'a']);
    expect(order(show('d', 'a'))).toEqual(['d', 'a', 'b', 'c']);
  });

  it('puts one that is first by default first, and shows it', () => {
    expect(arrange(known, show('d', 'c', 'b'))[0]).toEqual({ id: 'a', visible: true });
  });
});
