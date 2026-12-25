import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps, FormEvent } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DateRangeSpec } from '@/shared/dates';
import { browserAhead, Held } from '@/web/lib/testing';
import { DatePicker } from './date-picker';
import { DateRangePicker } from './date-range-picker';
import { MonthSwitcher } from './month-switcher';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 4, 17, 12) });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });

describe('DatePicker', () => {
  function setUp(
    initial: string | null = null,
    props: Partial<ComponentProps<typeof DatePicker>> = {},
  ) {
    const onChange = vi.fn();
    render(
      <Held initial={initial} onChange={onChange}>
        {(value, change) => (
          <DatePicker aria-label="Date" {...props} value={value} onChange={change} />
        )}
      </Held>,
    );
    return { onChange, input: screen.getByRole<HTMLInputElement>('textbox', { name: 'Date' }) };
  }

  it('takes a typed date and tidies it on leaving', () => {
    const { input, onChange } = setUp();
    type('Date', '9 mar');
    expect(onChange).toHaveBeenLastCalledWith('2026-03-09');
    fireEvent.blur(input);
    expect(input.value).toBe('2026-03-09');
    type('Date', '2026-02-30');
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(input.validationMessage).toMatch(/such as/);
  });

  it('takes a day from the calendar, which opens at the current date', async () => {
    const { input, onChange } = setUp('2026-03-09');
    press('Open the calendar');
    const month = await screen.findByRole('grid', { name: /March 2026/ });
    const selected = within(month).getByRole('button', { name: /March 9/ });
    await waitFor(() => expect(document.activeElement).toBe(selected));
    fireEvent.click(within(month).getByRole('button', { name: /March 31/ }));
    expect(onChange).toHaveBeenLastCalledWith('2026-03-31');
    expect(input.value).toBe('2026-03-31');
    await waitFor(() => expect(screen.queryByRole('grid')).toBeNull());
  });

  it('keeps the date when its day is chosen again', async () => {
    const { input, onChange } = setUp('2026-03-09');
    press('Open the calendar');
    fireEvent.click(await screen.findByRole('button', { name: /March 9/ }));
    await waitFor(() => expect(screen.queryByRole('grid')).toBeNull());
    expect(input.value).toBe('2026-03-09');
    expect(onChange).not.toHaveBeenCalled();
  });
});

it('runs behind UTC, where a date that shifts by a time zone would show', () => {
  expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(300);
});

describe('DatePicker, limits', () => {
  function setUp(props: Partial<ComponentProps<typeof DatePicker>>) {
    const onChange = vi.fn();
    render(<DatePicker aria-label="Date" value={null} {...props} onChange={onChange} />);
    return { onChange, input: screen.getByRole<HTMLInputElement>('textbox', { name: 'Date' }) };
  }
  const limits = { min: '2026-03-05', max: '2026-04-20' };

  it('refuses a typed date outside them', () => {
    const { input, onChange } = setUp(limits);
    type('Date', '2026-03-04');
    expect(input.validationMessage).toBe('Enter a date from Mar 5, 2026 to Apr 20, 2026');
    type('Date', '2026-04-21');
    expect(onChange).not.toHaveBeenCalled();
    type('Date', '2026-04-20');
    expect(onChange).toHaveBeenLastCalledWith('2026-04-20');
    type('Date', '2026-03-05');
    expect(onChange).toHaveBeenLastCalledWith('2026-03-05');
    expect(input.validationMessage).toBe('');
  });

  it('offers no day outside them in the calendar', async () => {
    const { onChange } = setUp(limits);
    press('Open the calendar');
    // Today is after the last date.
    const april = await screen.findByRole('grid', { name: /April 2026/ });
    const day = (grid: HTMLElement, name: RegExp) =>
      within(grid).getByRole<HTMLButtonElement>('button', { name });
    expect(day(april, /April 21/).disabled).toBe(true);
    expect(day(april, /April 20/).disabled).toBe(false);
    press(/previous month/i);
    const march = await screen.findByRole('grid', { name: /March 2026/ });
    expect(day(march, /March 4/).disabled).toBe(true);
    fireEvent.click(day(march, /March 5/));
    expect(onChange).toHaveBeenLastCalledWith('2026-03-05');
  });

  it('keeps a date that was there before', () => {
    const { input } = setUp({ ...limits, value: '2025-01-01' });
    expect(input.value).toBe('2025-01-01');
    expect(input.validationMessage).toBe('');
  });

  it('takes that date again after it was deleted', () => {
    const onChange = vi.fn();
    render(
      <Held<string | null> initial="2025-01-01" onChange={onChange}>
        {(value, change) => (
          <DatePicker aria-label="Date" {...limits} value={value} onChange={change} />
        )}
      </Held>,
    );
    type('Date', '');
    type('Date', '2025-01-02');
    expect(onChange.mock.calls).toEqual([[null]]);
    type('Date', '2025-01-01');
    expect(onChange).toHaveBeenLastCalledWith('2025-01-01');
  });

  it('reads refused text again when they change', () => {
    const onChange = vi.fn();
    const page = (min: string) => (
      <DatePicker aria-label="Date" min={min} value={null} onChange={onChange} />
    );
    const { rerender } = render(page('2026-03-05'));
    type('Date', '1 mar');
    expect(onChange).not.toHaveBeenCalled();
    rerender(page('2026-02-01'));
    expect(onChange).toHaveBeenCalledWith('2026-03-01');
  });

  it.each([
    ['today, inside them', { min: '2020-01-01', max: '2030-01-01' }, /May 2026/],
    ['today, after the first date', { min: '2020-01-01' }, /May 2026/],
    ['the first date, when that is to come', { min: '2027-02-01' }, /February 2027/],
    ['the last date, when that has passed', { max: '2025-02-01' }, /February 2025/],
  ])('opens the calendar at %s', async (_, props, month) => {
    setUp(props);
    press('Open the calendar');
    expect(await screen.findByRole('grid', { name: month })).toBeTruthy();
  });

  it('cannot be changed from the calendar while it is read-only', () => {
    setUp({ value: '2026-03-09', readOnly: true });
    expect(screen.getByRole<HTMLButtonElement>('button').disabled).toBe(true);
  });
});

