import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { hasNoDialog } from './no-dialog';

afterEach(cleanup);

it('counts a dialog and a question that are open', () => {
  expect(hasNoDialog()).toBe(true);
  const { rerender } = render(<div role="dialog" data-open="" />);
  expect(hasNoDialog()).toBe(false);
  rerender(<div role="alertdialog" data-open="" />);
  expect(hasNoDialog()).toBe(false);
});

it('counts neither one that fades out nor a popover', () => {
  render(
    <>
      <div role="dialog" data-closed="" />
      <div role="dialog" data-open="" data-slot="popover-content" />
    </>,
  );
  expect(hasNoDialog()).toBe(true);
});

it('counts a dialog with a popover open in it', () => {
  render(
    <>
      <div role="dialog" data-open="" />
      <div role="dialog" data-open="" data-slot="popover-content" />
    </>,
  );
  expect(hasNoDialog()).toBe(false);
});
