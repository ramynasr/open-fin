import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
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

it('saves when the field disappears, for example with a row scrolled out of view', () => {
  edit('Harbour Bakery');
  cleanup();
  expect(onCommit.mock.calls).toEqual([['Harbour Bakery']]);
});

it('is not saved by the extra unmount of strict mode, nor twice after Enter', () => {
  render(
    <StrictMode>
      <InlineEdit label="Payee" value="Corner Bakery" onCommit={onCommit} />
    </StrictMode>,
  );
  fireEvent.click(screen.getByRole('button'));
  expect(onCommit).not.toHaveBeenCalled();
  const field = screen.getByRole('textbox');
  fireEvent.change(field, { target: { value: 'Harbour Bakery' } });
  fireEvent.keyDown(field, { key: 'Enter' });
  cleanup();
  expect(onCommit).toHaveBeenCalledOnce();
});

it('leaves a value that arrived meanwhile alone when nothing was typed', () => {
  const view = render(<InlineEdit label="Payee" value="Old" onCommit={onCommit} />);
  fireEvent.click(screen.getByRole('button'));
  view.rerender(<InlineEdit label="Payee" value="New" onCommit={onCommit} />);
  fireEvent.blur(screen.getByRole('textbox'));
  expect(onCommit).not.toHaveBeenCalled();
});

it('saves once when saving moves the focus, and leaves the focus there', () => {
  const next = () => screen.getByRole('checkbox');
  onCommit.mockImplementationOnce(() => next().focus());
  render(<input type="checkbox" />);
  fireEvent.keyDown(edit('Harbour Bakery'), { key: 'Enter' });
  expect(onCommit).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(next());
});

it('does not take spaces around the stored value for an edit', () => {
  render(
    <StrictMode>
      <InlineEdit label="Payee" value=" Corner Bakery " onCommit={onCommit} />
    </StrictMode>,
  );
  fireEvent.click(screen.getByRole('button'));
  fireEvent.blur(screen.getByRole('textbox'));
  expect(onCommit).not.toHaveBeenCalled();
});

it('still saves an edit made in strict mode when the field disappears', () => {
  render(
    <StrictMode>
      <InlineEdit label="Payee" value="Corner Bakery" onCommit={onCommit} />
    </StrictMode>,
  );
  fireEvent.click(screen.getByRole('button'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Harbour Bakery' } });
  cleanup();
  expect(onCommit.mock.calls).toEqual([['Harbour Bakery']]);
});
