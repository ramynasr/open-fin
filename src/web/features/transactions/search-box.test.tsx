import { QueryClient } from '@tanstack/react-query';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { today } from '@/shared/dates';
import type { Filter } from '@/shared/filters';
import { searchNames } from '@/shared/search/names';
import { parseSearch } from '@/shared/search/parse';
import { PrivacyProvider } from '@/web/components/money';
import { referenceQueryOptions } from '@/web/lib/reference';
import {
  browserAhead,
  renderWithReference,
  testId,
  testReference,
  typeInto,
} from '@/web/lib/testing';
import { SearchBox, withoutAmounts } from './search-box';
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

interface PageProps {
  initial: Filter;
  onAsk: (filter: Filter) => void;
  isOneAccount?: boolean;
}

function Page({ initial, onAsk, isOneAccount = false }: PageProps) {
  const [filter, setFilter] = useState(initial);
  const change = (next: Filter) => {
    onAsk(next);
    setFilter(next);
  };
  return (
    <>
      <SearchBox
        value={filter}
        onChange={(make) => change(make(filter))}
        isOneAccount={isOneAccount}
      />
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
  expect(message.textContent).toContain(
    'This search has not run. The list is still the one for “tea”.',
  );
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

it('does not run the part of a search that is right while another part has a mistake', () => {
  const asked = setUp();
  type('tea amount:>5 category:grocer');
  wait(2000);
  press('Enter');
  wait(2000);
  expect(asked).toEqual([]);
  expect(screen.getByText(/This search has not run/)).toBeTruthy();
});

it('takes back a mistake with Escape when there is nothing to suggest', () => {
  const asked = setUp({ text: 'tea' });
  type('tea category:grocer amount:-5');
  press('Escape');
  expect(box().value).toBe('tea');
  expect(asked).toEqual([]);
});

it('has the place of the message there before there is one', () => {
  setUp();
  const place = document.querySelector('[aria-live]');
  expect(place?.textContent).toBe('');
  expect(place?.className).not.toContain('hidden');
  type('category:grocer');
  wait(1000);
  expect(place?.textContent).toMatch(/still the one without a search/);
});

it('runs a search once a new record puts its mistake right', () => {
  const asked: Filter[] = [];
  const client = new QueryClient();
  renderWithReference(<Page initial={{}} onAsk={(filter) => asked.push(filter)} />, client);
  type('tag:Garden');
  wait(1500);
  expect(screen.getByText(/No tag is called “Garden”/)).toBeTruthy();
  const tags = [...testReference.tags, { id: testId(39), name: 'Garden', colour: null }];
  client.setQueryData(referenceQueryOptions.queryKey, { ...testReference, tags });
  // The query client tells the page a moment later.
  wait(1);
  wait(300);
  expect(screen.queryByText(/No tag is called/)).toBeNull();
  expect(asked).toEqual([{ tagIds: [testId(39)] }]);
});

it('runs a search again once a new record gives its text another meaning', () => {
  const asked: Filter[] = [];
  const client = new QueryClient();
  const know = (...names: string[]) => {
    const tags = names.map((name, index) => ({ id: testId(38 + index), name, colour: null }));
    client.setQueryData(referenceQueryOptions.queryKey, { ...testReference, tags });
    wait(1);
  };
  renderWithReference(<Page initial={{}} onAsk={(filter) => asked.push(filter)} />, client);
  know('Crème');
  type('tag:creme');
  wait(300);
  expect(asked).toEqual([{ tagIds: [testId(38)] }]);
  // Now there is one of exactly that name.
  know('Crème', 'Creme');
  wait(300);
  expect(asked.slice(1)).toEqual([{ tagIds: [testId(39)] }]);
  expect(box().value).toBe('tag:creme');
  wait(2000);
  expect(asked).toHaveLength(2);
});

it('keeps what is typed while its own search comes back', () => {
  const asked: Filter[] = [];
  const withValue = (value: Filter) => (
    <SearchBox value={value} onChange={(make) => asked.push(make(value))} />
  );
  const { rerender } = renderWithReference(withValue({}));
  type('caf');
  wait(300);
  type('cafe');
  rerender(withValue({ text: 'caf' }));
  expect(box().value).toBe('cafe');
  wait(300);
  expect(asked).toEqual([{ text: 'caf' }, { text: 'cafe' }]);
});

it('keeps what is typed when the filter changes elsewhere before it runs', () => {
  const asked = setUp({ text: 'tea' });
  type('tea amount:>50');
  fireEvent.click(screen.getByRole('button', { name: 'Change elsewhere' }));
  expect(box().value).toBe('tea amount:>50 is:flagged');
  wait(300);
  expect(asked).toEqual([{ text: 'tea', flagged: true, minAmount: 5001 }]);
});

it('still says what is wrong after a cancelled composition', () => {
  const asked = setUp();
  type('category:grocer');
  wait(1000);
  expect(screen.getByText(/No category is called “grocer”/)).toBeTruthy();
  // What an input method composes is in the field, but it is not typed before it is accepted.
  fireEvent.compositionStart(box());
  type('category:grocerか');
  expect(box().value).toBe('category:grocerか');
  type('category:grocer');
  // Cancelled: the end of it gives the text there was before.
  fireEvent.compositionEnd(box());
  expect(screen.getByText(/No category is called “grocer”/)).toBeTruthy();
  wait(1000);
  expect(asked).toEqual([]);
});

it('searches for what an input method composed once it is accepted', () => {
  const asked = setUp();
  fireEvent.compositionStart(box());
  type('か');
  type('かぎ');
  wait(1000);
  expect(asked).toEqual([]);
  fireEvent.compositionEnd(box());
  wait(300);
  expect(asked).toEqual([{ text: 'かぎ' }]);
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
  // Its values come next, and until one is chosen that is no mistake.
  expect(options()[0]).toContain('Food');
  wait(1500);
  expect(box().getAttribute('aria-invalid')).toBe('false');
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

it('shows the amounts of a search only while it is changed, when amounts are hidden', () => {
  const asked: Filter[] = [];
  renderWithReference(
    <PrivacyProvider hidden>
      <Page initial={{ text: 'tea', minAmount: 5000 }} onAsk={(filter) => asked.push(filter)} />
    </PrivacyProvider>,
  );
  expect(box().value).toBe('tea amount:••••');
  fireEvent.focus(box());
  expect(box().value).toBe('tea amount:>=50');
  type('tea amount:20..30 category:grocer');
  wait(2000);
  expect(screen.getByText(/still the one for “tea amount:••••”/)).toBeTruthy();
  type('tea amount:20..30');
  wait(300);
  fireEvent.blur(box());
  expect(box().value).toBe('tea amount:••••');
  expect(asked.at(-1)).toEqual({ text: 'tea', minAmount: 2000, maxAmount: 3000 });
});

it('does not offer the account on the page of one, where it is refused', () => {
  renderWithReference(<Page initial={{}} onAsk={() => {}} isOneAccount />);
  fireEvent.click(screen.getByRole('button', { name: 'How to search' }));
  const help = screen.getByRole('dialog', { name: 'How to search' });
  expect(within(help).getByText('category:groceries')).toBeTruthy();
  expect(help.textContent).not.toMatch(/account/i);
});

it.each([
  ['tea amount:50..100 is:pending', 'tea amount:•••• is:pending'],
  ['amount>1234', 'amount:••••'],
  ['tea amount<= 1234', 'tea amount:••••'],
  ['-Amount:"1 234" tea', '-amount:•••• tea'],
  ['amount:> 12 amount<99', 'amount:•••• amount:••••'],
  ['amount:50 to 100', 'amount:••••'],
  ['amount:1 234', 'amount:••••'],
  ['amount: tea', 'amount:•••• tea'],
  ['the amount 5', 'the amount 5'],
])('hides the amounts of "%s"', (search, shown) => {
  expect(withoutAmounts(search)).toBe(shown);
});

it('searches by the day of the server', () => {
  browserAhead();
  const asked = setUp();
  type('date:today');
  press('Enter');
  expect(asked).toEqual([{ dates: { kind: 'fixed', from: '2026-04-30', to: '2026-04-30' } }]);
});
