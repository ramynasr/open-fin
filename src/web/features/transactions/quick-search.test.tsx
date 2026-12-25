import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QuickSearch } from './quick-search';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const field = () => screen.getByRole<HTMLInputElement>('searchbox');
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

function setUp(value?: string) {
  const onChange = vi.fn();
  const { rerender } = render(<QuickSearch value={value} onChange={onChange} />);
  return {
    onChange,
    give: (next?: string) => rerender(<QuickSearch value={next} onChange={onChange} />),
  };
}

it('searches once typing pauses, or at once on Enter', () => {
  const { onChange } = setUp();
  type('c');
  wait(100);
  type('caf ');
  wait(100);
  expect(onChange).not.toHaveBeenCalled();
  wait(1000);
  expect(onChange.mock.calls).toEqual([['caf']]);
  type('cafe');
  fireEvent.keyDown(field(), { key: 'Enter' });
  wait(1000);
  expect(onChange.mock.calls).toEqual([['caf'], ['cafe']]);
  type('');
  wait(1000);
  expect(onChange).toHaveBeenLastCalledWith(undefined);
});

it('keeps what is typed while its own search comes back', () => {
  const { give } = setUp();
  type('caf');
  wait(1000);
  type('cafe');
  give('caf');
  expect(field().value).toBe('cafe');
});

it('follows a text that changes elsewhere', () => {
  const { give, onChange } = setUp('tea');
  expect(field().value).toBe('tea');
  give(undefined);
  expect(field().value).toBe('');
  give('rope');
  expect(field().value).toBe('rope');
  wait(1000);
  expect(onChange).not.toHaveBeenCalled();
});
