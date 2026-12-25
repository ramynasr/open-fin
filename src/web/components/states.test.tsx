import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ErrorState, LoadingState } from './states';

afterEach(cleanup);

it('announces an error and retries on request', () => {
  const onRetry = vi.fn();
  render(<ErrorState title="Accounts could not load" onRetry={onRetry} />);
  expect(screen.getByRole('alert').textContent).toContain('Accounts could not load');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(onRetry).toHaveBeenCalledOnce();
});

it('names what is loading', () => {
  render(<LoadingState label="Loading accounts" />);
  expect(screen.getByRole('status').textContent).toBe('Loading accounts');
});
