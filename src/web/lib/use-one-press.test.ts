import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useOnePress } from './use-one-press';

const nextTimer = () => new Promise((resolve) => setTimeout(resolve));

it('counts one press until what it returned is done', async () => {
  const { result, rerender } = renderHook(useOnePress);
  let finish = () => {};
  const run = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  result.current.press(run);
  rerender();
  await nextTimer();
  result.current.press(run);
  expect(run).toHaveBeenCalledTimes(1);
  finish();
  await vi.waitFor(() => expect(result.current.isAtWork()).toBe(false));
  result.current.press(run);
  expect(run).toHaveBeenCalledTimes(2);
});

it('passes on what goes wrong at once, and counts the next press again', async () => {
  const { result } = renderHook(useOnePress);
  const fail = () => {
    throw new Error('No');
  };
  expect(() => result.current.press(fail)).toThrow('No');
  await vi.waitFor(() => expect(result.current.isAtWork()).toBe(false));
});

/**
 * A function that calls `handleSubmit` without returning its promise compiles, and the form would
 * count a second press while the first is still checked.
 */
it('is told by every form when it is done', () => {
  const sources = import.meta.glob<string>(['../**/*.tsx', '!../**/*.test.tsx'], {
    query: '?raw',
    import: 'default',
    eager: true,
  });
  const forgotten = Object.entries(sources).flatMap(([path, source]) =>
    source
      .split('\n')
      .filter((line) => /^(?! +\*).*\bhandleSubmit\(/.test(line))
      .filter((line) => !/(return |=> |onSubmit=\{|= )(form\.)?handleSubmit\(/.test(line))
      .map((line) => `${path}: ${line.trim()}`),
  );
  expect(
    Object.values(sources)
      .join('')
      .match(/\bhandleSubmit\(/g)?.length,
  ).toBeGreaterThan(5);
  expect(forgotten).toEqual([]);
});
