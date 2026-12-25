import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { categoryIcon } from '@/web/lib/category-icons';
import { ColorSwatchPicker, IconPicker } from './appearance-pickers';
import { SegmentedControl } from './segmented-control';

afterEach(cleanup);

it('offers segments as one named group and reports the choice', () => {
  const onChange = vi.fn();
  render(
    <SegmentedControl
      label="Group by"
      options={[
        { value: 'category', label: 'Category' },
        { value: 'payee', label: 'Payee' },
      ]}
      value="category"
      onChange={onChange}
    />,
  );
  expect(screen.getByRole('group', { name: 'Group by' })).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Category' }).checked).toBe(true);
  fireEvent.click(screen.getByRole('radio', { name: 'Payee' }));
  expect(onChange).toHaveBeenCalledWith('payee');
});

it('names every colour and icon, and reports the key to store', () => {
  const onChange = vi.fn();
  render(<ColorSwatchPicker label="Colour" value="blue" onChange={onChange} />);
  fireEvent.click(screen.getByRole('radio', { name: 'Teal' }));
  expect(onChange).toHaveBeenLastCalledWith('teal');
  render(<IconPicker label="Icon" value={null} onChange={onChange} />);
  fireEvent.click(screen.getByRole('radio', { name: 'Coffee' }));
  expect(onChange).toHaveBeenLastCalledWith('coffee');
});

it('falls back to a plain icon for a key it does not know', () => {
  expect(categoryIcon('no-such-icon')).toBe(categoryIcon(null));
  expect(categoryIcon('coffee')).not.toBe(categoryIcon(null));
});
