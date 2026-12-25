import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Filter } from '@/shared/filters';
import { searchParams } from '@/web/lib/search-params';
import { Held, renderWithReference, testId } from '@/web/lib/testing';
import { useUrlFilter } from '@/web/lib/url-filter';
import { FilterBar, type FilterBarProps } from './filter-bar';

const setWidth = (width: number) =>
  (window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport(
    { width },
  );

beforeEach(() => setWidth(1280));
afterEach(cleanup);

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
const panel = () => screen.findByRole('dialog', { name: 'Filters' });
const closed = () =>
  waitFor(() => expect(screen.queryByRole('dialog', { name: 'Filters' })).toBeNull());

function setUp(initial: Filter = {}, props: Partial<FilterBarProps> = {}) {
  const onChange = vi.fn();
  renderWithReference(
    <Held initial={initial} onChange={onChange}>
      {(value, change) => <FilterBar {...props} value={value} onChange={change} />}
    </Held>,
  );
  return onChange;
}

describe.each([
  ['popover', 1280],
  ['sheet', 390],
])('FilterBar with a %s', (_, width) => {
  beforeEach(() => setWidth(width));

  it('applies several edits at once, and none before', async () => {
    const onChange = setUp({ text: 'tea' });
    press(/^Filters/);
    const dialog = await panel();
    type('Smallest amount', '10');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Pending' }));
    // The label, because happy-dom counts a click on the box inside it twice.
    fireEvent.click(within(dialog).getByText('Income'));
    expect(onChange).not.toHaveBeenCalled();
    press('Apply');
    expect(onChange).toHaveBeenCalledWith({
      text: 'tea',
      minAmount: 1000,
      status: 'pending',
      kinds: ['income'],
    });
    await closed();
  });

  it('forgets the edits on Cancel', async () => {
    const onChange = setUp();
    press(/^Filters/);
    await panel();
    type('Contains', 'coffee');
    press('Cancel');
    await closed();
    press(/^Filters/);
    await panel();
    expect(screen.getByLabelText<HTMLInputElement>('Contains').value).toBe('');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('refuses amounts the wrong way round', async () => {
    const onChange = setUp();
    press(/^Filters/);
    await panel();
    type('Smallest amount', '20');
    type('Largest amount', '10');
    press('Apply');
    expect((await screen.findByRole('alert')).textContent).toMatch(/below the smallest/);
    expect(onChange).not.toHaveBeenCalled();
    type('Largest amount', '30');
    press('Apply');
    expect(onChange).toHaveBeenCalledWith({ minAmount: 2000, maxAmount: 3000 });
  });
});

describe('FilterBar', () => {
  it('keeps an amount it cannot read, and does not apply without it', async () => {
    const onChange = setUp({ minAmount: 1000 });
    press(/^Filters/);
    await panel();
    const field = screen.getByLabelText<HTMLInputElement>('Smallest amount');
    act(() => field.focus());
    type('Smallest amount', '5');
    type('Smallest amount', '5x');
    act(() => screen.getByLabelText('Largest amount').focus());
    expect(field.value).toBe('5x');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    press('Apply');
    expect(onChange).not.toHaveBeenCalled();
    expect(field.value).toBe('5x');
  });

  it('picks categories with those under them, or none at all, and can turn that around', async () => {
    const onChange = setUp({ categoryIds: [testId(10)] });
    press(/^Filters/);
    await panel();
    fireEvent.click(screen.getByRole('combobox', { name: /^Category/ }));
    const groceries = await screen.findByRole('option', { name: 'Groceries' });
    expect(groceries.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('option', { name: 'Uncategorised' }));
    fireEvent.click(screen.getByText('All except these'));
    press('Apply');
    expect(onChange).toHaveBeenCalledWith({
      categoryIds: [testId(10)],
      uncategorised: true,
      exclude: ['categories'],
    });
  });

  it('shows only the types a page asks for, but every filter that is active', async () => {
    setUp({ status: 'pending' }, { types: ['tag'] });
    expect(screen.getByText('Status: Pending')).toBeTruthy();
    press(/^Filters/);
    const dialog = await panel();
    expect(within(dialog).getByRole('group', { name: 'Tag' })).toBeTruthy();
    expect(within(dialog).queryByRole('radio')).toBeNull();
    expect(within(dialog).queryByRole('textbox')).toBeNull();
  });

  it('takes off one filter or all, and keeps the focus in the bar', () => {
    const onChange = setUp({ text: 'tea', reviewed: false });
    press('Remove Text: “tea”');
    expect(onChange).toHaveBeenLastCalledWith({ reviewed: false });
    press('Clear all');
    expect(onChange).toHaveBeenLastCalledWith({});
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Filters' }));
  });
});

function UrlPage() {
  const [filter, setFilter] = useUrlFilter();
  return (
    <>
      <output>{JSON.stringify(filter)}</output>
      <button type="button" onClick={() => setFilter({ text: '2026', untagged: true })}>
        Set
      </button>
      <button type="button" onClick={() => setFilter({})}>
        Clear
      </button>
    </>
  );
}

it('keeps the filter in the URL beside the other search params', async () => {
  const history = createMemoryHistory({ initialEntries: ['/?view=grid&status=pending'] });
  const router = createRouter({
    routeTree: createRootRoute({ component: UrlPage }),
    history,
    ...searchParams,
  });
  // biome-ignore lint/suspicious/noExplicitAny: not the router the app registers
  render(<RouterProvider router={router as any} />);
  const shown = () => screen.getByRole('status').textContent;
  await waitFor(() => expect(shown()).toBe('{"status":"pending"}'));

  await act(async () => press('Set'));
  expect(shown()).toBe('{"text":"2026","untagged":true}');
  expect(history.location.search).toBe('?view=grid&q=2026&tag=none');

  await act(async () => press('Clear'));
  expect(history.location.search).toBe('?view=grid');
  await act(async () => history.back());
  expect(shown()).toBe('{"text":"2026","untagged":true}');
});
