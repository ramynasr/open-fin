// pnpm sets this for the current script. Plain Vitest, pnpm test and CI always run the full cases.
export const quick = process.env.npm_lifecycle_event === 'test:quick';
export const stress = process.env.npm_lifecycle_event === 'test:stress';

/** Sample the start, middle and end of each deterministic series without shortening a history. */
export function seeds(count: number) {
  if (quick && count > 3) return [0, Math.floor(count / 2), count - 1];
  return Array.from({ length: count }, (_, index) => index);
}
