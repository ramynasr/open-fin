import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError, createQueryClient } from '@/web/lib/api';
import { NameDialog } from './name-dialog';

afterEach(cleanup);

it('stays open until it is saved, and says at the field that a name is taken', async () => {
  const onOpenChange = vi.fn();
  const save = vi
    .fn()
    .mockRejectedValueOnce(new ApiError(409, 'name_taken', '“Tea” already exists'))
    .mockRejectedValueOnce(new Error('The server is away'))
    .mockResolvedValueOnce(undefined);
  render(
    <QueryClientProvider client={createQueryClient()}>
      <NameDialog
        open
        onOpenChange={onOpenChange}
        title="Save it"
        name=""
        pinned={false}
        pinLabel="Pin it to the top"
        save={save}
      >
        <p>What it is about</p>
      </NameDialog>
    </QueryClientProvider>,
  );
  const dialog = within(screen.getByRole('dialog', { name: 'Save it' }));
  expect(dialog.getByText('What it is about')).toBeTruthy();
  const press = () => fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
  press();
  expect(await dialog.findByText('Enter a name')).toBeTruthy();
  const field = dialog.getByLabelText('Name');
  fireEvent.change(field, { target: { value: ' Tea ' } });
  press();
  expect(await dialog.findByText('“Tea” already exists')).toBeTruthy();
  expect(field.getAttribute('aria-invalid')).toBe('true');
  // It is about that name only.
  fireEvent.change(field, { target: { value: 'Teas' } });
  expect(dialog.queryByText('“Tea” already exists')).toBeNull();
  expect(field.getAttribute('aria-invalid')).not.toBe('true');
  // One that differs only in capitals or accents is taken too.
  for (const value of ['TEA', 'Téa', ' Tea ']) {
    fireEvent.change(field, { target: { value } });
    expect(dialog.getByText('“Tea” already exists'), value).toBeTruthy();
  }
  fireEvent.click(dialog.getByText('Pin it to the top'));
  press();
  expect(await dialog.findByText('The server is away')).toBeTruthy();
  expect(onOpenChange).not.toHaveBeenCalled();
  press();
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  expect(save.mock.calls.map(([values]) => values)).toEqual([
    { name: 'Tea', pinned: false },
    { name: 'Tea', pinned: true },
    { name: 'Tea', pinned: true },
  ]);
});
