import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DateRangeSpec } from '@/shared/dates';
import { Held } from '@/web/lib/testing';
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
  function setUp(initial: string | null = null) {
    const onChange = vi.fn();
    render(
      <Held initial={initial} onChange={onChange}>
        {(value, change) => <DatePicker aria-label="Date" value={value} onChange={change} />}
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

  it('can go back to any date', async () => {
    const onChange = setUp({ kind: 'all' });
    await screen.findByRole('dialog');
    press('Any date');
    expect(onChange).toHaveBeenCalledWith(null);
  });
});
