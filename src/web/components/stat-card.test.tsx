import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DeltaBadge, deltaTone } from './delta-badge';
import { ProgressBar, progressState } from './progress-bar';

afterEach(cleanup);

describe('change', () => {
  it('is judged by which way is good', () => {
    expect(deltaTone(5, 'up')).toBe('good');
    expect(deltaTone(5, 'down')).toBe('bad');
    expect(deltaTone(-5, 'down')).toBe('good');
    expect(deltaTone(-5)).toBe('neutral');
    expect(deltaTone(0, 'up')).toBe('neutral');
  });

  it('says its direction in words, not by arrow and colour alone', () => {
    const { container } = render(
      <DeltaBadge change={-12} formatValue={(value) => `${value}%`} context="on last month" />,
    );
    expect(container.textContent).toBe('Down 12% on last month');
  });

  it('says so when there is nothing to compare with', () => {
    const { container } = render(<DeltaBadge change={null} formatValue={String} />);
    expect(container.textContent).toBe('No comparison');
  });
});

describe('progress', () => {
  it('tells near and over from under, also for a target of zero', () => {
    expect(progressState(50, 100)).toBe('under');
    expect(progressState(79, 100)).toBe('under');
    expect(progressState(80, 100)).toBe('near');
    expect(progressState(80, 100, 95)).toBe('under');
    expect(progressState(100, 100)).toBe('near');
    expect(progressState(101, 100)).toBe('over');
    expect(progressState(0, 0)).toBe('under');
    expect(progressState(1, 0)).toBe('over');
  });

  it('announces how far over the target it is', () => {
    render(<ProgressBar label="Dining" value={130} target={100} formatValue={(v) => `$${v}`} />);
    const bar = screen.getByRole('progressbar', { name: 'Dining' });
    expect(bar.getAttribute('aria-valuetext')).toBe('$130 of $100, $30 over');
    expect(bar.getAttribute('aria-valuenow')).toBe('100');
  });
});
