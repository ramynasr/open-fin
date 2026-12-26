import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { Controller, type ControllerRenderProps, useFieldArray, useForm } from 'react-hook-form';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatePicker } from './date-picker';
import { Field } from './field';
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
  const [fieldsKey, setFieldsKey] = useState(0);
  const rules = { validate: (value: unknown) => value !== null || 'Needed' };
  return (
    <form noValidate onSubmit={handleSubmit((values) => onSave?.(values))}>
      <Fragment key={fieldsKey}>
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
      </Fragment>
      <output>{Object.keys(formState.touchedFields).join()}</output>
      <Button type="submit">Save</Button>
      <Button
        onClick={() => {
          reset(nothing);
          setFieldsKey(fieldsKey + 1);
        }}
      >
        Start again
      </Button>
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

  it('forgets unreadable text and the direction when a reset comes with another key', async () => {
    render(<Form />);
    press(/^Money out/);
    type('Amount', '12..3');
    type('Date', 'soon');
    await act(async () => press('Start again'));
    expect(field('Amount').value).toBe('');
    expect(field('Date').value).toBe('');
    expect(field('Amount').validationMessage).toBe('');
    expect(screen.getByRole('button', { name: /^Money out/ })).toBeTruthy();
    type('Amount', '3');
    expect(field('Amount').value).toBe('3');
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

function Day() {
  const [value, setValue] = useState<string | null>(null);
  return (
    <Field label="Day">
      {(props) => <DatePicker {...{ ...props, value }} onChange={setValue} />}
    </Field>
  );
}

it('says what is wrong with a text once it is left, and not while it is typed again', () => {
  render(<Day />);
  const says = () => screen.queryByRole('alert')?.textContent;
  const leave = () => fireEvent.blur(field('Day'));
  type('Day', '2026-03-09');
  leave();
  // Half of the next date is no mistake yet, though the one before it was left.
  type('Day', '2026-0');
  expect(says()).toBeUndefined();
  leave();
  expect(says()).toMatch(/^Enter a date/);
  // What was said stays until the text can be read.
  type('Day', '2026-04');
  expect(says()).toMatch(/^Enter a date/);
  type('Day', '2026-04-01');
  expect(says()).toBeUndefined();
  type('Day', '2026-04-0');
  expect(says()).toBeUndefined();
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

/** A bare `reset()` resets the form element here, which it does not in a form of Controllers alone. */
function Mixed() {
  const { control, register, reset } = useForm({
    defaultValues: { note: '', amount: null as number | null },
  });
  return (
    <form>
      <input {...register('note')} />
      <Controller
        control={control}
        name="amount"
        render={({ field }) => <MoneyInput aria-label="Amount" {...field} />}
      />
      <Button onClick={() => reset()}>Reset</Button>
    </form>
  );
}

interface Split {
  note: string;
  lines: { amount: number | null }[];
}
/** Gives the field a new `ref` function on every render, if asked. */
function Merged({ field, label }: { field: ControllerRenderProps<Split>; label: string }) {
  const own = useRef<HTMLInputElement>(null);
  return (
    <MoneyInput
      aria-label={label}
      {...field}
      value={field.value as number | null}
      ref={(element) => {
        field.ref(element);
        own.current = element;
      }}
    />
  );
}
function Lines({
  isMerged = false,
  onSave,
}: {
  isMerged?: boolean;
  onSave?: (split: Split) => void;
}) {
  const { control, handleSubmit, watch } = useForm<Split>({
    defaultValues: { note: '', lines: [{ amount: -100 }, { amount: null }, { amount: null }] },
  });
  const { fields, remove, swap, insert } = useFieldArray({ control, name: 'lines' });
  return (
    <form noValidate onSubmit={handleSubmit((split) => onSave?.(split))}>
      {fields.map(({ id }, index) => (
        <Controller
          key={id}
          control={control}
          name={`lines.${index}.amount`}
          render={({ field }) =>
            isMerged ? (
              <Merged label={`Line ${index}`} field={field as never} />
            ) : (
              <MoneyInput aria-label={`Line ${index}`} {...field} />
            )
          }
        />
      ))}
      <Controller
        control={control}
        name="note"
        render={({ field }) => <input aria-label="Note" {...field} />}
      />
      <output>{watch('note')}</output>
      <Button onClick={() => remove(0)}>Remove first</Button>
      <Button onClick={() => swap(1, 2)}>Swap last</Button>
      <Button onClick={() => insert(0, { amount: null })}>Insert first</Button>
      <Button type="submit">Save</Button>
    </form>
  );
}

it('forgets unreadable text on a bare reset() of a form that also has a registered input', async () => {
  render(<Mixed />);
  type('Amount', 'x');
  await act(async () => press('Reset'));
  expect(field('Amount').value).toBe('');
});

describe('when there is no reset', () => {
  const directions = () =>
    screen.getAllByRole('button', { name: /^Money/ }).map((button) => button.textContent);

  it.each([
    ['Remove first', ['12x', ''], ['Out', 'In']],
    ['Swap last', ['1.00', '', '12x'], ['Out', 'In', 'Out']],
    ['Insert first', ['', '1.00', '12x', ''], ['Out', 'Out', 'Out', 'In']],
  ])('keeps text and direction with their line: %s', async (action, texts, ways) => {
    render(<Lines />);
    type('Line 1', '12x');
    fireEvent.blur(field('Line 1'));
    fireEvent.click(screen.getAllByRole('button', { name: /^Money out/ })[2] as HTMLElement);
    await act(async () => press(action));
    const lines = screen.getAllByRole<HTMLInputElement>('textbox', { name: /^Line/ });
    expect(lines.map(({ value }) => value)).toEqual(texts);
    expect(directions()).toEqual(ways);
    const unreadable = lines[texts.indexOf('12x')];
    expect(unreadable?.validationMessage).toMatch(/such as/);
  });

  it('keeps them when another field changes and the ref is a new function each time', async () => {
    const onSave = vi.fn();
    render(<Lines isMerged onSave={onSave} />);
    type('Line 1', '12x');
    fireEvent.click(screen.getAllByRole('button', { name: /^Money out/ })[2] as HTMLElement);
    type('Note', 'a');
    type('Note', 'ab');
    expect(field('Line 1').value).toBe('12x');
    type('Line 2', '50');
    type('Line 1', '');
    press('Save');
    await waitFor(() =>
      expect(onSave.mock.calls[0]?.[0].lines).toEqual([
        { amount: -100 },
        { amount: null },
        { amount: 5000 },
      ]),
    );
  });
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

  it('ends as it was when the direction is pressed twice', () => {
    vi.useFakeTimers();
    render(
      <Late<number>>
        {(value, change) => <MoneyInput aria-label="Amount" value={value} onChange={change} />}
      </Late>,
    );
    type('Amount', '5');
    fireEvent.blur(field('Amount'));
    press(/^Money/);
    press(/^Money/);
    pass(100);
    expect(field('Amount').value).toBe('5.00');
    expect(screen.getByRole('button', { name: /^Money out/ })).toBeTruthy();
  });

  it('shows an outside change after the parent skipped some values', () => {
    vi.useFakeTimers();
    render(<Debounced />);
    type('Amount', '5');
    type('Amount', '');
    type('Amount', '5');
    fireEvent.blur(field('Amount'));
    pass(100);
    expect(field('Amount').value).toBe('5.00');
    press('Clear');
    expect(field('Amount').value).toBe('');
  });
});

/** Stores only the last value, once nothing more comes. */
function Debounced() {
  const [value, setValue] = useState<number | null>(null);
  const [latest, setLatest] = useState<number | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setValue(latest), 50);
    return () => clearTimeout(timer);
  }, [latest]);
  return (
    <>
      <MoneyInput aria-label="Amount" value={value} onChange={setLatest} />
      <Button onClick={() => setValue(null)}>Clear</Button>
    </>
  );
}

function Directed({ onDirectionChange }: { onDirectionChange: (direction: string) => void }) {
  const [value, setValue] = useState<number | null>(null);
  return (
    <>
      <MoneyInput
        aria-label="Amount"
        value={value}
        onChange={setValue}
        onDirectionChange={onDirectionChange}
      />
      <Button onClick={() => setValue(500)}>Load</Button>
    </>
  );
}

it('tells the direction of an amount, also before there is one', () => {
  const told: string[] = [];
  render(<Directed onDirectionChange={(direction) => told.push(direction)} />);
  expect(told).toEqual(['out']);
  press(/^Money out/);
  expect(told).toEqual(['out', 'in']);
  type('Amount', '12');
  type('Amount', '');
  expect(told).toEqual(['out', 'in']);
  type('Amount', '-3');
  press('Load');
  expect(told).toEqual(['out', 'in', 'out', 'in']);
});
