import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { csvMapping, importMapping, ofxMapping } from '../../../shared/imports.ts';
import { parseCsv, readTable } from './csv.ts';

const guide = readFileSync(new URL('../../../../docs/import-profiles.md', import.meta.url), 'utf8');

it('reads a file with the example of the guide', () => {
  const example = /```json\n([\s\S]*?)```/.exec(guide)?.[1] ?? '';
  const mapping = csvMapping.parse(JSON.parse(example));
  const text = [
    'Invented Bank,,,,,',
    'Statement,,,,,',
    'Account,Date,Details,Out,In,Balance',
    '00-1,05/03/2026,TINY KETTLE CAFE,4.75,,95.25',
    '00-1,14/03/2026,PUFFIN PAYROLL,,100.00,195.25',
    ',Total,,4.75,100.00,',
  ].join('\n');
  const { rows, balances, linesLeftOut } = parseCsv(readTable(text, ','), mapping);
  expect(rows).toMatchObject([
    { accountKey: '00-1', date: '2026-03-05', amount: -475, name: 'TINY KETTLE CAFE' },
    { accountKey: '00-1', date: '2026-03-14', amount: 10000, name: 'PUFFIN PAYROLL' },
  ]);
  expect(balances).toMatchObject([{ date: '2026-03-14', balance: 19525 }]);
  expect(linesLeftOut).toBe(1);
});

it('names every field in the guide, and needs no more than the format for OFX', () => {
  for (const field of Object.keys({ ...csvMapping.shape, ...ofxMapping.shape })) {
    expect(guide, field).toContain(field === 'format' ? '"format"' : `\`${field}\``);
  }
  expect(importMapping.parse({ format: 'ofx' })).toMatchObject({ negate: false });
});
