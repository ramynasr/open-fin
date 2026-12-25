import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Calendar } from './ui/calendar';

afterEach(cleanup);

it('moves the focus between days with the arrow keys, also into the next month', () => {
  render(
    <Calendar
      mode="single"
      autoFocus
      defaultMonth={new Date(2026, 1)}
      selected={new Date(2026, 1, 28)}
    />,
  );
  const focused = () => document.activeElement?.getAttribute('aria-label');
  expect(focused()).toMatch(/February 28/);
  fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowLeft' });
  expect(focused()).toMatch(/February 27/);
  for (const _ of ['28', '1']) {
    fireEvent.keyDown(document.activeElement as Element, { key: 'ArrowRight' });
  }
  expect(focused()).toMatch(/March 1/);
  expect(screen.getByRole('grid', { name: 'March 2026' })).toBeTruthy();
});
