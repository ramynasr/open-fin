import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from './confirm-dialog';
import { FormDialog, type FormDialogProps } from './form-dialog';

afterEach(cleanup);

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const submit = () =>
  fireEvent.submit(screen.getByRole('textbox').closest('form') as HTMLFormElement);

describe.each(['dialog', 'sheet'] as const)('FormDialog as a %s', (variant) => {
  function open(props: Partial<FormDialogProps> = {}) {
    const onOpenChange = vi.fn();
    const onSubmit = vi.fn();
    render(
      <FormDialog
        open
        variant={variant}
        title="Edit tag"
        onOpenChange={onOpenChange}
        onSubmit={onSubmit}
        {...props}
      >
        <input aria-label="Name" />
      </FormDialog>,
    );
    return { onOpenChange, onSubmit };
  }

  it('closes at once when nothing was changed', () => {
    const { onOpenChange } = open();
    press('Cancel');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('asks before it drops unsaved changes', async () => {
    const { onOpenChange } = open({ dirty: true });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(await screen.findByRole('alertdialog', { name: 'Discard your changes?' })).toBeTruthy();
    press('Keep editing');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(onOpenChange).not.toHaveBeenCalled();

    press('Cancel');
    await screen.findByRole('alertdialog');
    press('Discard changes');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('can be neither closed nor sent twice while saving', () => {
    const { onOpenChange, onSubmit } = open({ pending: true });
    submit();
    press('Cancel');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('lists what has to be put right', () => {
    open({ errors: ['Enter a name.', 'Choose a colour.'] });
    expect(screen.getByRole('alert').textContent).toContain('Enter a name.Choose a colour.');
  });
});

it('keeps a form opened from another form from submitting both', () => {
  const outer = vi.fn();
  const inner = vi.fn();
  render(
    <form onSubmit={outer}>
      <FormDialog open title="New category" onOpenChange={vi.fn()} onSubmit={inner}>
        <input aria-label="Name" />
      </FormDialog>
    </form>,
  );
  submit();
  expect(inner).toHaveBeenCalledOnce();
  expect(outer).not.toHaveBeenCalled();
});

it('locks a typed confirmation until the exact name is entered', () => {
  const onConfirm = vi.fn();
  render(
    <ConfirmDialog
      open
      onOpenChange={vi.fn()}
      title="Delete account"
      confirmLabel="Delete"
      typeToConfirm="Everyday"
      onConfirm={onConfirm}
    />,
  );
  const field = screen.getByRole('textbox', { name: /Everyday/ });
  const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Delete' });
  fireEvent.change(field, { target: { value: 'everyday' } });
  expect(confirm.disabled).toBe(true);
  submit();
  expect(onConfirm).not.toHaveBeenCalled();

  fireEvent.change(field, { target: { value: ' Everyday ' } });
  expect(confirm.disabled).toBe(false);
  submit();
  expect(onConfirm).toHaveBeenCalledOnce();
});