describe('MonthSwitcher', () => {
  function setUp(initial = '2026-01') {
    const onChange = vi.fn();
    render(
      <Held initial={initial} onChange={onChange}>
        {(value, change) => (
          <MonthSwitcher value={value} onChange={change} min="2025-11" max="2026-05" />
        )}
      </Held>,
    );
    return onChange;
  }
  const isDisabled = (name: string) =>
    screen.getByRole<HTMLButtonElement>('button', { name }).disabled;

  it('steps across the end of a year, and stops at the first and last month', () => {
    const onChange = setUp();
    press('Previous month');
    expect(onChange).toHaveBeenLastCalledWith('2025-12');
    press('Previous month');
    expect(isDisabled('Previous month')).toBe(true);
    expect(isDisabled('Next month')).toBe(false);
  });

  it('jumps to a month of another year, within the limits', async () => {
    const onChange = setUp('2025-12');
    press(/^December 2025/);
    await screen.findByRole('dialog');
    expect(isDisabled('October')).toBe(true);
    expect(isDisabled('Previous year')).toBe(true);
    press('Next year');
    expect(isDisabled('June')).toBe(true);
    press('April');
    expect(onChange).toHaveBeenLastCalledWith('2026-04');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    press(/^April 2026/);
    await screen.findByRole('dialog');
    press('This month');
    expect(onChange).toHaveBeenLastCalledWith('2026-05');
  });

  it('takes this month from the page, which has it from the server', async () => {
    const onChange = vi.fn();
    render(<MonthSwitcher value="2026-01" onChange={onChange} thisMonth="2026-06" />);
    press(/^January 2026/);
    await screen.findByRole('dialog');
    press('This month');
    expect(onChange).toHaveBeenLastCalledWith('2026-06');
  });
});

