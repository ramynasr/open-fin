import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Flow, flowLayout } from './flow';

afterEach(cleanup);

const from = [
  { key: 'pay', label: 'Pay', value: 900 },
  { key: 'gifts', label: 'Gifts', value: 100 },
];
const to = [
  { key: 'home', label: 'Home', value: 600 },
  { key: 'food', label: 'Food', value: 300 },
  { key: 'fun', label: 'Fun', value: 1 },
  { key: 'left', label: 'Left over', value: 99, isRest: true },
];

describe('the layout', () => {
  const { height, middle, from: left, to: right } = flowLayout(from, to, { band: 200, slot: 40 });

  it('gives every band the height of its share, on both ends', () => {
    expect(left.map(({ size }) => size)).toEqual([180, 20]);
    expect(right.map(({ size }) => +size.toFixed(3))).toEqual([120, 60, 0.2, 19.8]);
    for (const side of [left, right]) {
      let end = middle;
      for (const { middle: start, size } of side) {
        expect(start).toBeCloseTo(end);
        end = start + size;
      }
      expect(end).toBeCloseTo(middle + 200);
    }
  });

  const below = (end?: { top: number; room: number }) => (end ? end.top + end.room : 0);

  it('leaves room for each label, inside the drawing', () => {
    for (const side of [left, right]) {
      side.forEach(({ top, room, y, size }, index) => {
        expect(room).toBeGreaterThanOrEqual(40);
        expect(top).toBeGreaterThanOrEqual(below(side[index - 1]));
        expect(y).toBeGreaterThanOrEqual(top);
        expect(y + size).toBeLessThanOrEqual(top + room + 0.001);
        expect(top + room).toBeLessThanOrEqual(height + 0.001);
      });
    }
  });
});

describe('the chart', () => {
  const draw = (onSelect = vi.fn()) => {
    render(
      <Flow
        label="Where it went"
        from={from}
        to={to}
        headings={{ from: 'Came from', to: 'Went to' }}
        formatValue={(value) => `$${value}`}
        note={({ value }) => `${value / 10}%`}
        onSelect={onSelect}
      />,
    );
    return onSelect;
  };

  it('lists both ends with their figures', () => {
    draw();
    const figure = screen.getByRole('figure', { name: 'Where it went' });
    const texts = (name: string) =>
      within(within(figure).getByRole('list', { name }))
        .getAllByRole('listitem')
        .map(({ textContent }) => textContent);
    expect(texts('Came from')).toEqual(['Pay $900 90%', 'Gifts $100 10%']);
    expect(texts('Went to').at(-1)).toBe('Left over $99 9.9%');
    // Names are cut where there is little room.
    expect(screen.getByText('Pay').getAttribute('title')).toBe('Pay');
  });

  it('opens an end, but not what is only the rest', () => {
    const onSelect = draw();
    fireEvent.click(screen.getByRole('button', { name: /^Food/ }));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ key: 'food' }), 'to');
    fireEvent.click(screen.getByRole('button', { name: /^Pay/ }));
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'pay' }), 'from');
    expect(screen.queryByRole('button', { name: /^Left over/ })).toBeNull();
  });

  it('has one Tab stop for each list, which the arrow keys move and which is remembered', () => {
    const onSelect = draw();
    const figure = screen.getByRole('figure');
    const stops = () =>
      [...figure.querySelectorAll<HTMLElement>('button')]
        .filter(({ tabIndex }) => tabIndex === 0)
        .map(({ title, textContent }) => title || textContent?.split(' ')[0]);
    const focused = () => document.activeElement?.textContent?.split(' ')[0];
    const key = (name: string, more = {}) =>
      fireEvent.keyDown(document.activeElement as Element, { key: name, ...more });
    expect(stops()).toEqual(['Pay', 'Home']);
    act(() => screen.getByRole('button', { name: /^Home/ }).focus());
    key('ArrowUp');
    expect(focused()).toBe('Home');
    key('ArrowDown');
    expect(focused()).toBe('Food');
    key('End');
    // The rest opens nothing.
    expect(focused()).toBe('Fun');
    key('ArrowDown');
    expect(focused()).toBe('Fun');
    key('Home');
    expect(focused()).toBe('Home');
    key('ArrowDown');
    expect(key('ArrowUp', { altKey: true }), 'left to the browser').toBe(true);
    expect(stops()).toEqual(['Pay', 'Food']);
    const list = screen.getByRole('list', { name: 'Went to' });
    const help = document.getElementById(list.getAttribute('aria-describedby') ?? '');
    expect(help?.textContent).toMatch(/^The up and down arrow keys move between these/);
    fireEvent.click(document.activeElement as Element);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ key: 'food' }), 'to');
  });
});
