import { describe, expect, it } from 'vitest';
import { chartSwatches, seriesColor, seriesColors } from './chart-colors';

describe('seriesColor', () => {
  it('gives the first eight positions their own colour', () => {
    const colors = Array.from({ length: 8 }, (_, index) => seriesColor(index));
    expect(colors[0]).toBe('var(--chart-1)');
    expect(new Set(colors).size).toBe(8);
  });

  it('honours a stored swatch, and always gives any other key the same colour', () => {
    expect(seriesColor('amber')).toBe('var(--chart-3)');
    expect(seriesColor('Harbour Bakery')).toBe(seriesColor('Harbour Bakery'));
    expect(chartSwatches.map(({ color }) => color)).toContain(seriesColor('Harbour Bakery'));
  });
});

describe('seriesColors', () => {
  const payees = Array.from({ length: 8 }, (_, index) => ({ key: `payee-${index}` }));

  it('keeps series without a stored colour apart within one chart', () => {
    expect(new Set(seriesColors(payees).values()).size).toBe(8);
  });

  it('does not repaint a series when the ranking changes', () => {
    expect(seriesColors(payees.toReversed())).toEqual(new Map(seriesColors(payees)));
  });

  it('never moves a stored colour, and keeps the others off it', () => {
    const colors = seriesColors([
      ...payees.slice(0, 7),
      { key: 'groceries', color: 'blue' as const },
    ]);
    expect(colors.get('groceries')).toBe('var(--chart-1)');
    expect(new Set(colors.values()).size).toBe(8);
  });
});
