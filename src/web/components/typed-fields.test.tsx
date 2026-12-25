import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactNode, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatePicker } from './date-picker';
import { MoneyInput } from './money-input';
import { Button } from './ui/button';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const field = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name });
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

interface Values {
  amount: number | null;
  date: string | null;
}
const nothing: Values = { amount: null, date: null };

/** A form as features build them: the fields get all of what `Controller` hands out. */
function Form({ start = nothing, onSave }: { start?: Values; onSave?: (values: Values) => void }) {
  const { control, handleSubmit, reset, formState } = useForm<Values>({ defaultValues: start });
  const rules = { validate: (value: unknown) => value !== null || 'Needed' };
  return (
    <form noValidate onSubmit={handleSubmit((values) => onSave?.(values))}>
      <Controller
        control={control}
        name="amount"
        rules={rules}
        render={({ field, fieldState }) => (
          <MoneyInput aria-label="Amount" aria-invalid={fieldState.invalid} {...field} />
        )}
      />
      <Controller
        control={control}
        name="date"
        rules={rules}
        render={({ field, fieldState }) => (
          <DatePicker aria-label="Date" aria-invalid={fieldState.invalid} {...field} />
        )}
      />
      <output>{Object.keys(formState.touchedFields).join()}</output>
      <Button type="submit">Save</Button>
      <Button onClick={() => reset()}>Reset</Button>
      <Button onClick={() => reset({ amount: 500, date: '2026-01-02' })}>Load</Button>
    </form>
  );
}

describe('in a react-hook-form Controller', () => {
  it('tells the form that a field was visited', () => {
    render(<Form />);
    fireEvent.blur(field('Amount'));
    expect(screen.getByRole('status').textContent).toBe('amount');
    fireEvent.blur(field('Date'));
    expect(screen.getByRole('status').textContent).toBe('amount,date');
  });

  it('marks what the form refuses and puts the focus on the first of them', async () => {
    const onSave = vi.fn();
    render(<Form onSave={onSave} />);
    press('Save');
    await waitFor(() => expect(document.activeElement).toBe(field('Amount')));
    expect(field('Amount').getAttribute('aria-invalid')).toBe('true');
    expect(field('Date').getAttribute('aria-invalid')).toBe('true');

    type('Amount', '12');
    press('Save');
    await waitFor(() => expect(document.activeElement).toBe(field('Date')));
    expect(field('Amount').getAttribute('aria-invalid')).toBe('false');

    type('Date', '2026-03-09');
    press('Save');
    await waitFor(() =>
      expect(onSave.mock.calls[0]?.[0]).toEqual({ amount: -1200, date: '2026-03-09' }),
    );
  });

  it('forgets unreadable text and the direction on a reset from nothing to nothing', async () => {
    render(<Form />);
    press(/^Money out/);
    type('Amount', '12..3');
    type('Date', 'soon');
    await act(async () => press('Reset'));
    expect(field('Amount').value).toBe('');
    expect(field('Date').value).toBe('');
    expect(field('Amount').validationMessage).toBe('');
    expect(screen.getByRole('button', { name: /^Money out/ })).toBeTruthy();
  });

  it('shows the values of a reset, and follows typing after it', async () => {
    const onSave = vi.fn();
    render(<Form onSave={onSave} />);
    type('Amount', '12..3');
    await act(async () => press('Load'));
    expect([field('Amount').value, field('Date').value]).toEqual(['5.00', '2026-01-02']);
    type('Amount', '7');
    expect(field('Amount').value).toBe('7');
    press('Save');
    await waitFor(() =>
      expect(onSave.mock.calls[0]?.[0]).toEqual({ amount: 700, date: '2026-01-02' }),
    );
  });
});

it('forgets unreadable text when the form element itself is reset', () => {
  render(
    <form aria-label="Plain">
      <MoneyInput aria-label="Amount" value={null} onChange={() => {}} />
    </form>,
  );
  type('Amount', 'x');
  act(() => screen.getByRole<HTMLFormElement>('form').reset());
  expect(field('Amount').value).toBe('');
});

it('keeps unreadable text when an inline ref changes with every render', () => {
  const page = (note: string) => (
    <MoneyInput aria-label="Amount" title={note} ref={() => {}} value={null} onChange={() => {}} />
  );
  const { rerender } = render(page('one'));
  type('Amount', 'x');
  rerender(page('two'));
  expect(field('Amount').value).toBe('x');
});

/** Stores each value a while later, one after the other, as a router does. */
function Late<T>({
  children,
}: {
  children: (value: T | null, onChange: (value: T | null) => void) => ReactNode;
}) {
  const [value, setValue] = useState<T | null>(null);
  return children(value, (next) => void setTimeout(() => setValue(next), 50));
}

describe('with a parent that stores the value later', () => {
  const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));

  it('leaves the text alone while it is typed', () => {
    vi.useFakeTimers();
    render(
      <Late<number>>
        {(value, change) => <MoneyInput aria-label="Amount" value={value} onChange={change} />}
      </Late>,
    );
    // Each answer comes while the next digits are typed.
    for (const text of ['1', '12', '12.', '12.5', '', '5', '50']) {
      type('Amount', text);
      expect(field('Amount').value).toBe(text);
      pass(30);
      expect(field('Amount').value).toBe(text);
    }
    pass(100);
    expect(field('Amount').value).toBe('50');
    fireEvent.blur(field('Amount'));
    expect(field('Amount').value).toBe('50.00');
  });

  it('keeps what was typed when the field is left before it is stored', () => {
    vi.useFakeTimers();
    render(
      <Late<number>>
        {(value, change) => <MoneyInput aria-label="Amount" value={value} onChange={change} />}
      </Late>,
    );
    type('Amount', '5');
    fireEvent.blur(field('Amount'));
    expect(field('Amount').value).toBe('5.00');
    press(/^Money out/);
    pass(100);
    expect(field('Amount').value).toBe('5.00');
    expect(screen.getByRole('button', { name: /^Money in/ })).toBeTruthy();
  });

  it('works for dates too', () => {
    vi.useFakeTimers();
    render(
      <Late<string>>
        {(value, change) => <DatePicker aria-label="Date" value={value} onChange={change} />}
      </Late>,
    );
    type('Date', '2026-1-1');
    type('Date', '2026-1-12');
    pass(100);
    expect(field('Date').value).toBe('2026-1-12');
  });
});