describe('DateRangePicker', () => {
  function setUp(initial: DateRangeSpec | null = null) {
    const onChange = vi.fn();
    render(
      <Held initial={initial} onChange={onChange}>
        {(value, change) => <DateRangePicker label="Dates" value={value} onChange={change} />}
      </Held>,
    );
    press(/^Dates/);
    return onChange;
  }
  const custom = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));
  const use = () => press('Use this range');

  it('stores a preset as a rule and shows the dates it stands for', async () => {
    const onChange = setUp();
    await screen.findByRole('dialog');
    press('Last quarter');
    expect(onChange).toHaveBeenCalledWith({ kind: 'last-full', count: 1, unit: 'quarter' });
    const trigger = screen.getByRole('button', { name: /^Dates/ });
    expect(trigger.textContent).toContain('Last quarter');
    expect(trigger.getAttribute('title')).toBe('Jan 1, 2026 to Mar 31, 2026');
  });

  it('builds the last full periods, and shows which dates they are', async () => {
    const onChange = setUp();
    await screen.findByRole('dialog');
    custom('Full periods');
    type('How many', '3');
    custom('Quarters');
    expect(screen.getByText('Jul 1, 2025 to Mar 31, 2026')).toBeTruthy();
    type('How many', '0');
    use();
    expect(onChange).not.toHaveBeenCalled();
    type('How many', '3');
    use();
    expect(onChange).toHaveBeenCalledWith({ kind: 'last-full', count: 3, unit: 'quarter' });
  });

  it('builds recent periods that include the current one', async () => {
    const onChange = setUp({ kind: 'recent', count: 4, unit: 'month' });
    await screen.findByRole('dialog');
    // The editor opens on the range that is set.
    expect(screen.getByLabelText<HTMLInputElement>('How many').value).toBe('4');
    expect(screen.getByText('Feb 1, 2026 to May 17, 2026')).toBeTruthy();
    custom('Years');
    use();
    expect(onChange).toHaveBeenCalledWith({ kind: 'recent', count: 4, unit: 'year' });
  });

  it('builds a range since a date, and one between two dates in order', async () => {
    const onChange = setUp();
    await screen.findByRole('dialog');
    custom('Since');
    type('From', '2026-02-01');
    use();
    expect(onChange).toHaveBeenLastCalledWith({ kind: 'since', from: '2026-02-01' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    press(/^Dates/);
    await screen.findByRole('dialog');
    custom('Between');
    type('To', '2026-01-31');
    use();
    expect(screen.getByRole('alert').textContent).toMatch(/ends before it starts/);
    type('To', '2026-02-28');
    use();
    const range = { kind: 'fixed', from: '2026-02-01', to: '2026-02-28' };
    expect(onChange).toHaveBeenLastCalledWith(range);
  });

  it('refuses a range since a date that is still to come', async () => {
    const onChange = setUp();
    await screen.findByRole('dialog');
    custom('Since');
    type('From', '2026-05-18');
    expect(screen.getByRole('alert').textContent).toMatch(/starts after today/);
    use();
    expect(onChange).not.toHaveBeenCalled();
    type('From', '2026-05-17');
    expect(screen.queryByRole('alert')).toBeNull();
    use();
    expect(onChange).toHaveBeenCalledWith({ kind: 'since', from: '2026-05-17' });
  });

  it('can take two dates only, in order', async () => {
    const onChange = vi.fn();
    const value = { kind: 'fixed', from: '2026-02-01', to: '2026-02-28' } as const;
    render(<DateRangePicker label="Against" onlyDates value={value} onChange={onChange} />);
    press(/^Against/);
    await screen.findByRole('dialog');
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Last month' })).toBeNull();
    type('To', '2026-01-31');
    use();
    expect(screen.getByRole('alert').textContent).toMatch(/ends before it starts/);
    expect(onChange).not.toHaveBeenCalled();
    type('From', '2026-01-01');
    use();
    expect(onChange).toHaveBeenCalledWith({ kind: 'fixed', from: '2026-01-01', to: '2026-01-31' });
  });

  it('does not submit the form it stands in', async () => {
    const onSubmit = vi.fn((event: FormEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <DateRangePicker label="Dates" value={{ kind: 'all' }} onChange={() => {}} />
      </form>,
    );
    press(/^Dates/);
    await screen.findByRole('dialog');
    custom('Recent');
    use();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('can go back to any date', async () => {
    const onChange = setUp({ kind: 'all' });
    await screen.findByRole('dialog');
    press('Any date');
    expect(onChange).toHaveBeenCalledWith(null);
  });
});

describe('on a day when the browser is ahead of the server', () => {
  it('reads "today" and a date without a year by the server', () => {
    browserAhead();
    const onChange = vi.fn();
    render(<DatePicker aria-label="Date" value={null} onChange={onChange} />);
    type('Date', 'today');
    expect(onChange).toHaveBeenLastCalledWith('2026-04-30');
    type('Date', 'yesterday');
    expect(onChange).toHaveBeenLastCalledWith('2026-04-29');
  });

  it('says the dates that a rule stands for on the server', () => {
    browserAhead();
    const value = { kind: 'recent', count: 1, unit: 'month' } as const;
    render(<DateRangePicker label="Dates" value={value} onChange={() => {}} />);
    expect(screen.getByRole('button', { name: /^Dates/ }).title).toBe(
      'Apr 1, 2026 to Apr 30, 2026',
    );
  });

  it('leads to the month of the server', async () => {
    browserAhead();
    const onChange = vi.fn();
    render(<MonthSwitcher value="2026-01" onChange={onChange} />);
    press(/choose another month/);
    fireEvent.click(await screen.findByRole('button', { name: 'This month' }));
    expect(onChange).toHaveBeenCalledWith('2026-04');
  });
});
