import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { MoveHandle } from './move-handle';

const start = ['one', 'two', 'three'];

function List({ onSave }: { onSave: () => void }) {
  const [ids, setIds] = useState(start);
  const move = (id: string, to: number) =>
    setIds((current) => current.filter((other) => other !== id).toSpliced(to, 0, id));
  return (
    <ul>
      {ids.map((id, position) => (
        <li key={id} data-row={id}>
          <MoveHandle
            name={id}
            position={position}
            count={ids.length}
            onPlace={(to) => move(id, to)}
            onPlaceAt={(rowId) => move(id, ids.indexOf(rowId))}
            onSave={onSave}
            onGrab={() => () => setIds(ids)}
          />
        </li>
      ))}
    </ul>
  );
}
function open() {
  const onSave = vi.fn();
  render(<List onSave={onSave} />);
  return onSave;
}
const order = () => screen.getAllByRole('listitem').map(({ dataset }) => dataset.row);
const handle = (name: string) => screen.getByRole('button', { name: `Move ${name}` });
const pointAt = (name: string) => {
  document.elementFromPoint = () => handle(name);
};

afterEach(cleanup);

it('moves with the arrow keys, saves each step, and keeps the focus', () => {
  const onSave = open();
  handle('one').focus();
  fireEvent.keyDown(handle('one'), { key: 'ArrowDown' });
  fireEvent.keyDown(handle('one'), { key: 'ArrowDown' });
  expect(order()).toEqual(['two', 'three', 'one']);
  expect(document.activeElement).toBe(handle('one'));
  expect(onSave).toHaveBeenCalledTimes(2);
  fireEvent.keyDown(handle('one'), { key: 'ArrowDown' });
  expect(onSave, 'nothing to move at the end').toHaveBeenCalledTimes(2);
});

it('goes to either end with Home and End, and saves that once', () => {
  const onSave = open();
  handle('two').focus();
  fireEvent.keyDown(handle('two'), { key: 'End' });
  expect(order()).toEqual(['one', 'three', 'two']);
  expect(onSave).toHaveBeenCalledOnce();
  fireEvent.keyDown(handle('two'), { key: 'Home' });
  expect(order()).toEqual(['two', 'one', 'three']);
  expect(document.activeElement).toBe(handle('two'));
  expect(onSave).toHaveBeenCalledTimes(2);
  fireEvent.keyDown(handle('two'), { key: 'Home' });
  expect(onSave, 'it is there already').toHaveBeenCalledTimes(2);
});

it.each(['ctrlKey', 'metaKey', 'altKey', 'shiftKey'])(
  'leaves a key with %s to the browser',
  (held) => {
    const onSave = open();
    handle('two').focus();
    for (const key of ['End', 'Home', 'ArrowUp', 'ArrowDown']) {
      expect(fireEvent.keyDown(handle('two'), { key, [held]: true }), key).toBe(true);
    }
    expect(order()).toEqual(start);
    expect(onSave).not.toHaveBeenCalled();
  },
);

it('lets go after a drag, so that the next key scrolls the page, and holds on after a click', async () => {
  const onSave = open();
  pointAt('three');
  // As a browser does it on the press.
  handle('one').focus();
  fireEvent.pointerDown(handle('one'), { button: 0 });
  fireEvent.pointerMove(window);
  fireEvent.pointerUp(window);
  expect(onSave).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(document.body);

  // The click that would come along with the drop does not count.
  await new Promise((resolve) => setTimeout(resolve));
  pointAt('two');
  handle('two').focus();
  fireEvent.pointerDown(handle('two'), { button: 0 });
  fireEvent.pointerUp(window);
  fireEvent.click(handle('two'));
  expect(document.activeElement).toBe(handle('two'));
});

it('takes the place of the row under the pointer, and saves once it is dropped', () => {
  const onSave = open();
  pointAt('three');
  fireEvent.pointerDown(handle('one'), { button: 0 });
  fireEvent.pointerMove(window);
  expect(order()).toEqual(['two', 'three', 'one']);
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.pointerUp(window);
  expect(onSave).toHaveBeenCalledOnce();
});

it('goes back when the browser takes the pointer away', () => {
  const onSave = open();
  pointAt('three');
  fireEvent.pointerDown(handle('one'), { button: 0 });
  fireEvent.pointerMove(window);
  fireEvent.pointerCancel(window);
  expect(order()).toEqual(start);
  expect(onSave).not.toHaveBeenCalled();
});

it('goes back with Escape during a drag, and leaves alone what the key or the release would do', () => {
  const onSave = open();
  const [onKey, onClick] = [vi.fn(), vi.fn()];
  document.addEventListener('keydown', onKey);
  document.addEventListener('click', onClick);
  pointAt('three');
  fireEvent.pointerDown(handle('one'), { button: 0 });
  fireEvent.pointerMove(window);
  expect(order()).toEqual(['two', 'three', 'one']);
  fireEvent.keyDown(handle('one'), { key: 'Escape' });
  expect(order()).toEqual(start);
  // A panel around it would close.
  expect(onKey).not.toHaveBeenCalled();
  fireEvent.pointerMove(window);
  fireEvent.pointerUp(window);
  // The row under the pointer would open.
  fireEvent.click(handle('three'));
  expect(onClick).not.toHaveBeenCalled();
  expect(order()).toEqual(start);
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.keyDown(handle('one'), { key: 'Escape' });
  expect(onKey, 'without a drag the key is not its own').toHaveBeenCalledOnce();
  document.removeEventListener('keydown', onKey);
  document.removeEventListener('click', onClick);
});
