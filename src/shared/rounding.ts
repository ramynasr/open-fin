/** An amount in equal parts, to the nearest whole number, halves away from zero. `count` is above zero. */
export function divide(amount: number, count: number): number {
  const size = Math.abs(amount);
  const rest = size % count;
  const rounded = (size - rest) / count + (rest * 2 >= count ? 1 : 0);
  return amount < 0 && rounded > 0 ? -rounded : rounded;
}

/**
 * What part of `whole`, which is above zero, an amount is. In hundredths of a percent, like every share
 * in the app, but rounded to a tenth of a percent, because that is what is shown: 26.45% is 2650.
 * Rounded to hundredths here and once more on the page, 92.447% would become 92.5%.
 */
export const shareOf = (amount: number, whole: number): number => divide(amount * 1000, whole) * 10;
