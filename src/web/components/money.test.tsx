import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Held } from '@/web/lib/testing';
import { Money, PrivacyProvider } from './money';
import { MoneyInput } from './money-input';

afterEach(cleanup);

describe('Money', () => {
  it('shows minor units in the currency of the account', () => {
    render(<Money amount={-123_456} currency="CAD" />);
    expect(screen.getByText('-$1,234.56')).toBeTruthy();
    render(<Money amount={5000} currency="USD" cents={false} sign="always" />);
    expect(screen.getByText('+US$50')).toBeTruthy();
  });

  it('marks only money in when toned by direction', () => {
    render(<Money amount={100} currency="CAD" tone="direction" />);
    render(<Money amount={-200} currency="CAD" tone="direction" />);
    expect(screen.getByText('$1.00').className).toContain('text-money-in');
    expect(screen.getByText('-$2.00').className).not.toContain('text-money-in');
  });

  it('shows no digit, sign or colour in privacy mode', () => {
    const { container } = render(
      <PrivacyProvider hidden>
        <Money amount={123_456} currency="CAD" tone="direction" sign="always" />
      </PrivacyProvider>,
    );
    expect(container.textContent).not.toMatch(/[\d+-]/);
    expect(container.innerHTML).not.toContain('money-in');
    expect(screen.getByText('Amount hidden')).toBeTruthy();
  });
});

describe('MoneyInput', () => {
  function setUp(props: Partial<ComponentProps<typeof MoneyInput>> = {}) {
    const onChange = vi.fn();
    render(
      <Held initial={props.value ?? null} onChange={onChange}>
        {(value, change) => (
          <MoneyInput
            aria-label="Amount"
            currency="CAD"
            {...props}
            value={value}
            onChange={change}
          />
        )}
      </Held>,
    );
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Amount' });
    return {
      input,
      onChange,
      type: (text: string) => fireEvent.change(input, { target: { value: text } }),
      toggle: () => fireEvent.click(screen.getByRole('button')),
    };
  }

  it.each([
    ['12.5', -1250],
    ['1 234,56', -123_456],
    ['+20', 2000],
    ['-20', -2000],
    ['(20)', -2000],
    ['0', 0],
  ])('reads %s as money out unless a sign says otherwise', (text, amount) => {
    const { type, onChange } = setUp();
    type(text);
    expect(onChange).toHaveBeenLastCalledWith(amount);
  });

  it('keeps the text while typing and tidies it on leaving', () => {
    const { input, type } = setUp();
    type('1234.5');
    expect(input.value).toBe('1234.5');
    fireEvent.blur(input);
    expect(input.value).toBe('1,234.50');
  });

  it('has no value for text it cannot read, says so, and stops the form', () => {
    const { input, type, onChange } = setUp({ value: -500 });
    expect(input.value).toBe('5.00');
    type('12..3');
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(input.validationMessage).toMatch(/such as/);
    expect(input.getAttribute('aria-invalid')).toBe('false');
    fireEvent.blur(input);
    expect(input.value).toBe('12..3');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    type('');
    expect(input.validationMessage).toBe('');
    expect(input.getAttribute('aria-invalid')).toBe('false');
  });

  it('flips the direction, before and after an amount is typed', () => {
    const { input, type, toggle, onChange } = setUp();
    expect(screen.getByRole('button', { name: /^Money out/ })).toBeTruthy();
    toggle();
    expect(onChange).not.toHaveBeenCalled();
    type('8');
    expect(onChange).toHaveBeenLastCalledWith(800);
    toggle();
    expect(onChange).toHaveBeenLastCalledWith(-800);
    expect(input.value).toBe('8.00');
    // The sign that was typed goes along with the button.
    type('-9');
    toggle();
    expect(onChange).toHaveBeenLastCalledWith(900);
    expect(input.value).toBe('9.00');
    // The direction outlives the amount.
    type('');
    type('7');
    expect(onChange).toHaveBeenLastCalledWith(700);
  });

  it.each([
    ['2700', 270_000],
    ['0.50', 50],
  ])('keeps the direction of an existing amount when %s is typed over it', (text, amount) => {
    const { type, onChange } = setUp({ value: 268_000 });
    type('');
    for (let end = 1; end <= text.length; end++) type(text.slice(0, end));
    expect(onChange).toHaveBeenLastCalledWith(amount);
    cleanup();

    const out = setUp({ value: -268_000, defaultDirection: 'in' });
    out.type('');
    for (let end = 1; end <= text.length; end++) out.type(text.slice(0, end));
    expect(out.onChange).toHaveBeenLastCalledWith(-amount);
  });

  it('follows a value that comes from outside', () => {
    const onChange = vi.fn();
    const page = (value: number | null) => (
      <MoneyInput aria-label="Amount" value={value} onChange={onChange} />
    );
    const { rerender } = render(page(null));
    rerender(page(4200));
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('42.00');
    expect(screen.getByRole('button', { name: /^Money in/ })).toBeTruthy();
    // Another, empty record starts with the usual direction again.
    rerender(page(null));
    expect(screen.getByRole('button', { name: /^Money out/ })).toBeTruthy();
  });

  it('refuses an amount in another currency', () => {
    const { type, onChange, input } = setUp({ value: -100 });
    type('US$50');
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(input.validationMessage).toMatch(/in CAD/);
    type('CA$50');
    expect(onChange).toHaveBeenLastCalledWith(-5000);
  });

  it('reads refused text again when the currency changes', () => {
    const onChange = vi.fn();
    const page = (currency: 'CAD' | 'USD') => (
      <Held initial={null as number | null} onChange={onChange}>
        {(value, change) => (
          <MoneyInput aria-label="Amount" currency={currency} value={value} onChange={change} />
        )}
      </Held>
    );
    const { rerender } = render(page('CAD'));
    const input = screen.getByRole<HTMLInputElement>('textbox');
    fireEvent.change(input, { target: { value: 'US$50' } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    rerender(page('USD'));
    expect(onChange).toHaveBeenLastCalledWith(-5000);
    expect(input.value).toBe('50.00');
    expect(input.validationMessage).toBe('');
  });

  it('counts only spaces as empty', () => {
    const { input, type, onChange } = setUp({ value: -100, required: true });
    type('  ');
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(input.value).toBe('');
    expect(input.validity.customError).toBe(false);
    expect(input.validity.valueMissing).toBe(true);
  });

  it('cannot be turned around while it is read-only', () => {
    setUp({ value: -100, readOnly: true });
    expect(screen.getByRole<HTMLButtonElement>('button').disabled).toBe(true);
  });

  it('takes only sizes when it has no direction', () => {
    const { type, onChange } = setUp({ signed: false });
    expect(screen.queryByRole('button')).toBeNull();
    type('30');
    expect(onChange).toHaveBeenLastCalledWith(3000);
    type('-30');
    expect(onChange).toHaveBeenLastCalledWith(null);
  });
});

it('shows a hidden amount in its field only while that is being edited', () => {
  const setUpHidden = (value: number | null) =>
    render(
      <PrivacyProvider hidden>
        <MoneyInput aria-label="Amount" value={value} onChange={() => {}} />
      </PrivacyProvider>,
    );
  setUpHidden(-1250);
  const input = screen.getByRole<HTMLInputElement>('textbox');
  expect(input.value).toBe('••••');
  fireEvent.focus(input);
  expect(input.value).toBe('12.50');
  fireEvent.blur(input);
  expect(input.value).toBe('••••');
  cleanup();
  // Dots in an empty field would look like an amount.
  setUpHidden(null);
  expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('');
});
