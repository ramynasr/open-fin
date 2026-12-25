import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Field, type FieldProps } from './field';

afterEach(cleanup);

const show = (props: Partial<FieldProps>) =>
  render(
    <Field label="Name" {...props}>
      {(control) => <input {...control} />}
    </Field>,
  );
const control = () => screen.getByRole('textbox', { name: 'Name' });
const describedBy = () =>
  document.getElementById(control().getAttribute('aria-describedby') ?? '')?.textContent;

it('ties a control to its label, and to nothing else when there is nothing to say', () => {
  show({ error: false, hint: '' });
  expect(control().getAttribute('aria-describedby')).toBeNull();
  expect(control().getAttribute('aria-invalid')).toBe('false');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('reads out the hint and what is wrong with the control', () => {
  show({ hint: 'As on the statement', error: 'Enter a name' });
  expect(describedBy()).toBe('Enter a nameAs on the statement');
  expect(control().getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByRole('alert').textContent).toBe('Enter a name');
});

it('hides its label from screen readers beside a control that names itself', () => {
  render(
    <Field label="Category" error="Choose a category">
      <button type="button" aria-label="Category: none" />
    </Field>,
  );
  expect(screen.getByText('Category').getAttribute('aria-hidden')).toBe('true');
  expect(screen.getByRole('button', { name: 'Category: none' })).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toBe('Choose a category');
});
