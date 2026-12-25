import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { today } from '@/shared/dates';
import type { Filter } from '@/shared/filters';
import { searchNames } from '@/shared/search/names';
import { parseSearch } from '@/shared/search/parse';
import { renderWithReference, testId, testReference, typeInto } from '@/web/lib/testing';
import { SearchBox } from './search-box';
import { examples } from './search-help';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const box = () => screen.getByRole<HTMLInputElement>('combobox', { name: 'Search transactions' });
const type = (text: string) => typeInto(box(), text);
const press = (key: string) => fireEvent.keyDown(box(), { key });
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

function Page({ initial, onAsk }: { initial: Filter; onAsk: (filter: Filter) => void }) {
  const [filter, setFilter] = useState(initial);
  const change = (next: Filter) => {
    onAsk(next);
    setFilter(next);
  };
  return (
    <>
      <SearchBox value={filter} onChange={(make) => change(make(filter))} />
      <button type="button" onClick={() => setFilter({ text: 'tea', flagged: true })}>
        Change elsewhere
      </button>
    </>
  );
}

/** The filters that are asked for. */
function setUp(initial: Filter = {}) {
  const asked: Filter[] = [];
  renderWithReference(<Page initial={initial} onAsk={(filter) => asked.push(filter)} />);
  return asked;
}

it('searches once typing pauses, or at once on Enter', () => {
  const asked = setUp();
  type('caf');
  wait(100);
  type('caf amount:>50 ');
  wait(100);
  expect(asked).toEqual([]);
  wait(200);
  expect(asked).toEqual([{ text: 'caf', minAmount: 5001 }]);
  // What is typed is not rewritten.
  expect(box().value).toBe('caf amount:>50 ');
  type('is:pending');
  press('Enter');
  expect(asked.at(-1)).toEqual({ status: 'pending' });
  wait(2000);
  expect(asked).toHaveLength(2);
});

it('shows the whole filter, and follows it when it changes elsewhere', () => {
  const asked = setUp({ text: 'tea', categoryIds: [testId(11)] });
  expect(box().value).toBe('tea category:Groceries');
  type('tea');
  wait(300);
  expect(asked).toEqual([{ text: 'tea' }]);
  fireEvent.click(screen.getByRole('button', { name: 'Change elsewhere' }));
  expect(box().value).toBe('tea is:flagged');
  fireEvent.click(screen.getByRole('button', { name: 'Clear the search' }));
  wait(300);
  expect(asked.at(-1)).toEqual({});
  expect(screen.queryByRole('button', { name: 'Clear the search' })).toBeNull();
});

it('does not run a search with a mistake, and says what it is', () => {
  const asked = setUp({ text: 'tea' });
  type('tea category:grocer payee:x');
  wait(300);
  expect(screen.queryByText(/No category/)).toBeNull();
  wait(1000);
  expect(asked).toEqual([]);
  const message = screen.getByText(/No category is called “grocer”.* more to correct/);
  expect(message.getAttribute('aria-live')).toBe('polite');
  expect(box().getAttribute('aria-invalid')).toBe('true');
  expect(box().getAttribute('aria-describedby')).toBe(message.id);
  press('Enter');
  expect([box().selectionStart, box().selectionEnd]).toEqual([13, 19]);
  // Escape gives the search in force back, and never clears that.
  press('Escape');
  press('Escape');
  expect(box().value).toBe('tea');
  expect(box().getAttribute('aria-invalid')).toBe('false');
  wait(2000);
  expect(asked).toEqual([]);
});

it('takes back a mistake with Escape when there is nothing to suggest', () => {
  const asked = setUp({ text: 'tea' });
  type('tea category:grocer amount:-5');
  press('Escape');
  expect(box().value).toBe('tea');
  expect(asked).toEqual([]);
});

it('completes fields and names from the keyboard', () => {
  const asked = setUp();
  act(() => box().focus());
  const options = () => screen.queryAllByRole('option').map((option) => option.textContent);
  type('cat');
  expect(options()[0]).toContain('category:');
  press('ArrowDown');
  press('Enter');
  expect(box().value).toBe('category:');
  type('category:groc');
  expect(options()[0]).toContain('Groceries');
  press('ArrowDown');
  press('Enter');
  expect(box().value).toBe('category:Groceries ');
  expect(options()).toEqual([]);
  wait(300);
  expect(asked).toEqual([{ categoryIds: [testId(11)] }]);
  // The first Escape only closes the list.
  type('category:Groceries is:pen');
  expect(options()[0]).toContain('pending');
  press('Escape');
  expect(options()).toEqual([]);
  expect(box().value).toBe('category:Groceries is:pen');
});

it('explains itself with examples that work', () => {
  setUp();
  fireEvent.click(screen.getByRole('button', { name: 'How to search' }));
  const help = screen.getByRole('dialog', { name: 'How to search' });
  const names = searchNames(testReference);
  for (const [search] of examples) {
    expect(within(help).getByText(search)).toBeTruthy();
    expect(parseSearch(search, { names, today: today() }).problems, search).toEqual([]);
  }
});
