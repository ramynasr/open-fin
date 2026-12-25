import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { DropdownMenuItem } from '@/web/components/ui/dropdown-menu';
import { RowMenu } from './parts';

afterEach(cleanup);

function draw(isInTable?: boolean) {
  const onRename = vi.fn();
  render(
    <table aria-label="Records" tabIndex={-1}>
      <tbody>
        <tr>
          <td>
            <RowMenu id="actions-1" name="Hosting" isInTable={isInTable}>
              <DropdownMenuItem onClick={onRename}>Rename</DropdownMenuItem>
            </RowMenu>
          </td>
        </tr>
      </tbody>
    </table>,
  );
  const button = screen.getByRole('button', { name: 'Actions for Hosting' });
  return { button, onRename, table: screen.getByRole('table') };
}

/** Opens the menu with the focus on `from`, takes its item and waits until it is gone. */
async function rename(from: HTMLElement, button: HTMLElement) {
  from.focus();
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
}

it('is a Tab stop, with no key of its own, outside a table that has one', () => {
  const { button } = draw();
  expect(button.id).toBe('actions-1');
  expect(button.tabIndex).toBe(0);
  expect(button.hasAttribute('aria-keyshortcuts')).toBe(false);
});

it.each([undefined, 'actions-1'])('names its menu after the button, with the id %s', async (id) => {
  render(
    <RowMenu id={id} name="Hosting">
      <DropdownMenuItem>Rename</DropdownMenuItem>
    </RowMenu>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Actions for Hosting' }));
  await screen.findByRole('menu', { name: 'Actions for Hosting' });
});

it('leaves the Tab stop to the table it is in, and names the key that opens it', () => {
  const { button } = draw(true);
  expect(button.tabIndex).toBe(-1);
  expect(button.getAttribute('aria-keyshortcuts')).toBe('M');
});

it('gives the focus back to the table when its key opened the menu, and else to the button', async () => {
  const { button, onRename, table } = draw(true);
  await rename(table, button);
  await waitFor(() => expect(document.activeElement).toBe(table));
  await rename(button, button);
  await waitFor(() => expect(document.activeElement).toBe(button));
  expect(onRename).toHaveBeenCalledTimes(2);
});

it('does not take the focus from a menu that was opened while it faded out', async () => {
  let fadeOut = () => {};
  const finished = new Promise<void>((resolve) => {
    fadeOut = resolve;
  });
  // happy-dom animates nothing, and the menu asks for what still runs before it goes.
  Object.assign(HTMLElement.prototype, {
    getAnimations(this: HTMLElement) {
      return this.matches('[role=menu][data-closed]') ? [{ finished }] : [];
    },
  });
  onTestFinished(() => {
    Reflect.deleteProperty(HTMLElement.prototype, 'getAnimations');
  });
  render(
    <table tabIndex={-1}>
      <tbody>
        {['Hosting', 'Rent'].map((name) => (
          <tr key={name}>
            <td>
              <RowMenu name={name} isInTable>
                <DropdownMenuItem>{`Rename ${name}`}</DropdownMenuItem>
              </RowMenu>
            </td>
          </tr>
        ))}
      </tbody>
    </table>,
  );
  const open = (name: string) => {
    const button = screen.getByRole('button', { name: `Actions for ${name}` });
    button.focus();
    fireEvent.click(button);
    return screen.findByRole('menuitem', { name: `Rename ${name}` });
  };
  const hasFocus = (item: HTMLElement) =>
    expect(item.closest('[role=menu]')?.contains(document.activeElement)).toBe(true);

  const first = await open('Hosting');
  fireEvent.click(first);
  const second = await open('Rent');
  await waitFor(() => hasFocus(second));
  expect(first.isConnected).toBe(true);
  fadeOut();
  await waitFor(() => expect(first.isConnected).toBe(false));
  // It gives the focus back just after it is gone.
  await act(async () => {});
  hasFocus(second);
});
