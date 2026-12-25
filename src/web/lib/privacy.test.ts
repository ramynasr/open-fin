import { globSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/** These need no mask: what one types, a measure of width, and invented figures. */
const exempt = [
  'src/web/features/dev-gallery/demo-data.ts',
  'src/web/features/reports/print-page.tsx',
];

it('has no code that writes an amount without asking whether amounts are hidden', () => {
  // e2e/privacy.spec.ts looks at the pages. This also finds what no page of the seed data shows.
  const writes = /\b(formatMoney|toDecimal)\(|style: 'currency'/;
  const asks = /useAmountsHidden\(|isHidden \? hiddenAmount/;
  const found = globSync('src/web/**/*.{ts,tsx}')
    .filter((file) => !/\.test\.|testing\.tsx?$/.test(file))
    .filter((file) => {
      const source = readFileSync(file, 'utf8');
      return writes.test(source) && !asks.test(source);
    });
  expect(found.sort()).toEqual(exempt.filter((file) => found.includes(file)));
});
