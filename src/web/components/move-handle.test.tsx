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
