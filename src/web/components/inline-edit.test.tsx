import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { InlineEdit } from './inline-edit';

const onCommit = vi.fn();

/** Opens the editor and types a value into it. */
function edit(value: string, props: { required?: boolean } = {}) {
  render(<InlineEdit label="Payee" value="Corner Bakery" onCommit={onCommit} {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit Payee: Corner Bakery' }));
  const field = screen.getByRole('textbox', { name: 'Payee' });
  fireEvent.change(field, { target: { value } });
  return field;
}

beforeEach(() => {
  onCommit.mockClear();
});
afterEach(cleanup);

it('saves once on Enter and gives focus back', () => {
  fireEvent.keyDown(edit(' Harbour Bakery '), { key: 'Enter' });
  expect(onCommit.mock.calls).toEqual([['Harbour Bakery']]);
  expect(document.activeElement).toBe(screen.getByRole('button'));
});

it('saves when focus leaves', () => {
  fireEvent.blur(edit('Harbour Bakery'));
  expect(onCommit.mock.calls).toEqual([['Harbour Bakery']]);
});

it('drops the change on Escape without closing what surrounds it', () => {
  const onKeyDown = vi.fn();
  document.addEventListener('keydown', onKeyDown);
  fireEvent.keyDown(edit('Harbour Bakery'), { key: 'Escape' });
  document.removeEventListener('keydown', onKeyDown);
  expect(onCommit).not.toHaveBeenCalled();
  expect(onKeyDown).not.toHaveBeenCalled();
  expect(screen.getByRole('button').textContent).toBe('Corner Bakery');
});

it('does not save an unchanged value, or an empty one where a value is needed', () => {
  fireEvent.keyDown(edit('Corner Bakery '), { key: 'Enter' });
  cleanup();
  fireEvent.keyDown(edit('  ', { required: true }), { key: 'Enter' });
  expect(onCommit).not.toHaveBeenCalled();
});
